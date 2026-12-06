const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash, randomUUID } = require('node:crypto');

process.env.NODE_ENV = 'test';
process.env.DOTENV_CONFIG_PATH = join(__dirname, '.isolated-test-no-env');
process.env.PAYSTACK_SECRET_KEY = '';
process.env.RESEND_API_KEY = '';
process.env.SENDGRID_API_KEY = '';
delete process.env.DATABASE_URL;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_NAME = 'pv_unified_local_v2';
process.env.DB_PORT = '1';
require('ts-node').register({ transpileOnly: true });

const { PGlite } = require(process.env.PAYVERIFY_PGLITE_MODULE || '@electric-sql/pglite');
const axios = require('axios');
const { injectReplacements } = require('sequelize/lib/utils/sql');
const { sequelize } = require('../src/config/db');
const { User } = require('../src/models/User');
const { DocumentEncryptionService } = require('../src/services/DocumentEncryptionService');
const { submitMerchantApplication, getMerchantApplication, reviewLinkedApplication } = require('../src/services/MerchantApplicationService');
const { reconcileLegacyMerchant } = require('../src/services/LegacyMerchantReconciliationService');
const { getSettlementAccountLastFour } = require('../src/services/SettlementAccountDisplayService');
const {
    activateSettlementLive, reconcileLiveActivation, cancelLiveReservation
} = require('../src/services/SettlementActivationService');
const { CommissionAdminService } = require('../src/services/CommissionAdminService');
const { MerchantCommissionAdminService } = require('../src/services/MerchantCommissionAdminService');
const { CommissionPolicyService } = require('../src/services/CommissionPolicyService');
const { LOCAL_TEST_AGREEMENT_BANNER, assertCurrentLegalAcknowledgments } = require('../src/services/LegalAcknowledgmentService');
const { runLegalPublication } = require('./publish-legal-local');
const onboardingRouter = require('../src/routes/meRoutes').default;
const {
    processSettlementNotifications, reconcileSettlementNotifications
} = require('../src/services/SettlementNotificationWorker');

const db = new PGlite();
const migration = name => readFileSync(join(__dirname, 'migrations', name), 'utf8');

async function bootstrap() {
    await db.exec(`
        CREATE TABLE users (id integer PRIMARY KEY, role text NOT NULL, email text, email_verified_at timestamptz);
        CREATE TABLE merchants (
            id integer PRIMARY KEY, "userId" integer REFERENCES users, name text NOT NULL, status text NOT NULL,
            representative_name text, phone text, paystack_subaccount_code text UNIQUE, paystack_subaccount_id bigint UNIQUE,
            bank_name text, account_number text, cac_number text, "updatedAt" timestamptz, paystack_fee_bearer text DEFAULT 'subaccount'
        );
        CREATE TABLE merchant_eligibility_attestations (
            merchant_id integer, user_id integer, policy_version text, minimum_age integer,
            age_confirmed boolean, authorized_representative_confirmed boolean,
            UNIQUE (merchant_id, user_id, policy_version)
        );
        CREATE TABLE merchant_approval_events (id bigserial PRIMARY KEY, merchant_id integer, admin_user_id integer,
            decision text, reason text, created_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE legal_documents (
            id bigserial PRIMARY KEY, document_type text, version text, content_hash text, status text,
            effective_at timestamptz, created_at timestamptz DEFAULT now(), UNIQUE(document_type, version)
        );
        CREATE TABLE user_legal_acknowledgments (
            user_id integer, legal_document_id bigint, acknowledgment_type text, acknowledged_at timestamptz DEFAULT now(),
            UNIQUE (user_id, legal_document_id, acknowledgment_type)
        );
        CREATE TABLE payment_intents (id uuid PRIMARY KEY);
        CREATE TABLE purchase_orders (id serial PRIMARY KEY, merchant_id integer);
        CREATE TABLE transactions (id serial PRIMARY KEY);
        INSERT INTO users VALUES (1,'merchant','merchant@example.test',now()), (2,'admin',NULL,now()),
            (3,'merchant','other@example.test',now()),(4,'merchant','candidate@example.test',now()),
            (5,'merchant','linked@example.test',now()),(6,'merchant','fresh@example.test',now());
        INSERT INTO merchants (id,"userId",name,status,representative_name,phone,paystack_subaccount_code,paystack_subaccount_id)
        VALUES (1,1,'Fixture Merchant','approved','Representative','08012345678','ACCT_previous',401),
               (3,3,'Other Merchant','pending','Representative','08012345678',NULL,NULL),
               (4,4,'Candidate Merchant','pending','Representative','08012345678',NULL,NULL),
               (5,5,'Linked Merchant','pending','Representative','08012345678','ACCT_prelinked',5010),
               (6,6,'Fresh Pilot','pending','Representative','08012345678',NULL,NULL);
        INSERT INTO merchant_eligibility_attestations VALUES
            (1,1,'1.0',18,true,true),(3,3,'1.0',18,true,true),(4,4,'1.0',18,true,true),(6,6,'1.0',18,true,true);
    `);
    for (const file of [
        '20261202_00_settlement_prerequisites.sql', '20261202_live_settlement_activation.sql',
        '20261202_notification_reconciliation.sql', '20261203_adopt_existing_settlement.sql', '20261204_reviewed_subaccount_adoption.sql', '20261205_merchant_application_submission.sql', '20261206_application_review_inbox.sql', '20261207_merchant_lifecycle.sql',
        '20261129_legal_document_content.sql',
        '20261120_commission_policy.sql', '20261121_global_commission_rate.sql'
    ]) {
        await db.exec(migration(file));
    }
}

function useDatabase(context) {
    context.mock.method(sequelize, 'transaction', async (options, callback) =>
        db.transaction(tx => Object.assign(tx, { LOCK: { UPDATE: 'UPDATE' } }) && (callback || options)(tx)));
    context.mock.method(sequelize, 'query', async (sql, options = {}) => {
        if (sql.startsWith('SELECT current_database() AS db,')) {
            return [{ db: 'pv_unified_local_v2', host: '127.0.0.1' }];
        }
        const executor = options.transaction || db;
        let statement = options.replacements
            ? injectReplacements(sql, sequelize.dialect, options.replacements) : sql;
        // Supply the verified loopback identity for the in-memory PostgreSQL engine.
        if (options.replacements?.permitLocal) {
            statement = statement.replace("current_database() = 'pv_unified_local_v2'", 'true')
                .replace("COALESCE(host(inet_server_addr()) = '127.0.0.1', false)", 'true');
        }
        const bind = Array.isArray(options.bind) ? options.bind : [];
        const result = await executor.query(statement, bind);
        for (const row of result.rows) {
            for (const [column, value] of Object.entries(row)) {
                if (value instanceof Uint8Array && !Buffer.isBuffer(value)) row[column] = Buffer.from(value);
            }
        }
        return options.type === 'SELECT' ? result.rows : [result.rows, result];
    });
    context.mock.method(User, 'findByPk', async (id, options = {}) => {
        const { rows } = await (options.transaction || db).query('SELECT role FROM users WHERE id=$1', [id]);
        return rows[0] && { ...rows[0], comparePassword: async candidate => candidate === 'fixture-password' };
    });
}

async function seedRequest(merchantId, mode = 'live') {
    const requestId = randomUUID();
    const account = { accountNumber: '0000000010', accountName: 'FIXTURE ACCOUNT',
        bankCode: '058', ownership: 'business' };
    const service = new DocumentEncryptionService('live-v1', Buffer.alloc(32, 11).toString('base64'));
    const encrypted = service.encrypt(Buffer.from(JSON.stringify(account)),
        JSON.stringify(['account', String(merchantId), requestId]));
    await db.query(`INSERT INTO settlement_account_change_requests
        (id, merchant_id, requested_by, bank_code, account_last_four, encrypted_account, account_iv, account_auth_tag,
         key_version, ownership_type, status, reviewed_by, reviewed_at, gateway_mode)
        VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,'APPROVED',2,now(),$10)`,
        [requestId, merchantId, account.bankCode, account.accountNumber.slice(-4), encrypted.ciphertext,
            encrypted.iv, encrypted.authTag, encrypted.keyVersion, account.ownership, mode]);
    return { requestId, account };
}

test.before(bootstrap);
test.after(() => db.close());

test('an existing linked merchant records eligibility explicitly and sees it on a fresh read', async context => {
    useDatabase(context);
    const endpoint = method => onboardingRouter.stack.find(layer =>
        layer.route?.path === '/me/onboarding/eligibility' && layer.route.methods[method]
    ).route.stack.at(-1).handle;
    const send = async (method, role, body) => {
        const res = {
            code: 200, setHeader() {},
            status(code) { this.code = code; return this; },
            sendStatus(code) { return this.status(code); },
            json(data) { this.data = data; return this; }
        };
        await endpoint(method)({ user: { id: 5, role }, body }, res);
        return res;
    };
    const valid = { eligibilityVersion: '1.0', ageEligibilityConfirmed: true, authorizedRepresentativeConfirmed: true };
    assert.equal((await send('get', 'merchant')).data.complete, false);
    assert.equal((await send('post', 'admin', valid)).code, 403);
    assert.equal((await send('post', 'merchant', { ...valid, ageEligibilityConfirmed: false })).code, 400);
    await db.exec('UPDATE users SET email_verified_at=NULL WHERE id=5');
    assert.equal((await send('post', 'merchant', valid)).code, 409);
    await db.exec('UPDATE users SET email_verified_at=now() WHERE id=5');
    assert.equal((await send('post', 'merchant', valid)).data.complete, true);
    assert.equal((await send('post', 'merchant', valid)).data.complete, true);
    assert.equal((await send('get', 'merchant')).data.complete, true);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM merchant_eligibility_attestations WHERE merchant_id=5')).rows[0].n, 1);
});

test('verifies legal publication approval, reviewed hashes, and immutability in an isolated database', async context => {
    useDatabase(context);
    const dir = mkdtempSync(join(tmpdir(), 'payverify-legal-fixture-'));
    const [terms, privacy] = ['terms.txt', 'privacy.txt'].map(name => join(dir, name));
    writeFileSync(terms, 'Synthetic terms for the isolated test.');
    writeFileSync(privacy, 'Synthetic privacy policy for the isolated test.');
    const docs = ['1.0', terms, privacy];
    process.env.NODE_ENV = 'development';
    delete process.env.PAYVERIFY_APPROVED_LEGAL_PUBLICATION;
    try {
        const drafted = await runLegalPublication(['draft', ...docs]);
        assert.equal(drafted[0].sha256, createHash('sha256').update(LOCAL_TEST_AGREEMENT_BANNER + '\n\n').update(readFileSync(terms)).digest('hex'));
        await assert.rejects(runLegalPublication(['publish', ...docs]), /Explicit approval/);
        process.env.PAYVERIFY_APPROVED_LEGAL_PUBLICATION = 'true';
        await assert.rejects(runLegalPublication(['publish', ...docs, 'wrong', 'wrong']), /matching reviewed hashes/);
        await runLegalPublication(['publish', ...docs, ...drafted.map(document => document.sha256)]);
        await assert.rejects(db.query("UPDATE legal_documents SET content='modified' WHERE status='published'"), /immutable/);
        const handler = (path, method) => onboardingRouter.stack.find(layer =>
            layer.route?.path === path && layer.route.methods[method]).route.stack.at(-1).handle;
        const call = async (route, body) => {
            const res = { code: 200, setHeader() {},
                status(code) { this.code = code; return this; },
                json(data) { this.data = data; return this; } };
            await route({ user: { id: 1, role: 'merchant' }, body }, res);
            return res;
        };
        const view = handler('/me/onboarding/legal', 'get');
        const acknowledge = handler('/me/onboarding/legal/acknowledge', 'post');
        const first = await call(view);
        assert.equal(first.data.documents.length, 2);
        assert.ok(first.data.documents.every(d => !d.acknowledged && d.content.startsWith('LOCAL TEST')));
        const draft = first.data.documents.map(d => ({ documentId: d.id, contentHash: d.content_hash, accepted: true }));
        assert.equal((await call(acknowledge, { acknowledgments: [draft[0], { ...draft[1], accepted: false }] })).code, 400);
        assert.equal((await call(acknowledge, { acknowledgments: [draft[0], { ...draft[1], contentHash: '0'.repeat(64) }] })).code, 409);
        assert.equal((await call(acknowledge, { acknowledgments: draft })).data.complete, true);
        assert.equal((await call(view)).data.complete, true);
        await assert.doesNotReject(assertCurrentLegalAcknowledgments(1));
        await assert.rejects(assertCurrentLegalAcknowledgments(1, undefined, 'live'), { code: 'LEGAL_DOCUMENTS_UNAVAILABLE' });
        process.env.NODE_ENV = 'production';
        assert.equal((await call(view)).data.available, false);

        // Seed a separate pair of synthetic production-scope fixtures for subsequent activation tests.
        for (const type of ['terms_of_service', 'privacy_policy']) {
            const content = 'Synthetic production-scope fixture for ' + type;
            await db.query(`INSERT INTO legal_documents (document_type,version,content,content_hash,status,effective_at)
                VALUES ($1,'2.0',$2,$3,'published',now())`,
                [type, content, createHash('sha256').update(content).digest('hex')]);
        }
        await assert.rejects(assertCurrentLegalAcknowledgments(1, undefined, 'live'), { code: 'LEGAL_ACKNOWLEDGMENT_REQUIRED' });
        await db.exec(`
            INSERT INTO user_legal_acknowledgments
            SELECT u.id,d.id, CASE WHEN d.document_type='terms_of_service' THEN 'terms_acceptance'
                ELSE 'privacy_acknowledgment' END
            FROM users u CROSS JOIN legal_documents d WHERE u.id IN (1,4,5,6) AND d.version='2.0';
        `);
    } finally {
        process.env.NODE_ENV = 'test';
        delete process.env.PAYVERIFY_APPROVED_LEGAL_PUBLICATION;
        unlinkSync(terms);
        unlinkSync(privacy);
        rmdirSync(dir);
    }
});

test('live activation keeps the old account through timeout and reconciles without a second creation', async context => {
    useDatabase(context);
    const { requestId, account } = await seedRequest(1);
    const candidate = await seedRequest(4);
    const linked = await seedRequest(5);
    const fresh = await seedRequest(6);
    await db.query("UPDATE settlement_account_change_requests SET reviewed_subaccount_code='ACCT_freshExisting' WHERE id=$1", [fresh.requestId]);
    const legacy = await seedRequest(3, 'test');
    let created = 0;
    const providerAccounts = [{
        domain: 'live', active: true, currency: 'NGN', product: 'collection',
        account_number: account.accountNumber, account_name: account.accountName, bank: 9,
        settlement_bank: 'Existing Fixture Bank', percentage_charge: 1, description: null,
        subaccount_code: 'ACCT_prelinked', id: 5010
    }];
    providerAccounts.push({ ...providerAccounts[0], percentage_charge: 0, subaccount_code: 'ACCT_freshExisting', id: 5011 });
    let wrongDomain = true;
    context.mock.method(axios, 'post', async (url, payload) => {
        assert.equal(url, 'https://api.paystack.co/subaccount');
        assert.equal(payload.percentage_charge, 0);
        assert.equal(payload.bank_code, account.bankCode);
        created++;
        const item = {
            domain: 'live', active: true, currency: 'NGN', product: 'collection',
            account_number: account.accountNumber, account_name: account.accountName, bank: 9,
            settlement_bank: 'Fixture Bank', percentage_charge: 0, description: payload.description,
            subaccount_code: 'ACCT_fixture' + created, id: 500 + created
        };
        providerAccounts.push(item);
        if (created === 1) throw new Error('Mock provider processed request before timeout');
        return { data: { status: true, data: item } };
    });
    context.mock.method(axios, 'get', async (url, options) => {
        assert.equal(options.maxRedirects, 0);
        if (url.endsWith('/bank/resolve')) return { data: { status: true,
            data: { account_number: account.accountNumber, account_name: account.accountName } } };
        if (url.endsWith('/bank')) return { data: { status: true,
            data: [{ code: account.bankCode, active: true, currency: 'NGN', id: 9 }] } };
        if (url.endsWith('/subaccount')) return { data: { status: true, data: providerAccounts, meta: { pageCount: 1 } } };
        const item = providerAccounts.find(record => url.endsWith('/' + record.subaccount_code));
        assert.ok(item);
        return { data: { status: true, data: { ...item, domain: wrongDomain ? 'test' : 'live' } } };
    });

    Object.assign(process.env, { NODE_ENV: 'production', PAYSTACK_SECRET_KEY: 'sk_live_mockOnly',
        OWNERSHIP_LIVE_KEY: Buffer.alloc(32, 11).toString('base64'), SETTLEMENT_OWNERSHIP_LIVE_ENABLED: 'true' });
    delete process.env.SETTLEMENT_ACTIVATION_LIVE_ENABLED;
    try {
        await assert.rejects(activateSettlementLive(requestId, 1, 'fixture-password'), /disabled/);
        process.env.SETTLEMENT_ACTIVATION_LIVE_ENABLED = 'true';
        await assert.rejects(activateSettlementLive(requestId, 3, 'fixture-password'), /eligible/);
        await assert.rejects(activateSettlementLive(requestId, 1, 'wrong-password'), /Authentication/);
        await assert.rejects(activateSettlementLive(legacy.requestId, 3, 'fixture-password'), /eligible/);
        await assert.rejects(activateSettlementLive(requestId, 1, 'fixture-password'), /reconciliation/);
        assert.equal(created, 1);
        const link = async id => (await db.query('SELECT status,paystack_subaccount_code FROM merchants WHERE id=$1', [id])).rows[0];
        assert.equal((await link(1)).paystack_subaccount_code, 'ACCT_previous');
        await assert.rejects(activateSettlementLive(requestId, 1, 'fixture-password'), /eligible/);
        await assert.rejects(cancelLiveReservation(requestId, 2), /safe to cancel/);
        await assert.rejects(reconcileLiveActivation(requestId, 3), /Administrator required/);
        await assert.rejects(reconcileLiveActivation(requestId, 2), /verification incomplete/);
        assert.equal((await link(1)).paystack_subaccount_code, 'ACCT_previous');
        wrongDomain = false;
        await reconcileLiveActivation(requestId, 2);
        await reconcileLiveActivation(requestId, 2);
        assert.equal(created, 1);
        assert.equal((await link(1)).paystack_subaccount_code, 'ACCT_fixture1');
        const duplicate = await Promise.allSettled([
            activateSettlementLive(candidate.requestId, 4, 'fixture-password'),
            activateSettlementLive(candidate.requestId, 4, 'fixture-password')
        ]);
        assert.equal(duplicate.filter(result => result.status === 'fulfilled').length, 1);
        assert.deepEqual(await link(4), { status: 'approved', paystack_subaccount_code: 'ACCT_fixture2' });
        const [activated] = (await db.query('SELECT id, account_number, paystack_subaccount_code FROM merchants WHERE id=4')).rows;
        assert.equal(activated.account_number, null);
        assert.equal(await getSettlementAccountLastFour(activated), account.accountNumber.slice(-4));
        assert.equal(await getSettlementAccountLastFour({ ...activated, paystack_subaccount_code: 'ACCT_unrelated' }), null);
        await activateSettlementLive(linked.requestId, 5, 'fixture-password');
        assert.equal(created, 2);
        assert.deepEqual(await link(5), { status: 'approved', paystack_subaccount_code: 'ACCT_prelinked' });
        wrongDomain = true;
        await assert.rejects(activateSettlementLive(fresh.requestId, 6, 'fixture-password'), /reconciliation/);
        assert.equal((await link(6)).paystack_subaccount_code, null);
        wrongDomain = false;
        await assert.rejects(reconcileLiveActivation(fresh.requestId, 2, 'ACCT_prelinked'), /differs/);
        await reconcileLiveActivation(fresh.requestId, 2);
        assert.equal(created, 2);
        assert.deepEqual(await link(6), { status: 'approved', paystack_subaccount_code: 'ACCT_freshExisting' });
        assert.deepEqual((await db.query('SELECT merchant_id FROM merchant_approval_events ORDER BY merchant_id')).rows,
            [{ merchant_id: 4 }, { merchant_id: 5 }, { merchant_id: 6 }]);
        assert.equal((await db.query("SELECT count(*)::int AS n FROM settlement_notification_outbox WHERE event_type='ACTIVATED'")).rows[0].n, 4);
    } finally {
        process.env.NODE_ENV = 'test';
        for (const name of ['PAYSTACK_SECRET_KEY','OWNERSHIP_LIVE_KEY','SETTLEMENT_OWNERSHIP_LIVE_ENABLED','SETTLEMENT_ACTIVATION_LIVE_ENABLED']) {
            delete process.env[name];
        }
    }
});

test('legacy reconciliation uses independent evidence and preserves the saved settlement and fee configuration', async context => {
    useDatabase(context);
    await db.exec(`
        INSERT INTO users VALUES (7,'merchant','legacy@example.test',now());
        INSERT INTO merchants (id,"userId",name,status,representative_name,phone,paystack_subaccount_code,
            paystack_subaccount_id,bank_name,account_number,paystack_fee_bearer)
        VALUES (7,7,'Legacy Fixture','pending','Representative','+2348012345678','ACCT_legacy',710,
            'Fixture Bank','0000000010','account');
        UPDATE merchants SET status='pending',phone='+2348012345678' WHERE id=4;
        INSERT INTO merchant_onboarding_applications (merchant_id,user_id,gateway_mode)
        VALUES (4,4,'live'), (7,7,'live');
    `);
    let providerReads = 0;
    let providerDomain = 'test';
    context.mock.method(axios, 'post', async () => assert.fail('Legacy reconciliation must never create a subaccount'));
    context.mock.method(axios, 'get', async (url, options) => {
        providerReads++;
        assert.equal(url,'https://api.paystack.co/subaccount/ACCT_legacy');
        assert.equal(options.maxRedirects,0);
        return { data: { status:true, data: { domain:providerDomain, active:true, currency:'NGN',
            product:'collection', id:710, subaccount_code:'ACCT_legacy', account_number:'0000000010',
            settlement_bank:'Fixture Bank', account_name:'Legacy Fixture' } } };
    });

    Object.assign(process.env, { NODE_ENV:'production', PAYSTACK_SECRET_KEY:'sk_live_mockOnly',
        SETTLEMENT_OWNERSHIP_LIVE_ENABLED:'true', SETTLEMENT_ACTIVATION_LIVE_ENABLED:'true' });
    delete process.env.SETTLEMENT_LEGACY_RECONCILIATION_ENABLED;
    const reason = 'Confirmed independent authority in isolated fixture';
    try {
        await assert.rejects(reconcileLegacyMerchant(7,2,reason), /disabled/);
        process.env.SETTLEMENT_LEGACY_RECONCILIATION_ENABLED='true';
        await assert.rejects(reconcileLegacyMerchant(7,2,reason), /ineligible/);
        await db.exec("INSERT INTO merchant_eligibility_attestations VALUES (7,7,'1.0',18,true,true)");
        await assert.rejects(reconcileLegacyMerchant(7,1,reason), /ineligible/);
        await assert.rejects(reconcileLegacyMerchant(7,2,reason), { code:'LEGAL_ACKNOWLEDGMENT_REQUIRED' });
        assert.equal(providerReads,0);
        await db.exec(`INSERT INTO user_legal_acknowledgments
            SELECT 7,id, CASE WHEN document_type='terms_of_service' THEN 'terms_acceptance'
              ELSE 'privacy_acknowledgment' END FROM legal_documents WHERE status='published'`);
        await assert.rejects(reconcileLegacyMerchant(7,2,reason), /did not match/);
        assert.equal(providerReads,1);
        providerDomain='live';
        await reconcileLegacyMerchant(7,2,reason);
        assert.equal(providerReads,2);
        assert.deepEqual((await db.query(`SELECT status,paystack_subaccount_code,paystack_fee_bearer
            FROM merchants WHERE id=7`)).rows[0], { status:'approved',paystack_subaccount_code:'ACCT_legacy',paystack_fee_bearer:'account' });
        await reconcileLegacyMerchant(4,2,reason);
        assert.equal(providerReads,2);
        await assert.rejects(reconcileLegacyMerchant(4,2,reason), /ineligible/);
        assert.deepEqual((await db.query(`SELECT merchant_id FROM merchant_approval_events
            WHERE reason LIKE 'Legacy reconciliation%' ORDER BY merchant_id`)).rows, [{ merchant_id:4 },{ merchant_id:7 }]);
    } finally {
        process.env.NODE_ENV='test';
        for (const flag of ['PAYSTACK_SECRET_KEY','SETTLEMENT_OWNERSHIP_LIVE_ENABLED',
            'SETTLEMENT_ACTIVATION_LIVE_ENABLED','SETTLEMENT_LEGACY_RECONCILIATION_ENABLED']) delete process.env[flag];
    }
});

test('commission controls reserve the default, override and authorized zero fee and audit writes', async context => {
    useDatabase(context);
    const quote = () => sequelize.transaction(tx => CommissionPolicyService.quoteForReservation(1, 10000, tx));
    assert.equal((await quote()).commissionKobo, 0);
    await assert.rejects(CommissionAdminService.setGlobalEnabled(1, true, 175, 1, 'Fixture unauthorized change'), /FORBIDDEN/);
    const global = await CommissionAdminService.setGlobalEnabled(2, true, 175, 1, 'Fixture enable and default rate');
    assert.equal((await quote()).commissionKobo, 175);
    await assert.rejects(CommissionAdminService.setGlobalEnabled(2, false, 175, 1, 'Fixture stale update'), /VERSION_CONFLICT/);
    const override = await MerchantCommissionAdminService.setPolicy(2, 1, 'override', 275, 'Fixture approved override', null);
    assert.equal((await quote()).commissionKobo, 275);
    await MerchantCommissionAdminService.setPolicy(2, 1, 'pilot', null, 'Fixture approved zero-fee pilot', override.version);
    assert.equal((await quote()).commissionKobo, 0);
    await CommissionAdminService.setGlobalEnabled(2, false, 175, global.version, 'Fixture disable global fees');
    assert.equal((await quote()).commissionKobo, 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM commission_policy_audit_events')).rows[0].n, 4);
});

test('provider reconciliation confirms the two channels independently without resending', async context => {
    useDatabase(context);
    process.env.SETTLEMENT_ADMIN_EMAILS = 'admin@example.test';
    process.env.SETTLEMENT_ADMIN_PHONES = '08012345678';
    try {
        const send = { email: async (_recipient, _subject, _body, key) => ({ status: 'accepted', reference: 'email-' + key }),
            sms: async (_recipient, _subject, _body, key) => ({ status: 'accepted', reference: 'sms-' + key }) };
        assert.ok(await processSettlementNotifications(send) > 0);
        while (await processSettlementNotifications(send)) { /* drain bounded batches */ }
        assert.equal(await processSettlementNotifications(send), 0);
        await db.exec("UPDATE settlement_notification_deliveries SET updated_at=now()-interval '6 minutes'");
        const readers = { email: async () => 'delivered', sms: async () => undefined };
        assert.ok(await reconcileSettlementNotifications(readers) > 0);
        const states = async () => (await db.query('SELECT DISTINCT d.channel,d.status FROM settlement_notification_deliveries d JOIN settlement_notification_outbox o ON o.id=d.outbox_id WHERE o.request_id IS NOT NULL ORDER BY d.channel')).rows;
        assert.deepEqual(await states(), [{ channel: 'email', status: 'delivered' }, { channel: 'sms', status: 'accepted' }]);
        await db.exec("UPDATE settlement_notification_deliveries SET updated_at=now()-interval '6 minutes' WHERE channel='sms'");
        assert.ok(await reconcileSettlementNotifications({ sms: async () => 'delivery_failed' }) > 0);
        assert.deepEqual(await states(), [{ channel: 'email', status: 'delivered' }, { channel: 'sms', status: 'delivery_failed' }]);
        assert.equal(await processSettlementNotifications(send), 0);
    } finally {
        delete process.env.SETTLEMENT_ADMIN_EMAILS;
        delete process.env.SETTLEMENT_ADMIN_PHONES;
    }
});


test('final submission persists once, sends only mocked notifications and follows both review paths', async context => {
    useDatabase(context);
    await db.exec(`
        INSERT INTO users VALUES (8,'merchant','new@example.test',now()),(9,'merchant','existing@example.test',now());
        INSERT INTO merchants (id,"userId",name,status,representative_name,phone,paystack_subaccount_code,paystack_subaccount_id)
        VALUES (8,8,'Fixture New','pending','Representative','+2348012345678',NULL,NULL),
               (9,9,'Fixture Existing','pending','Representative','+2348012345679','ACCT_existing',990);
        INSERT INTO merchant_eligibility_attestations VALUES (8,8,'1.0',18,true,true),(9,9,'1.0',18,true,true);
    `);
    process.env.NODE_ENV = 'development';
    try {
        await assert.rejects(submitMerchantApplication(8), { code: 'LEGAL_ACKNOWLEDGMENT_REQUIRED' });
        await db.exec(`INSERT INTO user_legal_acknowledgments SELECT u.id,d.id,
            CASE WHEN d.document_type='terms_of_service' THEN 'terms_acceptance' ELSE 'privacy_acknowledgment' END
            FROM users u CROSS JOIN legal_documents d WHERE u.id IN(8,9) AND d.version='1.0'`);
        await assert.rejects(submitMerchantApplication(8), /Complete settlement account verification/);
        const { requestId } = await seedRequest(8, 'test');
        await db.query(`UPDATE settlement_account_change_requests SET status='PENDING_REVIEW' WHERE id=$1`, [requestId]);
        assert.equal((await getMerchantApplication(8)).settlement_ready, true);
        assert.equal((await getMerchantApplication(8)).application, null);
        assert.equal((await getMerchantApplication(9)).settlement_ready, true);
        const [first, second] = await Promise.all([submitMerchantApplication(8), submitMerchantApplication(8)]);
        const linked = await submitMerchantApplication(9);
        assert.equal(first.id, second.id);
        assert.deepEqual(await submitMerchantApplication(8), first);
        assert.ok(first.submitted_at);
        assert.equal(first.request_id, requestId);
        assert.equal(linked.request_id, null);
        assert.equal((await getMerchantApplication(9)).application.status, 'UNDER_REVIEW');
        assert.deepEqual((await db.query(`SELECT recipient_type,event_type,count(*)::int AS count
            FROM settlement_notification_outbox WHERE application_id IN ($1,$2)
            GROUP BY 1,2 ORDER BY 1`, [first.id, linked.id])).rows, [
                { recipient_type: 'admin', event_type: 'APPLICATION_REVIEW_REQUIRED', count: 2 },
                { recipient_type: 'merchant', event_type: 'APPLICATION_SUBMITTED', count: 2 }
            ]);

        process.env.NODE_ENV = 'test';
        process.env.SETTLEMENT_ADMIN_EMAILS = 'admin@example.test';
        const sent = [];
        const transport = channel => async (recipient, subject, body, key, html) => {
            sent.push({ channel, recipient, subject, body, html });
            return { status: 'accepted', reference: channel + '-' + key };
        };
        const transports = { email: transport('email'), sms: transport('sms') };
        assert.equal(await processSettlementNotifications(transports), 6);
        assert.equal(await processSettlementNotifications(transports), 0);
        assert.equal(sent.filter(x => x.recipient === 'admin@example.test' && x.channel === 'email').length, 2);
        assert.ok(sent.some(x => x.html?.includes('/admin/applications/' + first.id) && x.subject.includes('Fixture New')));
        assert.equal(sent.filter(x => x.channel === 'sms').length, 2);
        assert.equal(sent.filter(x => x.channel === 'email' && x.subject === 'PayVerify application received').length, 2);

        process.env.NODE_ENV = 'development';
        await assert.rejects(reviewLinkedApplication(linked.id, 8, 'REJECTED', 'Fixture unauthorized decision'), /not awaiting review/);
        await reviewLinkedApplication(linked.id, 2, 'ADDITIONAL_INFORMATION_REQUIRED', 'Confirm the representative details');
        assert.equal((await getMerchantApplication(9)).application.status, 'ADDITIONAL_INFORMATION_REQUIRED');
        const returned = await submitMerchantApplication(9, 'Fixture representative response');
        assert.equal(returned.id, linked.id);
        assert.equal(returned.status, 'UNDER_REVIEW');
        await reviewLinkedApplication(linked.id, 2, 'REJECTED', 'Fixture linked decision reason');
        assert.equal((await getMerchantApplication(9)).application.status, 'REJECTED');
        await db.query(`UPDATE settlement_account_change_requests SET status='APPROVED' WHERE id=$1`, [requestId]);
        assert.equal((await getMerchantApplication(8)).application.status, 'SETTLEMENT_APPROVED');
        await db.query(`UPDATE settlement_account_change_requests SET status='SIMULATED_ACTIVATED' WHERE id=$1`, [requestId]);
        assert.equal((await getMerchantApplication(8)).application.status, 'SIMULATED_ACTIVATED');
        assert.deepEqual((await db.query(`SELECT status,paystack_subaccount_code,paystack_subaccount_id
            FROM merchants WHERE id=9`)).rows[0], { status: 'pending', paystack_subaccount_code: 'ACCT_existing', paystack_subaccount_id: 990 });
        assert.equal((await db.query('SELECT status FROM merchants WHERE id=8')).rows[0].status, 'pending');
        const notices = (await db.query(`SELECT event_type FROM settlement_notification_outbox
            WHERE application_id IN ($1,$2) AND event_type NOT IN ('APPLICATION_SUBMITTED','APPLICATION_REVIEW_REQUIRED')
            ORDER BY id`, [first.id, linked.id])).rows.map(row => row.event_type);
        assert.deepEqual(notices, [
            'APPLICATION_ADDITIONAL_INFORMATION_REQUIRED', 'APPLICATION_UNDER_REVIEW',
            'APPLICATION_RETURNED_TO_REVIEW', 'APPLICATION_REJECTED',
            'APPLICATION_SETTLEMENT_APPROVED', 'APPLICATION_SIMULATED_ACTIVATED'
        ]);
    } finally {
        process.env.NODE_ENV = 'test';
        delete process.env.SETTLEMENT_ADMIN_EMAILS;
    }
});

test('admin application detail and durable notification read state are isolated per administrator', async context => {
    useDatabase(context);
    const router = require('../src/routes/settlementOwnershipRoutes').default;
    await db.exec("INSERT INTO users VALUES(10,'admin','second-admin@example.test',now())");
    const invoke = async (path, method, adminId, {query={},body={},params={}} = {}) => {
        const route=router.stack.find(entry=>entry.route?.path===path && entry.route.methods[method]);
        const response={code:200,status(code){this.code=code;return this;},sendStatus(code){this.code=code;return this;},
            json(data){this.data=data;return this;}};
        await route.route.stack.at(-1).handle({user:{id:adminId,role:'admin'},query,body,params},response);
        return response;
    };
    const list = async id => (await invoke('/admin/notifications','get',id)).data;
    const [notice] = (await list(2)).rows.filter(row=>row.event_type==='APPLICATION_REVIEW_REQUIRED');
    assert.ok(notice.application_id);
    const details = await invoke('/admin/application-directory/:id','get',2,{params:{id:notice.application_id}});
    assert.equal(details.code,200);
    assert.ok(details.data.application.submitted_snapshot);
    assert.ok(details.data.history.length);
    assert.ok(!('account_number' in details.data.application));
    assert.equal((await invoke('/admin/notifications/read','post',2,{body:{id:notice.id}})).code,204);
    assert.equal((await list(2)).rows.find(row=>row.id===notice.id).is_read,true);
    assert.equal((await list(10)).rows.find(row=>row.id===notice.id).is_read,false);
    await invoke('/admin/notifications/read','post',2,{body:{id:'all'}});
    assert.equal((await list(2)).unread,0);
    assert.ok((await list(10)).unread>0);
    const directory=await invoke('/admin/application-directory','get',2,{query:{q:notice.application_id}});
    assert.equal(directory.code,200);
    assert.equal(directory.data.rows[0].id,notice.application_id);
    assert.equal(typeof directory.data.rows[0].linked,'boolean');
    assert.ok(Number.isInteger(directory.data.openSettlementChanges));
    assert.ok(directory.data.counts.some(row=>row.status===directory.data.rows[0].status && row.count>=1));
});

test('merchant lifecycle authorizes, serializes, audits and queues synthetic suspension and reinstatement', async context => {
    useDatabase(context);
    const {merchantLifecycleDetails,updateMerchantLifecycle,suspensionForUser} = require('../src/services/MerchantLifecycleService');
    const routes = require('../src/routes/adminRoutes').default;
    const stack = routes.stack.find(item=>item.route?.path==='/merchants/:id/lifecycle' && item.route.methods.post).route.stack;
    const makeResponse = ()=>({code:200,status(code){this.code=code;return this;},sendStatus(code){this.code=code;},
        json(data){this.data=data;return this;}});
    const actor = {id:2,role:'admin'};
    const merchantId=71;
    await db.exec(`INSERT INTO users VALUES(71,'merchant','lifecycle@example.test',now());
        INSERT INTO merchants(id,"userId",name,status,representative_name,phone,paystack_subaccount_code,paystack_subaccount_id)
        VALUES (71,71,'Lifecycle fixture','approved','Fixture representative','+2348012345678','ACCT_LifecycleFixture',7001);
        INSERT INTO merchant_eligibility_attestations VALUES(71,71,'1.0',18,true,true);`);
    const request = await seedRequest(merchantId);
    await db.query("UPDATE settlement_account_change_requests SET status='ACTIVATED' WHERE id=$1",[request.requestId]);
    await db.query(`INSERT INTO settlement_activation_operations(request_id,merchant_id,authorized_by,gateway_mode,status,
        provider_correlation,provider_subaccount_code,provider_subaccount_id)
        VALUES($1,71,71,'live','COMMITTED',$2,'ACCT_LifecycleFixture',7001)`,[request.requestId,randomUUID()]);
    const input={id:merchantId,adminId:2,action:'suspend',merchantReason:'Verification is currently under review.',
        internalNote:'Confidential fixture observation',operationKey:randomUUID()};
    process.env.NODE_ENV='development';
    try {
        let nextCalled=false;
        const denied=makeResponse();
        stack[1].handle({user:{id:71,role:'merchant'}},denied,()=>{nextCalled=true;});
        assert.equal(denied.code,403);assert.equal(nextCalled,false);
        const invalid=makeResponse();
        await stack.at(-1).handle({user:actor,params:{id:'71'},body:{action:'suspend',reason:'short',confirm:true,operationKey:randomUUID()}},invalid);
        assert.equal(invalid.code,400);
        await assert.rejects(updateMerchantLifecycle({...input,adminId:71}),/Administrator access/);
        assert.equal((await merchantLifecycleDetails(merchantId)).operational_status,'ACTIVE');
        const duplicate=await Promise.all([updateMerchantLifecycle(input),updateMerchantLifecycle(input)]);
        assert.deepEqual(duplicate.map(value=>value.replayed).sort(),[false,true]);
        await assert.rejects(updateMerchantLifecycle({...input,operationKey:randomUUID()}),/Only active merchants/);
        assert.equal((await merchantLifecycleDetails(merchantId)).operational_status,'SUSPENDED');
        const suspension=await suspensionForUser(merchantId);
        assert.equal(suspension.reason,input.merchantReason);
        assert.ok(suspension.suspended_at);
        assert.ok(!JSON.stringify(suspension).includes(input.internalNote));
        await assert.rejects(db.query('INSERT INTO purchase_orders(merchant_id) VALUES(71)'),/MERCHANT_SUSPENDED/);
        const reinstatement={...input,action:'reinstate',operationKey:randomUUID(),merchantReason:'Eligibility and settlement verified.'};
        await assert.rejects(updateMerchantLifecycle(reinstatement),/legal agreements|acknowledge/);
        await db.exec(`INSERT INTO user_legal_acknowledgments(user_id,legal_document_id,acknowledgment_type)
            SELECT 71,id,CASE document_type WHEN 'terms_of_service' THEN 'terms_acceptance' ELSE 'privacy_acknowledgment' END
            FROM legal_documents WHERE content LIKE 'LOCAL TEST%' AND status='published' ON CONFLICT DO NOTHING`);
        assert.equal((await updateMerchantLifecycle(reinstatement)).status,'approved');
        assert.equal(await suspensionForUser(merchantId),null);
        const details=await merchantLifecycleDetails(merchantId);
        assert.equal(details.operational_status,'ACTIVE');assert.equal(details.history.length,2);
        assert.deepEqual(details.history.map(event=>event.previous_status),['suspended','approved']);
        assert.ok(details.history.every(event=>event.admin_user_id===2));
        const count=(await db.query(`SELECT count(*)::int AS count FROM settlement_notification_outbox o
            JOIN merchant_approval_events e ON e.id=o.merchant_event_id WHERE e.merchant_id=71`)).rows[0].count;
        assert.equal(count,4);
        assert.equal((await db.query('SELECT paystack_subaccount_code FROM merchants WHERE id=71')).rows[0].paystack_subaccount_code,'ACCT_LifecycleFixture');
        process.env.NODE_ENV='test';
        process.env.SETTLEMENT_ADMIN_EMAILS='administrator@example.test';
        const delivered=[];
        const transport=async(to,subject,body)=>{delivered.push({to,subject,body});return {status:'accepted',reference:randomUUID()};};
        for(let i=0;i<8;i++) await processSettlementNotifications({email:transport,sms:transport});
        assert.ok(delivered.some(entry=>entry.to==='lifecycle@example.test' && entry.body.includes(input.merchantReason)));
        assert.ok(delivered.some(entry=>entry.to==='2348012345678' && entry.body.includes(reinstatement.merchantReason)));
        assert.ok(delivered.some(entry=>entry.to==='administrator@example.test' && /suspended/i.test(entry.subject)));
        assert.ok(delivered.every(entry=>!entry.body.includes(input.internalNote)));
    } finally {process.env.NODE_ENV='test';delete process.env.SETTLEMENT_ADMIN_EMAILS;}
});

test('bank resolution distinguishes invalid accounts and temporary failure and never proves ownership', async context => {
    const { Merchant } = require('../src/models/Merchant');
    const route = require('../src/routes/settlementAccountRoutes').default.stack.find(x=>x.route?.path==='/resolve');
    context.mock.method(Merchant,'findAll',async()=>[{name:'Fixture merchant'}]);
    let outcome='valid';
    let calls=0;
    context.mock.method(axios, 'get', async (url, options) => {
        assert.equal(url, 'https://api.paystack.co/bank/resolve');
        assert.equal(options.maxRedirects, 0);
        assert.deepEqual(options.params, { account_number: '0000000010', bank_code: '058' });
        calls++;
        if (outcome === 'timeout') throw new Error('Fixture timeout');
        if (outcome === 'outage') throw { isAxiosError: true, response: { status: 503 } };
        if (outcome === 'invalid') throw { isAxiosError: true, response: { status: 422 } };
        return { data: { status: true, data: { account_number: '0000000010', account_name: 'Fixture merchant' } } };
    });
    process.env.PAYSTACK_SECRET_KEY='sk_test_mockOnly';
    try {
        const request = async (accountNumber, ownership='business') => {
            const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
            await route.route.stack.at(-1).handle({user:{id:8},body:{accountNumber,ownership,bankCode:'058'}},res);
            return res;
        };
        assert.equal((await request('123')).code,400);
        assert.equal(calls,0);
        outcome='invalid';
        assert.equal((await request('0000000010')).code,422);
        outcome='timeout';
        assert.equal((await request('0000000010')).code,502);
        outcome='outage';
        const outage = await request('0000000010');
        assert.equal(outage.code, 503);
        assert.equal(outage.body.code, 'BANK_RESOLUTION_TEMPORARILY_UNAVAILABLE');
        outcome='valid';
        assert.equal((await request('0000000010')).body.requiresOwnershipReview,false);
        const personal=await request('0000000010','personal');
        assert.equal(personal.body.requiresOwnershipReview,true);
        assert.equal(personal.body.activationAllowed,false);
    } finally { delete process.env.PAYSTACK_SECRET_KEY; }
});

test('bank directory loads sorted Paystack pages even before a merchant profile exists', async context => {
    const { Merchant } = require('../src/models/Merchant');
    const banks = require('../src/routes/settlementAccountRoutes').default.stack.find(x => x.route?.path === '/banks');
    const lookup = context.mock.method(Merchant, 'findAll', async () => []);
    const cursors = [];
    context.mock.method(axios, 'create', () => ({
        get: async (path, { params }) => {
            assert.equal(path, '/bank');
            assert.equal(params.country, 'nigeria');
            assert.equal(params.use_cursor, true);
            cursors.push(params.next);
            return { data: params.next
                ? { status: true, data: [{ name: 'Alpha Bank', code: '044' }, { name: 'Duplicate', code: '058' }] }
                : { status: true, data: [{ name: 'Zenith Fixture', code: '058' }, { name: 'Inactive', code: '011', active: false }], meta: { next: 'second-page' } } };
        }
    }));
    const list = async () => {
        const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
        await banks.route.stack.at(-1).handle({ user: { id: 8 } }, res);
        return res;
    };
    try {
        delete process.env.PAYSTACK_SECRET_KEY;
        assert.equal((await list()).code, 503);
        assert.deepEqual(cursors, []);
        process.env.PAYSTACK_SECRET_KEY = 'sk_test_mockOnly';
        const result = await list();
        assert.equal(result.code, 200);
        assert.deepEqual(result.body, [{ name: 'Alpha Bank', code: '044' }, { name: 'Zenith Fixture', code: '058' }]);
        assert.deepEqual((await list()).body, result.body);
        assert.deepEqual(cursors, [undefined, 'second-page']);
        assert.equal(lookup.mock.callCount(), 0);
    } finally { delete process.env.PAYSTACK_SECRET_KEY; }
});

test('manual settlement submission stores encrypted evidence and unlocks application review', async context => {
    useDatabase(context);
    const express = require('express');
    const request = require('supertest');
    const { Merchant } = require('../src/models/Merchant');
    const router = require('../src/routes/settlementOwnershipRoutes').default;
    const route = router.stack.find(entry => entry.route?.path === '/merchant/requests' && entry.route.methods.post);
    const { MalwareScanService } = require('../src/services/MalwareScanService');
    const { getMerchantApplication } = require('../src/services/MerchantApplicationService');
    context.mock.method(Merchant, 'findAll', async () => [{ id: 88, name: 'Fixture Merchant', status: 'pending' }]);
    context.mock.method(MalwareScanService.prototype, 'scan', async () => ({ status: 'clean' }));
    await db.exec(`INSERT INTO users VALUES (88,'merchant','upload@example.test',now());
        INSERT INTO merchants (id,"userId",name,status) VALUES (88,88,'Fixture Merchant','pending');
        INSERT INTO user_legal_acknowledgments SELECT 88,id,
            CASE WHEN document_type='terms_of_service' THEN 'terms_acceptance' ELSE 'privacy_acknowledgment' END
            FROM legal_documents WHERE version='1.0';`);
    const previousKey = process.env.OWNERSHIP_LOCAL_KEY;
    const previousMode = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    process.env.OWNERSHIP_LOCAL_KEY = Buffer.alloc(32, 7).toString('base64');
    context.after(() => {
        process.env.NODE_ENV = previousMode;
        if (previousKey === undefined) delete process.env.OWNERSHIP_LOCAL_KEY;
        else process.env.OWNERSHIP_LOCAL_KEY = previousKey;
    });
    const png = await require('sharp')({create:{width:4,height:4,channels:3,background:'white'}}).png().toBuffer();
    const app = express();
    app.post('/', (req, res) => {
        req.user = { id: 88 };
        route.route.stack.at(-1).handle(req, res);
    });
    const result = await request(app).post('/')
        .field('accountNumber', '0000000010')
        .field('bankCode', '058')
        .field('ownership', 'personal')
        .field('deferResolution', 'true')
        .field('submittedAccountName', 'Synthetic Account Holder')
        .attach('document', png, { filename: 'evidence.png', contentType: 'image/png' });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.verificationPending, true);
    assert.equal((await getMerchantApplication(88)).settlement_ready, true);
});
