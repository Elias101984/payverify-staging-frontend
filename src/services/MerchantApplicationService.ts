import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';
import { assertCurrentLegalAcknowledgments } from './LegalAcknowledgmentService';
import { MerchantOnboardingPolicy } from './MerchantOnboardingPolicy';
import { liveOwnershipEnabled } from './SettlementActivationService';

export const applicationMode = () => process.env.NODE_ENV === 'production' ? 'live' as const : 'test' as const;

export class ApplicationRequirementError extends Error {}

async function requireApplicationEnvironment(transaction: Transaction) {
    if (applicationMode() === 'live') {
        if (liveOwnershipEnabled()) return;
    } else if (process.env.NODE_ENV === 'development' && !process.env.DATABASE_URL &&
        process.env.DB_HOST === '127.0.0.1' && process.env.DB_NAME === 'pv_unified_local_v2') {
        const [db] = await sequelize.query<{ db: string; host: string }>(
            'SELECT current_database() AS db, host(inet_server_addr()) AS host',
            { type: QueryTypes.SELECT, transaction }
        );
        if (db?.db === 'pv_unified_local_v2' && db.host === '127.0.0.1') return;
    }
    throw new ApplicationRequirementError('Application submission is unavailable in this environment.');
}

type Application = { id: string; status: string; submitted_at: string; review_reason: string | null; request_id: string | null };
const publicApplication = 'id::text, status, submitted_at, review_reason, request_id';

export async function getMerchantApplication(userId: number) {
    const [row] = await sequelize.query<{ application: Application | null; settlement_ready: boolean; settlement: object | null }>(
        `SELECT (SELECT jsonb_build_object('id',a.id::text,'status',a.status,'submitted_at',a.submitted_at,
                           'review_reason',a.review_reason,'request_id',a.request_id,'business_name',m.name)
                 FROM public.merchant_onboarding_applications a
                 WHERE a.merchant_id=m.id AND a.user_id=:userId AND a.gateway_mode=:mode) AS application,
                jsonb_build_object('bank',COALESCE(m.bank_name,r.bank_code),'lastFour',COALESCE(r.account_last_four,right(m.account_number,4)),
                    'ownership',r.ownership_type,'verification',CASE WHEN m.paystack_subaccount_id>0
                        THEN 'Existing linkage · reconciliation may be required'
                        WHEN r.id IS NOT NULL THEN 'Settlement details saved for review' END) AS settlement,
                (COALESCE(m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$' AND m.paystack_subaccount_id>0,false)
                 OR EXISTS (SELECT 1 FROM public.settlement_account_change_requests r
                            WHERE r.merchant_id=m.id AND r.requested_by=:userId AND r.gateway_mode=:mode
                               AND r.status IN ('PENDING_REVIEW','APPROVED'))) AS settlement_ready
         FROM public.merchants m LEFT JOIN LATERAL (
           SELECT id,bank_code,account_last_four,ownership_type FROM public.settlement_account_change_requests
           WHERE merchant_id=m.id AND requested_by=:userId AND gateway_mode=:mode AND status IN ('PENDING_REVIEW','APPROVED')
           ORDER BY created_at DESC LIMIT 1
         ) r ON m.paystack_subaccount_id IS NULL
         WHERE m."userId"=:userId
           AND (SELECT count(*) FROM public.merchants owned WHERE owned."userId"=:userId)=1`,
        { type: QueryTypes.SELECT, replacements: { userId, mode: applicationMode() } }
    );
    return row ?? { application: null, settlement_ready: false, settlement: null };
}

export async function submitMerchantApplication(userId: number, response?: string): Promise<Application> {
    return sequelize.transaction(async transaction => {
        await requireApplicationEnvironment(transaction);
        const mode = applicationMode();
        const params = { userId, mode, policyVersion: MerchantOnboardingPolicy.eligibilityVersion,
            minimumAge: MerchantOnboardingPolicy.minimumAge };
        const merchants = await sequelize.query<{
            id: number; status: string; verified: boolean; business_complete: boolean; eligible: boolean; linked: boolean;
        }>(
            `SELECT m.id,m.status,u.email_verified_at IS NOT NULL AS verified,
                (char_length(trim(m.name)) BETWEEN 2 AND 200 AND char_length(trim(m.representative_name)) BETWEEN 2 AND 200
                    AND m.phone ~ '^\\+[1-9][0-9]{7,14}$') AS business_complete,
                (m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$' AND m.paystack_subaccount_id>0) AS linked,
                EXISTS (SELECT 1 FROM public.merchant_eligibility_attestations e
                    WHERE e.merchant_id=m.id AND e.user_id=u.id AND e.policy_version=:policyVersion
                      AND e.minimum_age=:minimumAge AND e.age_confirmed AND e.authorized_representative_confirmed) AS eligible
             FROM public.merchants m JOIN public.users u ON u.id=m."userId"
             WHERE u.id=:userId AND u.role='merchant' ORDER BY m.id FOR UPDATE OF m FOR SHARE OF u`,
            { type: QueryTypes.SELECT, transaction, replacements: params });
        if (merchants.length !== 1) throw new ApplicationRequirementError('A unique merchant profile is required.');
        const merchant = merchants[0];
        const replacements = { ...params, merchantId: merchant.id };
        const [existing] = await sequelize.query<Application>(
            `SELECT ${publicApplication} FROM public.merchant_onboarding_applications
             WHERE merchant_id=:merchantId AND user_id=:userId AND gateway_mode=:mode FOR UPDATE`,
            { type: QueryTypes.SELECT, transaction, replacements });
        const returning = existing?.status === 'ADDITIONAL_INFORMATION_REQUIRED' && response !== undefined && !existing.request_id;
        if (existing && !returning) return existing;
        if (!existing && response !== undefined) throw new ApplicationRequirementError('No application is awaiting a response.');

        if (merchant.status !== 'pending' || !merchant.verified || !merchant.business_complete || !merchant.eligible) {
            throw new ApplicationRequirementError('Verify your email and complete business information and eligibility.');
        }
        await assertCurrentLegalAcknowledgments(userId, transaction, mode === 'live' ? 'live' : 'onboarding');
        if (returning) {
            if (!merchant.linked) throw new ApplicationRequirementError('The existing settlement link is unavailable.');
            const [updated] = await sequelize.query<Application>(
                `UPDATE public.merchant_onboarding_applications SET status='UNDER_REVIEW',
                     merchant_response=:response, updated_at=now()
                 WHERE id=:id RETURNING ${publicApplication}`,
                { type: QueryTypes.SELECT, transaction, replacements: { id: existing.id, response } });
            return updated;
        }

        const [request] = merchant.linked ? [] : await sequelize.query<{ id: string; status: string }>(
            `SELECT id,status FROM public.settlement_account_change_requests
             WHERE merchant_id=:merchantId AND requested_by=:userId AND gateway_mode=:mode
               AND status IN ('PENDING_REVIEW','APPROVED')
             ORDER BY created_at DESC LIMIT 1`,
            { type: QueryTypes.SELECT, transaction, replacements });
        if (!merchant.linked && !request) throw new ApplicationRequirementError('Complete settlement account verification before submitting.');

        const [snapshot] = await sequelize.query<{ details: object }>(
            `SELECT jsonb_build_object('business_name',m.name,'representative',m.representative_name,
                       'phone',m.phone,'registration_number',m.cac_number,'email',u.email,
                       'eligibility_version',:policyVersion,'existing_settlement',:linked,
                       'settlement_bank_code',(SELECT bank_code FROM public.settlement_account_change_requests WHERE id=:requestId),
                       'settlement_last_four',COALESCE((SELECT account_last_four FROM public.settlement_account_change_requests
                            WHERE id=:requestId), right(m.account_number,4))) AS details
             FROM public.merchants m JOIN public.users u ON u.id=m."userId" WHERE m.id=:merchantId`,
            { type: QueryTypes.SELECT, transaction, replacements: { ...replacements, linked: Boolean(merchant.linked), requestId: request?.id ?? null } });
        const [created] = await sequelize.query<Application>(
            `INSERT INTO public.merchant_onboarding_applications (merchant_id,user_id,gateway_mode,request_id,status,submitted_snapshot)
             VALUES (:merchantId,:userId,:mode,:requestId,:status,CAST(:snapshot AS jsonb)) RETURNING ${publicApplication}`,
            { type: QueryTypes.SELECT, transaction, replacements: { ...replacements, requestId: request?.id ?? null,
                snapshot: JSON.stringify(snapshot.details), status: request?.status === 'APPROVED' ? 'SETTLEMENT_APPROVED' : 'UNDER_REVIEW' } });
        await sequelize.query(
            `INSERT INTO public.settlement_notification_outbox(application_id,recipient_type,event_type) VALUES
                (:id,'admin','APPLICATION_REVIEW_REQUIRED'),(:id,'merchant','APPLICATION_SUBMITTED')`,
            { transaction, replacements: { id: created.id } });
        return created;
    });
}

export async function reviewLinkedApplication(id: string, adminId: number, decision: string, reason: string, internalNote = '') {
    if (!['ADDITIONAL_INFORMATION_REQUIRED', 'REJECTED'].includes(decision)) {
        throw new ApplicationRequirementError('Use verified settlement reconciliation for approval.');
    }
    return sequelize.transaction(async transaction => {
        await requireApplicationEnvironment(transaction);
        const [updated] = await sequelize.query(
            `UPDATE public.merchant_onboarding_applications a SET status=:decision,review_reason=:reason,
                    reviewed_by=:adminId,
                    internal_review_note=COALESCE(NULLIF(:internalNote,''),a.internal_review_note),updated_at=now()
             WHERE a.id=:id AND a.gateway_mode=:mode AND a.request_id IS NULL
                AND a.status='UNDER_REVIEW' AND a.user_id<>:adminId
                AND EXISTS (SELECT 1 FROM public.users u WHERE u.id=:adminId AND u.role='admin')
             RETURNING a.id`,
            { transaction, type: QueryTypes.SELECT, replacements: { id, adminId, mode: applicationMode(), decision, reason, internalNote } });
        if (!updated) throw new ApplicationRequirementError('This linked application is not awaiting review.');
    });
}
