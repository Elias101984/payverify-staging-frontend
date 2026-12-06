import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';
import { assertCurrentLegalAcknowledgments, LegalRequirementError } from './LegalAcknowledgmentService';
import { MerchantOnboardingPolicy } from './MerchantOnboardingPolicy';

export class LifecycleError extends Error {
    constructor(message: string, public readonly status = 409) { super(message); }
}
const mode = () => process.env.NODE_ENV === 'production' ? 'live' : 'test';
const localConfig = () => process.env.NODE_ENV==='development' && !process.env.DATABASE_URL &&
    process.env.DB_HOST==='127.0.0.1' && process.env.DB_NAME==='pv_unified_local_v2';
const lifecycleEnabled = () => mode()==='live' ? process.env.MERCHANT_LIFECYCLE_ENABLED==='true' : localConfig();
const linked = "COALESCE(m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$' AND m.paystack_subaccount_id>0,false)";
type LifecycleRow = { id:number; user_id:number; status:string; linked:boolean; name:string; application_status:string|null;
    application_id:string|null; verified:boolean; eligible:boolean; settlement_verified:boolean; settlement_pending:boolean;
    business_ready:boolean; bank_name:string|null; account_last_four:string|null; representative_name:string|null; phone:string|null;
    commission_override:number|null; zero_fee_pilot:boolean|null };

async function getMerchant(id:number, transaction?:Transaction):Promise<LifecycleRow> {
    const [row] = await sequelize.query<LifecycleRow>(`SELECT m.id,m."userId" AS user_id,m.status,m.name,m.bank_name,
        m.representative_name,m.phone,right(m.account_number,4) AS account_last_four,
        CASE WHEN p.override_approved THEN p.override_rate_bps END AS commission_override,p.zero_fee_pilot_approved AS zero_fee_pilot,
        a.id::text AS application_id,a.status AS application_status,${linked} AS linked,
        u.role='merchant' AND u.email_verified_at IS NOT NULL AS verified,
        COALESCE(char_length(trim(m.representative_name))>=2 AND m.phone ~ '^[+][1-9][0-9]{7,14}$',false) AS business_ready,
        EXISTS(SELECT 1 FROM public.merchant_eligibility_attestations e WHERE e.merchant_id=m.id AND e.user_id=u.id
            AND e.policy_version=:version AND e.minimum_age=:minimumAge AND e.age_confirmed AND e.authorized_representative_confirmed) AS eligible,
        EXISTS(SELECT 1 FROM public.settlement_account_change_requests r WHERE r.merchant_id=m.id AND
            r.gateway_mode=:mode AND r.status IN ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED')) AS settlement_pending,
        EXISTS(SELECT 1 FROM public.settlement_activation_operations o JOIN public.settlement_account_change_requests r
            ON r.id=o.request_id AND r.merchant_id=o.merchant_id WHERE o.merchant_id=m.id AND o.gateway_mode='live'
            AND o.status='COMMITTED' AND r.status='ACTIVATED' AND r.gateway_mode='live'
            AND o.authorized_by=u.id AND r.requested_by=u.id AND r.reviewed_by<>u.id AND r.reviewed_at IS NOT NULL
            AND o.provider_subaccount_code=m.paystack_subaccount_code AND o.provider_subaccount_id=m.paystack_subaccount_id)
        OR EXISTS(SELECT 1 FROM public.merchant_approval_events e WHERE e.merchant_id=m.id AND e.decision='approved'
            AND e.gateway_mode='live' AND e.admin_user_id<>u.id
            AND e.settlement_fingerprint=encode(sha256(convert_to(
                m.paystack_subaccount_code||':'||m.paystack_subaccount_id::text,'UTF8')),'hex')) AS settlement_verified
        FROM public.merchants m JOIN public.users u ON u.id=m."userId"
        LEFT JOIN public.merchant_onboarding_applications a ON a.merchant_id=m.id AND a.gateway_mode=:mode
        LEFT JOIN public.merchant_commission_policies p ON p.merchant_id=m.id
        WHERE m.id=:id ${transaction ? 'FOR UPDATE OF m FOR SHARE OF u' : ''}`, {type:QueryTypes.SELECT,transaction,
        replacements:{id,mode:mode(),version:MerchantOnboardingPolicy.eligibilityVersion,minimumAge:MerchantOnboardingPolicy.minimumAge}});
    if (!row) throw new LifecycleError('Merchant not found.',404);
    return row;
}

async function legalIssue(userId:number, transaction?:Transaction) {
    try { await assertCurrentLegalAcknowledgments(userId,transaction,mode()==='live'?'live':'onboarding'); return null; }
    catch (error) { if (error instanceof LegalRequirementError) return error.message; throw error; }
}
function requirements(row:LifecycleRow, legal:string|null) {
    return [
        ...(!row.verified ? ['The merchant must verify its email.'] : []),
        ...(!row.business_ready ? ['The merchant must complete the representative and phone information.'] : []),
        ...(!row.eligible ? ['The merchant must attest to the current eligibility policy.'] : []),
        ...(legal ? [legal] : []),
        ...(!row.linked || !row.settlement_verified ? ['Independent verification of the current linked settlement account is required.'] : []),
        ...(row.settlement_pending ? ['Resolve the open settlement request before reinstating the merchant.'] : []),
        ...(mode()==='live' && row.application_status!=='APPROVED' ? ['The production merchant application must be approved.'] : []),
    ];
}
export const operationalStatus = (status:string, hasLink:boolean, application?:string|null) =>
    status==='approved' && hasLink ? 'ACTIVE' : status==='suspended' ? 'SUSPENDED'
        : status==='rejected' ? 'REJECTED' : status==='approved' ||
            ['SETTLEMENT_APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED','ACTIVATION_FAILED','SIMULATED_ACTIVATED'].includes(application ?? '')
            ? 'AWAITING_ACTIVATION' : 'PENDING';

export async function merchantLifecycleDetails(id:number) {
    const row = await getMerchant(id);
    const legal = await legalIssue(row.user_id);
    const history = await sequelize.query(`SELECT decision,previous_status,merchant_reason,reason,admin_user_id,created_at
        FROM public.merchant_approval_events WHERE merchant_id=:id ORDER BY id DESC LIMIT 30`,
        {type:QueryTypes.SELECT,replacements:{id}});
    const {user_id,...safe} = row;
    return { ...safe, operational_status:operationalStatus(row.status,row.linked,row.application_status), current_legal:!legal,
        changes_enabled:lifecycleEnabled(), reinstatement_requirements:row.status==='suspended' ? requirements(row,legal) : [], history };
}

export async function updateMerchantLifecycle(input:{
    id:number; adminId:number; action:'suspend'|'reinstate'; merchantReason:string; internalNote:string; operationKey:string;
}) {
    const {id,adminId,action,merchantReason,internalNote,operationKey} = input;
    const decision = action==='suspend' ? 'suspended' : 'reinstated';
    return sequelize.transaction(async transaction => {
        if(mode()==='live') {
            if(process.env.MERCHANT_LIFECYCLE_ENABLED!=='true') throw new LifecycleError('Production merchant lifecycle changes are disabled.');
        } else {
            if(!localConfig()) throw new LifecycleError('Merchant lifecycle changes are unavailable in this environment.');
            const [db] = await sequelize.query<{db:string;host:string}>('SELECT current_database() AS db, host(inet_server_addr()) AS host',
                {type:QueryTypes.SELECT,transaction});
            if(db?.db!=='pv_unified_local_v2' || db.host!=='127.0.0.1') throw new LifecycleError('Merchant lifecycle changes require the local pilot database.');
        }
        const [admin] = await sequelize.query('SELECT id FROM public.users WHERE id=:adminId AND role=\'admin\' FOR SHARE',
            {type:QueryTypes.SELECT,transaction,replacements:{adminId}});
        if(!admin) throw new LifecycleError('Administrator access is required.',403);
        const row = await getMerchant(id,transaction);
        const params = {id,adminId,decision,merchantReason,internalNote,operationKey,mode:mode()};
        const [prior] = await sequelize.query<{decision:string;admin_user_id:number;merchant_reason:string;reason:string|null}>(
            'SELECT decision,admin_user_id,merchant_reason,reason FROM public.merchant_approval_events WHERE merchant_id=:id AND operation_key=:operationKey',
            {type:QueryTypes.SELECT,transaction,replacements:params});
        if(prior) {
            if(prior.decision!==decision || prior.admin_user_id!==adminId || prior.merchant_reason!==merchantReason ||
                (prior.reason ?? '')!==internalNote) throw new LifecycleError('The operation key was used for a different decision.');
            return {status:row.status,replayed:true};
        }
        if(action==='suspend' && operationalStatus(row.status,row.linked,row.application_status)!=='ACTIVE') {
            throw new LifecycleError('Only active merchants can be suspended.');
        }
        if(action==='reinstate') {
            if(row.status!=='suspended') throw new LifecycleError('Only suspended merchants can be reinstated.');
            const unmet = requirements(row,await legalIssue(row.user_id,transaction));
            if(unmet.length) throw new LifecycleError(unmet.join(' '));
        }
        const status = action==='suspend' ? 'suspended' : 'approved';
        await sequelize.query('UPDATE public.merchants SET status=:status,"updatedAt"=now() WHERE id=:id',
            {transaction,replacements:{id,status}});
        const [event] = await sequelize.query<{id:string}>(`INSERT INTO public.merchant_approval_events
            (merchant_id,admin_user_id,decision,reason,merchant_reason,previous_status,gateway_mode,operation_key)
            VALUES(:id,:adminId,:decision,NULLIF(:internalNote,''),:merchantReason,:previous,:mode,:operationKey)
            RETURNING id::text`, {type:QueryTypes.SELECT,transaction,replacements:{...params,previous:row.status}});
        await sequelize.query(`INSERT INTO public.settlement_notification_outbox(merchant_event_id,recipient_type,event_type)
            VALUES (:eventId,'merchant',:eventType),(:eventId,'admin',:eventType)`, {transaction,
            replacements:{eventId:event.id,eventType:action==='suspend'?'MERCHANT_SUSPENDED':'MERCHANT_REINSTATED'}});
        return {status,replayed:false};
    });
}

export async function suspensionForUser(userId:number) {
    const [row] = await sequelize.query(`SELECT m.id,m.name,e.merchant_reason AS reason,e.created_at AS suspended_at
        FROM public.merchants m LEFT JOIN LATERAL (SELECT merchant_reason,created_at FROM public.merchant_approval_events
            WHERE merchant_id=m.id AND decision='suspended' ORDER BY id DESC LIMIT 1) e ON true
        WHERE m."userId"=:userId AND m.status='suspended' ORDER BY e.created_at DESC NULLS LAST,m.id LIMIT 1`,
        {type:QueryTypes.SELECT,replacements:{userId}});
    return row ?? null;
}
