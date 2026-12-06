import axios from 'axios';
import { randomUUID } from 'crypto';
import { MerchantOnboardingPolicy } from './MerchantOnboardingPolicy';
import { User } from '../models/User';
import { DocumentEncryptionService } from './DocumentEncryptionService';
import { assertCurrentLegalAcknowledgments } from './LegalAcknowledgmentService';
import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';

type ActivationMode = 'test' | 'live';

export function liveOwnershipEnabled(): boolean {
    return process.env.NODE_ENV === 'production' &&
        process.env.SETTLEMENT_OWNERSHIP_LIVE_ENABLED === 'true' &&
        /^sk_live_[A-Za-z0-9]+$/.test(process.env.PAYSTACK_SECRET_KEY || '');
}

export function liveActivationEnabled(): boolean {
    return liveOwnershipEnabled() &&
        process.env.SETTLEMENT_ACTIVATION_LIVE_ENABLED === 'true';
}

async function assertActivationEnvironment(mode: ActivationMode, transaction: Transaction) {
    if (mode === 'test') return assertLocalActivationEnvironment(transaction);
    if (!liveActivationEnabled()) throw new Error('Live settlement activation is disabled.');
}

const accountKey = (mode: ActivationMode) => new DocumentEncryptionService(
    mode === 'live' ? 'live-v1' : 'local-v1',
    (mode === 'live' ? process.env.OWNERSHIP_LIVE_KEY : process.env.OWNERSHIP_LOCAL_KEY) || ''
);

const normalizeName = (name: string) => name.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ').trim();

type EncryptedAccount = {
    merchant_id: number; encrypted_account: Buffer; account_iv: string;
    account_auth_tag: string; key_version: string; bank_code: string;
    account_last_four: string; ownership_type: string;
};

function decryptAccount(mode: ActivationMode, row: EncryptedAccount, requestId: string) {
    const account = JSON.parse(accountKey(mode).decrypt({
        ciphertext: row.encrypted_account, iv: row.account_iv,
        authTag: row.account_auth_tag, keyVersion: row.key_version
    }, JSON.stringify(['account', String(row.merchant_id), requestId])).toString('utf8'));
    if (typeof account.accountNumber !== 'string' || !/^\d{10}$/.test(account.accountNumber) ||
        account.accountNumber.slice(-4) !== row.account_last_four || account.bankCode !== row.bank_code ||
        !/^\d{2,10}$/.test(row.bank_code) || account.ownership !== row.ownership_type ||
        typeof account.accountName !== 'string' || !account.accountName.trim()) {
        throw new Error('Account integrity failure.');
    }
    return { accountNumber: account.accountNumber as string, accountName: account.accountName as string };
}

const eligibility = {
    policyVersion: MerchantOnboardingPolicy.eligibilityVersion,
    minimumAge: MerchantOnboardingPolicy.minimumAge
};

const merchantState = `(
    (m.status = 'pending' AND NULLIF(TRIM(m.paystack_subaccount_code), '') IS NULL
        AND m.paystack_subaccount_id IS NULL)
    OR (:mode = 'live' AND m.status IN ('pending','approved')
        AND m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]+$'
        AND m.paystack_subaccount_id > 0)
)`;

// PAYVERIFY_ACTIVATION_ORCHESTRATION_V1

export async function assertLocalActivationEnvironment(
    transaction: Transaction
): Promise<void> {
    if (
        process.env.NODE_ENV !== 'development' ||
        process.env.DATABASE_URL ||
        process.env.DB_HOST !== '127.0.0.1' ||
        process.env.DB_NAME !== 'pv_unified_local_v2' ||
        process.env.OWNERSHIP_WORKFLOW_LOCAL_ENABLED !== 'true' ||
        process.env.SETTLEMENT_ACTIVATION_TEST_ENABLED !== 'true' ||
        !/^sk_test_[A-Za-z0-9]+$/.test(
            process.env.PAYSTACK_SECRET_KEY || ''
        )
    ) {
        throw new Error('Test settlement activation is disabled.');
    }

    const rows = await sequelize.query<{
        database_name: string;
        server_host: string;
    }>(
        `SELECT current_database() AS database_name,
                host(inet_server_addr()) AS server_host`,
        {
            type: QueryTypes.SELECT,
            transaction
        }
    );

    if (
        rows.length !== 1 ||
        rows[0].database_name !== 'pv_unified_local_v2' ||
        rows[0].server_host !== '127.0.0.1'
    ) {
        throw new Error('Unexpected activation database.');
    }
}

export type ActivationStatus =
    | 'RESERVED'
    | 'DISPATCHED'
    | 'RECONCILIATION_REQUIRED'
    | 'PROVIDER_CONFIRMED'
    | 'COMMITTED'
    | 'FAILED_NO_CREATION';

const allowedTransitions:
    Record<ActivationStatus, readonly ActivationStatus[]> = {
        RESERVED: ['DISPATCHED', 'FAILED_NO_CREATION'],
        DISPATCHED: [
            'PROVIDER_CONFIRMED',
            'RECONCILIATION_REQUIRED'
        ],
        RECONCILIATION_REQUIRED: [
            'PROVIDER_CONFIRMED',
            'FAILED_NO_CREATION'
        ],
        PROVIDER_CONFIRMED: [
            'COMMITTED',
            'RECONCILIATION_REQUIRED'
        ],
        COMMITTED: [],
        FAILED_NO_CREATION: []
    };

export function assertActivationTransition(
    current: ActivationStatus,
    next: ActivationStatus
): void {
    if (!allowedTransitions[current]?.includes(next)) {
        throw new Error('Invalid activation state transition.');
    }
}

// PAYVERIFY_ACTIVATION_RESERVATION_V1

async function reserveActivation(
    requestId: string,
    userId: number,
    password: string,
    mode: ActivationMode,
    key: string
) {

    if (
        typeof password !== 'string' || !password ||
        Buffer.byteLength(password, 'utf8') > 72 ||
        !Number.isSafeInteger(userId) ||
        userId <= 0 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
    ) {
        throw new Error('Invalid activation request.');
    }

    return sequelize.transaction(async transaction => {

        await assertActivationEnvironment(mode, transaction);

        const replacements = { requestId, userId, mode, ...eligibility };

        const rows = await sequelize.query<{
            merchant_id: number;
            business_name: string;
            encrypted_account: Buffer;
            account_iv: string;
            account_auth_tag: string;
            key_version: string;
            bank_code: string;
            account_last_four: string;
            ownership_type: string;
            merchant_status: string;
            reviewed_subaccount_code: string | null;
            prior_code: string | null;
            prior_id: string | null;
        }>(
            `SELECT r.merchant_id, m.name AS business_name, r.encrypted_account, r.account_iv,
                    r.account_auth_tag, r.key_version, r.bank_code,
                    r.account_last_four, r.ownership_type,
                    r.reviewed_subaccount_code, m.status AS merchant_status, m.paystack_subaccount_code AS prior_code, m.paystack_subaccount_id AS prior_id
             FROM public.settlement_account_change_requests r
             JOIN public.merchants m
               ON m.id = r.merchant_id
             JOIN public.users u
               ON u.id = m."userId"
             WHERE r.id = :requestId
               AND r.requested_by = :userId
               AND m."userId" = :userId
               AND r.status = 'APPROVED'
               AND r.gateway_mode = :mode
               AND r.reviewed_by IS NOT NULL
               AND r.reviewed_by <> :userId
               AND EXISTS (SELECT 1 FROM public.users reviewer WHERE reviewer.id = r.reviewed_by AND reviewer.role = 'admin')
               AND r.reviewed_at IS NOT NULL
               AND ${merchantState}
               AND u.email_verified_at IS NOT NULL
               AND NULLIF(TRIM(m.representative_name), '') IS NOT NULL
               AND NULLIF(TRIM(m.phone), '') IS NOT NULL
               AND EXISTS (
                   SELECT 1
                   FROM public.merchant_eligibility_attestations e
                   WHERE e.merchant_id = m.id
                     AND e.user_id = :userId
                     AND e.policy_version = :policyVersion
                     AND e.minimum_age = :minimumAge
                     AND e.age_confirmed = true
                     AND e.authorized_representative_confirmed = true
               )
             FOR UPDATE OF r, m, u`,
            {
                type: QueryTypes.SELECT,
                replacements,
                transaction
            }
        );

        if (rows.length !== 1) {
            throw new Error(
                'Settlement request is not eligible for activation.'
            );
        }

        await assertCurrentLegalAcknowledgments(
            userId,
            transaction, mode === 'live' ? 'live' : 'onboarding'
        );

        // PAYVERIFY_ACTIVATION_AUTHORIZATION_V1
        const user = await User.findByPk(userId, { transaction });
        if (!user || user.role !== 'merchant' ||
            !(await user.comparePassword(password))) {
            throw new Error('Authentication failed.');
        }
        const row = rows[0];
        const merchantId = row.merchant_id;
        const account = decryptAccount(mode, row, requestId);
        const correlation = mode === 'live' ? randomUUID() : null;
        // A pending merchant may already have a provider link from a controlled earlier setup.
        const adoptExisting = mode === 'live' && row.merchant_status === 'pending' && Boolean(row.prior_code);
        let result: any;
        try {
            const response = await axios.get('https://api.paystack.co/bank/resolve', {
                headers: { Authorization: `Bearer ${key}` },
                params: { account_number: account.accountNumber, bank_code: row.bank_code },
                timeout: 10000, maxRedirects: 0
            });
            result = response.data;
        } catch {
            throw new Error('Bank revalidation unavailable.');
        }
        if (result?.status !== true ||
            String(result.data?.account_number) !== account.accountNumber ||
            typeof result.data?.account_name !== 'string' ||
            normalizeName(result.data.account_name) !== normalizeName(account.accountName)) {
            throw new Error('Bank account details changed; ownership review required.');
        }
        await assertCurrentLegalAcknowledgments(userId, transaction, mode === 'live' ? 'live' : 'onboarding');

        await sequelize.query(
            `INSERT INTO public.settlement_activation_operations
                (request_id, merchant_id, authorized_by,
                 gateway_mode, status, provider_correlation, prior_subaccount_code, prior_subaccount_id,
                 adopt_existing, provider_subaccount_code, provider_subaccount_id)
             VALUES
                (:requestId, :merchantId, :userId,
                 :mode, 'RESERVED', :correlation, :priorCode, :priorId,
                 :adoptExisting, :providerCode, :providerId)`,
            {
                replacements: {
                    requestId,
                    merchantId,
                    userId, mode, correlation, priorCode: row.prior_code, priorId: row.prior_id, adoptExisting,
                    providerCode: adoptExisting ? row.prior_code : null,
                    providerId: adoptExisting ? row.prior_id : null
                },
                transaction
            }
        );

        await sequelize.query(
            `UPDATE public.settlement_account_change_requests
             SET status = 'ACTIVATION_PENDING',
                 updated_at = now()
             WHERE id = :requestId
               AND status = 'APPROVED'`,
            {
                replacements,
                transaction
            }
        );

        await sequelize.query(
            `INSERT INTO public.settlement_account_audit_events
                (request_id, actor_user_id, event_type)
             VALUES
                (:requestId, :userId, :event)`,
            {
                replacements: { ...replacements, event: mode.toUpperCase() + '_ACTIVATION_RESERVED' },
                transaction
            }
        );

        return {
            requestId,
            status: 'RESERVED' as const,
            businessName: row.business_name,
            bankCode: row.bank_code,
            accountNumber: account.accountNumber,
            accountName: account.accountName,
            correlation,
            adoptExisting,
            reviewedSubaccount: row.reviewed_subaccount_code
        };
    });
}

// PAYVERIFY_ACTIVATION_DISPATCH_V1

async function markActivationDispatched(
    requestId: string,
    userId: number,
    mode: ActivationMode
): Promise<void> {

    if (
        !Number.isSafeInteger(userId) ||
        userId <= 0 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
    ) {
        throw new Error('Invalid activation request.');
    }

    await sequelize.transaction(async transaction => {

        await assertActivationEnvironment(mode, transaction);

        const replacements = { requestId, userId, mode, ...eligibility };

        const rows = await sequelize.query<{
            status: ActivationStatus;
        }>(
            `SELECT o.status
             FROM public.settlement_activation_operations o
             JOIN public.settlement_account_change_requests r
               ON r.id = o.request_id
              AND r.merchant_id = o.merchant_id
             JOIN public.merchants m
               ON m.id = o.merchant_id
             JOIN public.users u
               ON u.id = m."userId"
             WHERE o.request_id = :requestId
               AND o.authorized_by = :userId
               AND o.gateway_mode = :mode
               AND r.requested_by = :userId
               AND m."userId" = :userId
               AND r.status = 'ACTIVATION_PENDING' AND r.gateway_mode = :mode
               AND r.reviewed_by IS NOT NULL
               AND r.reviewed_by <> :userId
               AND EXISTS (SELECT 1 FROM public.users reviewer WHERE reviewer.id = r.reviewed_by AND reviewer.role = 'admin')
               AND ${merchantState}
               AND u.email_verified_at IS NOT NULL
               AND m.paystack_subaccount_code IS NOT DISTINCT FROM o.prior_subaccount_code
               AND m.paystack_subaccount_id IS NOT DISTINCT FROM o.prior_subaccount_id
               AND EXISTS (
                   SELECT 1
                   FROM public.merchant_eligibility_attestations e
                   WHERE e.merchant_id = m.id
                     AND e.user_id = :userId
                     AND e.policy_version = :policyVersion
                     AND e.minimum_age = :minimumAge
                     AND e.age_confirmed = true
                     AND e.authorized_representative_confirmed = true
               )
             FOR UPDATE OF o, r, m, u`,
            {
                type: QueryTypes.SELECT,
                replacements,
                transaction
            }
        );

        if (rows.length !== 1) {
            throw new Error('Activation operation is not eligible.');
        }

        assertActivationTransition(
            rows[0].status,
            'DISPATCHED'
        );

        await assertCurrentLegalAcknowledgments(
            userId,
            transaction, mode === 'live' ? 'live' : 'onboarding'
        );

        const updated = await sequelize.query<{
            request_id: string;
        }>(
            `UPDATE public.settlement_activation_operations
             SET status = 'DISPATCHED',
                 updated_at = now()
             WHERE request_id = :requestId
               AND authorized_by = :userId
               AND gateway_mode = :mode
               AND status = 'RESERVED'
             RETURNING request_id`,
            {
                type: QueryTypes.SELECT,
                replacements,
                transaction
            }
        );

        if (updated.length !== 1) {
            throw new Error('Activation dispatch conflict.');
        }

        await sequelize.query(
            `INSERT INTO public.settlement_account_audit_events
                (request_id, actor_user_id, event_type)
             VALUES
                (:requestId, :userId, :event)`,
            {
                replacements: { ...replacements, event: mode.toUpperCase() + '_ACTIVATION_DISPATCHED' },
                transaction
            }
        );
    });
}
// PAYVERIFY_TEST_PROVIDER_V1
export async function activateSettlementTest(requestId: string, userId: number, password: string): Promise<{ status: 'SIMULATED_ACTIVATED' }> {
    const key = process.env.PAYSTACK_SECRET_KEY || '';
    if (!/^sk_test_[A-Za-z0-9]+$/.test(key)) throw new Error('Test credentials required.');
    const authorized = await reserveActivation(requestId, userId, password, 'test', key);
    await markActivationDispatched(requestId, userId, 'test');
    const replacements = { requestId, userId };
    const options = { headers: { Authorization: `Bearer ${key}` }, timeout: 15000, maxRedirects: 0 };
    let code: string | undefined;
    let id: number | undefined;
    try {
        const response = await axios.post('https://api.paystack.co/subaccount', {
            business_name: authorized.businessName,
            settlement_bank: authorized.bankCode,
            account_number: authorized.accountNumber,
            percentage_charge: 0
        }, options);
        const data = response.data?.data;
        if (response.data?.status !== true || !/^ACCT_[A-Za-z0-9]+$/.test(data?.subaccount_code || '') || !Number.isSafeInteger(data?.id) || data.id <= 0) throw new Error('Unconfirmed creation.');
        code = data.subaccount_code;
        id = data.id;
        await sequelize.transaction(async transaction => {
            await assertLocalActivationEnvironment(transaction);
            const rows = await sequelize.query(`UPDATE public.settlement_activation_operations SET provider_subaccount_code = :code, provider_subaccount_id = :id, updated_at = now() WHERE request_id = :requestId AND authorized_by = :userId AND status = 'DISPATCHED' AND gateway_mode = 'test' RETURNING request_id`, { type: QueryTypes.SELECT, replacements: { ...replacements, code, id }, transaction });
            if (rows.length !== 1) throw new Error('Provider record conflict.');
        });
        await verifyTestSettlementSubaccount(code!, id!, authorized);
        await sequelize.transaction(async transaction => {
            await assertLocalActivationEnvironment(transaction);
            await assertCurrentLegalAcknowledgments(userId, transaction);
            const rows = await sequelize.query(`UPDATE public.settlement_activation_operations SET status = 'PROVIDER_CONFIRMED', updated_at = now() WHERE request_id = :requestId AND authorized_by = :userId AND status = 'DISPATCHED' AND gateway_mode = 'test' AND provider_subaccount_code = :code AND provider_subaccount_id = :id RETURNING request_id`, { type: QueryTypes.SELECT, replacements: { ...replacements, code, id }, transaction });
            if (rows.length !== 1) throw new Error('Confirmation conflict.');
            const requests = await sequelize.query(`UPDATE public.settlement_account_change_requests SET status = 'SIMULATED_ACTIVATED', updated_at = now() WHERE id = :requestId AND requested_by = :userId AND status = 'ACTIVATION_PENDING' RETURNING id`, { type: QueryTypes.SELECT, replacements, transaction });
            if (requests.length !== 1) throw new Error('Request conflict.');
            await sequelize.query(`UPDATE public.settlement_activation_operations SET status = 'COMMITTED', updated_at = now() WHERE request_id = :requestId AND status = 'PROVIDER_CONFIRMED'`, { replacements, transaction });
            await sequelize.query(`INSERT INTO public.settlement_account_audit_events (request_id, actor_user_id, event_type) VALUES (:requestId, :userId, 'TEST_PROVIDER_CONFIRMED')`, { replacements, transaction });
        });
        return { status: 'SIMULATED_ACTIVATED' };
    } catch {
        // A failed write leaves DISPATCHED durable; never automatically retry creation.
        await sequelize.transaction(async transaction => {
            await assertLocalActivationEnvironment(transaction);
            const rows = await sequelize.query(`UPDATE public.settlement_activation_operations SET status = 'RECONCILIATION_REQUIRED', updated_at = now() WHERE request_id = :requestId AND authorized_by = :userId AND gateway_mode = 'test' AND status = 'DISPATCHED' RETURNING request_id`, { type: QueryTypes.SELECT, replacements, transaction });
            if (rows.length !== 1) throw new Error('Inspect durable activation state before any further action.');
            await sequelize.query(`UPDATE public.settlement_account_change_requests SET status = 'RECONCILIATION_REQUIRED', updated_at = now() WHERE id = :requestId AND status = 'ACTIVATION_PENDING'`, { replacements, transaction });
            await sequelize.query(`INSERT INTO public.settlement_account_audit_events (request_id, actor_user_id, event_type) VALUES (:requestId, :userId, 'TEST_RECONCILIATION_REQUIRED')`, { replacements, transaction });
        });
        throw new Error('Test activation requires reconciliation; do not retry creation.');
    }
}
const paystackSubaccounts = 'https://api.paystack.co/subaccount';

function liveOptions() {
    if (!liveActivationEnabled()) throw new Error('Live settlement activation is disabled.');
    return {
        headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
        timeout: 12000,
        maxRedirects: 0
    };
}

type LiveOperation = EncryptedAccount & {
    status: ActivationStatus;
    authorized_by: number;
    provider_correlation: string;
    adopt_existing: boolean;
    reviewed_subaccount_code: string | null;
    provider_subaccount_code: string | null;
    provider_subaccount_id: string | null;
    updated_at: Date;
    created_at: Date;
};

const liveOperationQuery = `
    SELECT r.merchant_id, r.encrypted_account, r.account_iv, r.account_auth_tag,
           r.key_version, r.bank_code, r.account_last_four, r.ownership_type, r.reviewed_subaccount_code,
           o.status, o.authorized_by, o.provider_correlation, o.adopt_existing, o.provider_subaccount_code,
           o.provider_subaccount_id, o.updated_at, o.created_at
    FROM public.settlement_activation_operations o
    JOIN public.settlement_account_change_requests r
      ON r.id = o.request_id AND r.merchant_id = o.merchant_id AND r.gateway_mode = o.gateway_mode
    WHERE o.request_id = :requestId AND o.gateway_mode = 'live'
`;

const validCode = (code: unknown): code is string =>
    typeof code === 'string' && /^ACCT_[A-Za-z0-9]{1,95}$/.test(code);

async function findLiveSubaccount(operation: LiveOperation, suggestedCode?: string) {
    if (operation.reviewed_subaccount_code) {
        if (suggestedCode && suggestedCode !== operation.reviewed_subaccount_code) {
            throw new Error('Recovery reference differs from the independently reviewed subaccount.');
        }
        return operation.reviewed_subaccount_code;
    }
    if (operation.provider_subaccount_code) return operation.provider_subaccount_code;
    if (suggestedCode) return suggestedCode;

    const description = 'PayVerify activation ' + operation.provider_correlation;
    const matches = new Set<string>();
    for (let page = 1; page <= 10; page++) {
        const { data } = await axios.get(paystackSubaccounts, {
            ...liveOptions(),
            params: { page, perPage: 50, from: new Date(operation.created_at.getTime() - 300000).toISOString() }
        });
        if (data?.status !== true || !Array.isArray(data.data) ||
            !Number.isSafeInteger(data.meta?.pageCount)) throw new Error('Provider listing incomplete.');
        for (const subaccount of data.data) {
            if (subaccount?.description === description && validCode(subaccount.subaccount_code)) {
                matches.add(subaccount.subaccount_code);
            }
        }
        if (page >= data.meta.pageCount) break;
        if (page === 10) throw new Error('Provider listing needs manual reconciliation.');
    }
    if (matches.size !== 1) throw new Error('Provider account needs manual reconciliation.');
    return [...matches][0];
}

async function providerBankId(bankCode: string, options: ReturnType<typeof liveOptions>): Promise<number> {
    let next: string | undefined;
    for (let page = 0; page < 10; page++) {
        const { data } = await axios.get('https://api.paystack.co/bank', {
            ...options, params: { country: 'nigeria', use_cursor: true, perPage: 100, next }
        });
        if (data?.status !== true || !Array.isArray(data.data)) break;
        const matching = data.data.find(bank => bank?.code === bankCode && bank.active === true &&
            bank.currency === 'NGN' && Number.isSafeInteger(bank.id) && bank.id > 0);
        if (matching) return matching.id;
        const cursor = data.meta?.next;
        if (typeof cursor !== 'string' || !cursor || cursor === next) break;
        next = cursor;
    }
    throw new Error('Provider bank could not be confirmed.');
}

export async function verifyTestSettlementSubaccount(
    code: string, providerId: string | number,
    account: { accountNumber: string; accountName: string; bankCode: string }
) {
    const key = process.env.PAYSTACK_SECRET_KEY || '';
    if (!/^sk_test_[A-Za-z0-9]+$/.test(key) || !validCode(code)) {
        throw new Error('Invalid test subaccount configuration.');
    }
    const options = { headers: { Authorization: `Bearer ${key}` }, timeout: 15000, maxRedirects: 0 };
    const [response, bankId] = await Promise.all([
        axios.get(paystackSubaccounts + '/' + encodeURIComponent(code), options),
        providerBankId(account.bankCode, options)
    ]);
    const subaccount = response.data?.data;
    if (response.data?.status !== true || subaccount?.domain !== 'test' || subaccount?.active !== true ||
        String(subaccount.id) !== String(providerId) || subaccount.subaccount_code !== code ||
        subaccount.account_number !== account.accountNumber || subaccount.bank !== bankId ||
        typeof subaccount.account_name !== 'string' ||
        normalizeName(subaccount.account_name) !== normalizeName(account.accountName)) {
        throw new Error('Test subaccount verification incomplete.');
    }
}

async function verifyLiveSubaccount(operation: LiveOperation, requestId: string, code: string) {
    if (!validCode(code)) throw new Error('Invalid provider reference.');
    const reviewed = operation.reviewed_subaccount_code;
    if (reviewed && reviewed !== code) throw new Error('Subaccount differs from the reviewed reference.');
    const account = decryptAccount('live', operation, requestId);
    const options = liveOptions();
    const [resolved, fetched, bankId] = await Promise.all([
        axios.get('https://api.paystack.co/bank/resolve', {
            ...options, params: { account_number: account.accountNumber, bank_code: operation.bank_code }
        }),
        axios.get(paystackSubaccounts + '/' + encodeURIComponent(code), options),
        providerBankId(operation.bank_code, options)
    ]);
    const bankAccount = resolved.data?.data;
    const subaccount = fetched.data?.data;
    if (resolved.data?.status !== true || bankAccount?.account_number !== account.accountNumber ||
        typeof bankAccount?.account_name !== 'string' ||
        normalizeName(bankAccount.account_name) !== normalizeName(account.accountName) ||
        fetched.data?.status !== true || subaccount?.domain !== 'live' || subaccount?.active !== true ||
        subaccount?.currency !== 'NGN' || subaccount?.product !== 'collection' ||
        (!operation.adopt_existing && !reviewed && subaccount?.description !== 'PayVerify activation ' + operation.provider_correlation) ||
        subaccount.subaccount_code !== code || !Number.isSafeInteger(subaccount.id) || subaccount.id <= 0 ||
        (operation.provider_subaccount_id && String(subaccount.id) !== String(operation.provider_subaccount_id)) ||
        subaccount.account_number !== account.accountNumber || subaccount.bank !== bankId ||
        typeof subaccount.account_name !== 'string' ||
        normalizeName(subaccount.account_name) !== normalizeName(account.accountName) ||
        (!operation.adopt_existing && subaccount.percentage_charge !== 0) || typeof subaccount.settlement_bank !== 'string' ||
        !subaccount.settlement_bank.trim()) throw new Error('Provider verification incomplete.');
    return { code, id: subaccount.id as number, bankName: subaccount.settlement_bank as string };
}

async function commitLiveActivation(
    requestId: string, actorId: number, operation: LiveOperation,
    confirmed: Awaited<ReturnType<typeof verifyLiveSubaccount>>
) {
    const replacements = { requestId, actorId, userId: operation.authorized_by, mode: 'live',
        ...eligibility, ...confirmed, correlation: operation.provider_correlation,
        reviewedCode: operation.reviewed_subaccount_code };
    await sequelize.transaction(async transaction => {
        await assertActivationEnvironment('live', transaction);
        const locked = await sequelize.query<{ merchant_id: number; status: string; reviewed_by: number }>(
            `SELECT m.id AS merchant_id, m.status, r.reviewed_by
             FROM public.settlement_activation_operations o
             JOIN public.settlement_account_change_requests r ON r.id = o.request_id AND r.merchant_id = o.merchant_id
             JOIN public.merchants m ON m.id = r.merchant_id
             JOIN public.users u ON u.id = m."userId"
             JOIN public.users reviewer ON reviewer.id = r.reviewed_by
             WHERE o.request_id = :requestId AND o.gateway_mode = 'live' AND r.gateway_mode = 'live'
               AND o.status IN ('DISPATCHED','RECONCILIATION_REQUIRED','PROVIDER_CONFIRMED')
               AND r.status IN ('ACTIVATION_PENDING','RECONCILIATION_REQUIRED')
               AND r.reviewed_subaccount_code IS NOT DISTINCT FROM :reviewedCode
               AND o.provider_correlation = :correlation AND o.authorized_by = :userId AND r.requested_by = :userId
               AND (o.provider_subaccount_code IS NULL OR o.provider_subaccount_code = :code)
               AND (o.provider_subaccount_id IS NULL OR o.provider_subaccount_id = :id)
               AND m."userId" = :userId AND u.role = 'merchant' AND u.email_verified_at IS NOT NULL
               AND reviewer.role = 'admin' AND r.reviewed_by <> :userId AND r.reviewed_at IS NOT NULL
               AND (:actorId = :userId OR EXISTS (
                   SELECT 1 FROM public.users actor WHERE actor.id = :actorId AND actor.role = 'admin'
               ))
               AND NULLIF(TRIM(m.representative_name), '') IS NOT NULL AND NULLIF(TRIM(m.phone), '') IS NOT NULL
               AND ${merchantState}
               AND m.paystack_subaccount_code IS NOT DISTINCT FROM o.prior_subaccount_code
               AND m.paystack_subaccount_id IS NOT DISTINCT FROM o.prior_subaccount_id
               AND EXISTS (SELECT 1 FROM public.merchant_eligibility_attestations e
                   WHERE e.merchant_id = m.id AND e.user_id = :userId AND e.policy_version = :policyVersion
                     AND e.minimum_age = :minimumAge AND e.age_confirmed AND e.authorized_representative_confirmed)
             FOR UPDATE OF o,r,m,u`, { transaction, replacements, type: QueryTypes.SELECT });
        const merchant = locked[0];
        if (!merchant) throw new Error('Settlement state changed before commit.');
        await assertCurrentLegalAcknowledgments(operation.authorized_by, transaction, 'live');
        const values = { ...replacements, merchantId: merchant.merchant_id, reviewerId: merchant.reviewed_by };
        if (operation.adopt_existing) {
            await sequelize.query(
                `UPDATE public.merchants SET status = 'approved', "updatedAt" = now() WHERE id = :merchantId`,
                { transaction, replacements: values });
        } else {
            await sequelize.query(
                `UPDATE public.merchants SET paystack_subaccount_code = :code, paystack_subaccount_id = :id,
                   bank_name = :bankName, account_number = NULL, status = 'approved', "updatedAt" = now()
                 WHERE id = :merchantId`, { transaction, replacements: values });
        }
        await sequelize.query(
            `UPDATE public.settlement_activation_operations SET status = 'COMMITTED',
               provider_subaccount_code = :code, provider_subaccount_id = :id, updated_at = now()
             WHERE request_id = :requestId`, { transaction, replacements: values });
        await sequelize.query(
            `UPDATE public.settlement_account_change_requests SET status = 'ACTIVATED', updated_at = now()
             WHERE id = :requestId`, { transaction, replacements: values });
        if (merchant.status === 'pending') {
            await sequelize.query(
                `INSERT INTO public.merchant_approval_events (merchant_id, admin_user_id, decision, reason)
                 VALUES (:merchantId, :reviewerId, 'approved', 'Independently verified live settlement activation')`,
                { transaction, replacements: values });
        }
        await sequelize.query(
            `INSERT INTO public.settlement_account_audit_events (request_id, actor_user_id, event_type)
             VALUES (:requestId, :actorId, 'LIVE_ACTIVATION_COMMITTED')`, { transaction, replacements: values });
        await sequelize.query(
            `INSERT INTO public.settlement_notification_outbox (request_id, recipient_type, event_type)
             SELECT :requestId,'merchant','ACTIVATED'
             WHERE NOT EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a WHERE a.request_id=:requestId)`, { transaction, replacements: values });
    });
}

async function flagLiveReconciliation(requestId: string, actorId: number) {
    await sequelize.transaction(async transaction => {
        const replacements = { requestId, actorId };
        const changed = await sequelize.query(
            `UPDATE public.settlement_activation_operations SET status = 'RECONCILIATION_REQUIRED'
             WHERE request_id = :requestId AND gateway_mode = 'live' AND status = 'DISPATCHED'
             RETURNING request_id`, { transaction, replacements, type: QueryTypes.SELECT });
        if (!changed.length) return;
        await sequelize.query(
            `UPDATE public.settlement_account_change_requests SET status = 'RECONCILIATION_REQUIRED', updated_at = now()
             WHERE id = :requestId AND gateway_mode = 'live' AND status = 'ACTIVATION_PENDING'`,
            { transaction, replacements });
        await sequelize.query(
            `INSERT INTO public.settlement_account_audit_events (request_id, actor_user_id, event_type)
             VALUES (:requestId, :actorId, 'LIVE_RECONCILIATION_REQUIRED')`, { transaction, replacements });
        await sequelize.query(
            `INSERT INTO public.settlement_notification_outbox (request_id, recipient_type, event_type)
             SELECT :requestId, notice.recipient_type, 'ACTIVATION_FAILED'
             FROM (VALUES ('merchant'),('admin')) notice(recipient_type)
             WHERE notice.recipient_type='admin'
                OR NOT EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a WHERE a.request_id=:requestId)`,
            { transaction, replacements });
    });
}

async function getLiveOperation(requestId: string) {
    const [operation] = await sequelize.query<LiveOperation>(liveOperationQuery,
        { replacements: { requestId }, type: QueryTypes.SELECT });
    if (!operation?.provider_correlation) throw new Error('Live activation operation unavailable.');
    return operation;
}

export async function activateSettlementLive(requestId: string, userId: number, password: string) {
    const options = liveOptions();
    const authorized = await reserveActivation(requestId, userId, password, 'live', process.env.PAYSTACK_SECRET_KEY!);
    await markActivationDispatched(requestId, userId, 'live');
    try {
        if (authorized.adoptExisting || authorized.reviewedSubaccount) {
            const operation = await getLiveOperation(requestId);
            const code = await findLiveSubaccount(operation);
            const verified = await verifyLiveSubaccount(operation, requestId, code);
            await commitLiveActivation(requestId, userId, operation, verified);
            return;
        }
        const response = await axios.post(paystackSubaccounts, {
            business_name: authorized.businessName, bank_code: authorized.bankCode,
            account_number: authorized.accountNumber, percentage_charge: 0,
            description: 'PayVerify activation ' + authorized.correlation
        }, options);
        const subaccount = response.data?.data;
        if (response.data?.status !== true || subaccount?.domain !== 'live' ||
            !validCode(subaccount?.subaccount_code) || !Number.isSafeInteger(subaccount.id) || subaccount.id <= 0) {
            throw new Error('Provider creation uncertain.');
        }
        const recorded = await sequelize.query(
            `UPDATE public.settlement_activation_operations
             SET provider_subaccount_code = :code, provider_subaccount_id = :id
             WHERE request_id = :requestId AND gateway_mode = 'live' AND status = 'DISPATCHED'
             RETURNING request_id`, { type: QueryTypes.SELECT,
                replacements: { requestId, code: subaccount.subaccount_code, id: subaccount.id } });
        if (!recorded.length) throw new Error('Provider reference could not be recorded.');
        const operation = await getLiveOperation(requestId);
        const confirmed = await verifyLiveSubaccount(operation, requestId, subaccount.subaccount_code);
        await commitLiveActivation(requestId, userId, operation, confirmed);
    } catch {
        await flagLiveReconciliation(requestId, userId);
        throw new Error('Live activation requires reconciliation.');
    }
}

export async function reconcileLiveActivation(requestId: string, adminId: number, suggestedCode?: string) {
    liveOptions();
    const admin = await User.findByPk(adminId);
    if (admin?.role !== 'admin') throw new Error('Administrator required.');
    const operation = await getLiveOperation(requestId);
    if (operation.status === 'COMMITTED') return;
    if (operation.status === 'DISPATCHED') {
        if (Date.now() - operation.updated_at.getTime() < 300000) throw new Error('Dispatch is still in progress.');
        await flagLiveReconciliation(requestId, adminId);
    } else if (!['RECONCILIATION_REQUIRED', 'PROVIDER_CONFIRMED'].includes(operation.status)) {
        throw new Error('Operation cannot be reconciled.');
    }
    if (suggestedCode !== undefined && !validCode(suggestedCode)) throw new Error('Invalid provider reference.');
    const code = await findLiveSubaccount(operation, suggestedCode);
    const confirmed = await verifyLiveSubaccount(operation, requestId, code);
    await commitLiveActivation(requestId, adminId, operation, confirmed);
}

export async function cancelLiveReservation(requestId: string, adminId: number) {
    await sequelize.transaction(async transaction => {
        await assertActivationEnvironment('live', transaction);
        const admin = await User.findByPk(adminId, { transaction });
        if (admin?.role !== 'admin') throw new Error('Administrator required.');
        const replacements = { requestId, adminId };
        const operation = await sequelize.query(
            `UPDATE public.settlement_activation_operations
             SET status = 'FAILED_NO_CREATION', updated_at = now(),
                 provider_subaccount_code = NULL, provider_subaccount_id = NULL
             WHERE request_id = :requestId AND gateway_mode = 'live' AND status = 'RESERVED'
               AND updated_at < now() - interval '5 minutes'
             RETURNING request_id`, { transaction, replacements, type: QueryTypes.SELECT });
        if (operation.length !== 1) throw new Error('Reservation is not safe to cancel.');
        const request = await sequelize.query(
            `UPDATE public.settlement_account_change_requests SET status = 'CANCELLED', updated_at = now()
             WHERE id = :requestId AND gateway_mode = 'live' AND status = 'ACTIVATION_PENDING'
             RETURNING id`, { transaction, replacements, type: QueryTypes.SELECT });
        if (request.length !== 1) throw new Error('Request state changed.');
        await sequelize.query(
            `INSERT INTO public.settlement_account_audit_events (request_id, actor_user_id, event_type)
             VALUES (:requestId, :adminId, 'LIVE_RESERVATION_CANCELLED')`, { transaction, replacements });
    });
}
