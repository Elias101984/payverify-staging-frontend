import axios from 'axios';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
import { assertCurrentLegalAcknowledgments } from './LegalAcknowledgmentService';
import { MerchantOnboardingPolicy } from './MerchantOnboardingPolicy';
import { liveActivationEnabled } from './SettlementActivationService';

export function legacyReconciliationEnabled(): boolean {
    return liveActivationEnabled() && process.env.SETTLEMENT_LEGACY_RECONCILIATION_ENABLED === 'true';
}

type LegacyMerchant = {
    user_id: number; name: string; account_number: string | null; bank_name: string | null;
    subaccount_code: string; subaccount_id: string; committed_evidence: boolean;
};

const normalize = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();

async function verifyLegacySettlement(merchant: LegacyMerchant): Promise<void> {
    if (!/^\d{10}$/.test(merchant.account_number ?? '') || !merchant.bank_name?.trim()) {
        throw new Error('Existing local settlement evidence is incomplete.');
    }
    const response = await axios.get(
        'https://api.paystack.co/subaccount/' + encodeURIComponent(merchant.subaccount_code), {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
            timeout: 10000, maxRedirects: 0
        }
    );
    const account = response.data?.data;
    if (response.data?.status !== true || account?.domain !== 'live' || account.active !== true ||
        account.currency !== 'NGN' || account.product !== 'collection' ||
        account.subaccount_code !== merchant.subaccount_code || !Number.isSafeInteger(account.id) ||
        String(account.id) !== String(merchant.subaccount_id) || account.account_number !== merchant.account_number ||
        typeof account.settlement_bank !== 'string' || normalize(account.settlement_bank) !== normalize(merchant.bank_name) ||
        typeof account.account_name !== 'string' || normalize(account.account_name) !== normalize(merchant.name)) {
        throw new Error('Independent settlement verification did not match the merchant.');
    }
}

export async function reconcileLegacyMerchant(merchantId: number, adminId: number, reason: string) {
    if (!legacyReconciliationEnabled()) throw new Error('Legacy reconciliation is disabled.');
    if (!Number.isSafeInteger(merchantId) || merchantId <= 0 || !Number.isSafeInteger(adminId) || adminId <= 0 ||
        typeof reason !== 'string' || reason.trim().length < 10 || reason.trim().length > 500) {
        throw new Error('Invalid reconciliation request.');
    }

    await sequelize.transaction(async transaction => {
        const values = { merchantId, adminId, minimumAge: MerchantOnboardingPolicy.minimumAge,
            policyVersion: MerchantOnboardingPolicy.eligibilityVersion };
        const [merchant] = await sequelize.query<LegacyMerchant>(
            `SELECT u.id AS user_id, m.name, m.account_number, m.bank_name,
                    m.paystack_subaccount_code AS subaccount_code, m.paystack_subaccount_id AS subaccount_id,
                    EXISTS (
                        SELECT 1 FROM public.settlement_activation_operations o
                        JOIN public.settlement_account_change_requests r ON r.id=o.request_id AND r.merchant_id=o.merchant_id
                        WHERE o.merchant_id=m.id AND o.gateway_mode='live' AND o.status='COMMITTED'
                          AND o.authorized_by=u.id AND r.requested_by=u.id AND r.gateway_mode='live' AND r.status='ACTIVATED'
                          AND r.reviewed_by IS NOT NULL AND r.reviewed_by<>u.id AND r.reviewed_at IS NOT NULL
                          AND o.provider_subaccount_code=m.paystack_subaccount_code
                          AND o.provider_subaccount_id=m.paystack_subaccount_id
                    ) AS committed_evidence
             FROM public.merchants m
             JOIN public.users u ON u.id=m."userId"
             JOIN public.users admin ON admin.id=:adminId AND admin.role='admin'
             WHERE m.id=:merchantId AND m.status='pending' AND u.id<>admin.id
               AND u.role='merchant' AND u.email_verified_at IS NOT NULL
               AND char_length(trim(m.representative_name))>=2 AND m.phone ~ '^\\+[1-9][0-9]{7,14}$'
               AND m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$' AND m.paystack_subaccount_id>0
               AND NOT EXISTS (SELECT 1 FROM public.settlement_account_change_requests r
                    WHERE r.merchant_id=m.id AND r.gateway_mode='live' AND r.status IN
                        ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED'))
               AND EXISTS (SELECT 1 FROM public.merchant_eligibility_attestations e
                    WHERE e.merchant_id=m.id AND e.user_id=u.id AND e.policy_version=:policyVersion
                      AND e.minimum_age=:minimumAge AND e.age_confirmed AND e.authorized_representative_confirmed)
             FOR UPDATE OF m,u FOR SHARE OF admin`,
            { type: QueryTypes.SELECT, transaction, replacements: values }
        );
        if (!merchant) throw new Error('Merchant, administrator or onboarding prerequisites are ineligible.');
        const [application] = await sequelize.query(
            `SELECT id FROM public.merchant_onboarding_applications
             WHERE merchant_id=:merchantId AND gateway_mode='live' AND request_id IS NULL
                 AND status='UNDER_REVIEW' FOR UPDATE`,
            { type: QueryTypes.SELECT, transaction, replacements: values }
        );
        if (!application) throw new Error('A submitted linked application is required.');
        await assertCurrentLegalAcknowledgments(merchant.user_id, transaction, 'live');
        if (!merchant.committed_evidence) {
            await verifyLegacySettlement(merchant);
            await assertCurrentLegalAcknowledgments(merchant.user_id, transaction, 'live');
        }

        await sequelize.query(
            `UPDATE public.merchants SET status='approved', "updatedAt"=now() WHERE id=:merchantId`,
            { transaction, replacements: values }
        );
        await sequelize.query(
            `INSERT INTO public.merchant_approval_events (merchant_id,admin_user_id,decision,reason,gateway_mode,settlement_fingerprint)
             SELECT :merchantId,:adminId,'approved',:auditReason,'live',
                encode(sha256(convert_to(paystack_subaccount_code||':'||paystack_subaccount_id::text,'UTF8')),'hex')
             FROM public.merchants WHERE id=:merchantId`,
            { transaction, replacements: { ...values, auditReason:
                (merchant.committed_evidence ? 'Legacy reconciliation [committed live activation]: ' :
                    'Legacy reconciliation [independent Paystack verification]: ') + reason.trim() } }
        );
    });
}
