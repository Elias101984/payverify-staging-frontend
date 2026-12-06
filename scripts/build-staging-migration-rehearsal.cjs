const fs = require('node:fs');
const path = require('node:path');

const migrations = [
    '20261104_hybrid_refund_funding_ledger.sql',
    '20261120_commission_policy.sql',
    '20261121_global_commission_rate.sql',
    '20261127_checkout_initialization.sql',
    '20261127_verified_gateway_fees.sql',
    '20261128_secure_auth_sessions.sql',
    '20261129_merchant_contact.sql',
    '20261129_progressive_merchant_onboarding.sql',
    '20261129_legal_document_content.sql',
    '20261202_00_settlement_prerequisites.sql',
    '20261202_live_settlement_activation.sql',
    '20261202_notification_reconciliation.sql',
    '20261203_adopt_existing_settlement.sql',
    '20261204_reviewed_subaccount_adoption.sql',
    '20261205_merchant_application_submission.sql',
    '20261206_application_review_inbox.sql',
    '20261207_merchant_lifecycle.sql',
];

const sessionMigration = '20261128_secure_auth_sessions.sql';
const sessionGuard = /^DO \$\$\s+BEGIN\s+IF current_database\(\) <> 'pv_unified_local_v2'[\s\S]*?END\r?\n\$\$;\s*/m;

const sections = migrations.map((name) => {
    let sql = fs.readFileSync(path.join(__dirname, 'migrations', name), 'utf8').trim();
    const opening = /^((?:--[^\r\n]*\r?\n|\s)*)BEGIN;\s/i;
    if (!opening.test(sql) || !/\sCOMMIT;$/i.test(sql)) {
        throw new Error(`Unexpected transaction wrapper in ${name}`);
    }
    sql = sql.replace(opening, '$1').replace(/\s*COMMIT;$/i, '');

    if (name === sessionMigration) {
        if (!sessionGuard.test(sql)) throw new Error('Secure session guard changed');
        sql = sql.replace(sessionGuard, '');
    }

    return `-- ${name}\nSET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '60s';\n${sql}`;
});

const preflight = `DO $rehearsal$
BEGIN
    IF current_database() <> 'neondb' OR (
        SELECT count(*) FROM pg_catalog.pg_class AS c
        JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
    ) <> 29 OR to_regclass('public.merchant_approval_events') IS NULL
         OR to_regclass('public.paystack_charges') IS NULL
         OR to_regclass('public.merchant_realtime_events') IS NULL THEN
        RAISE EXCEPTION 'Expected the verified staging schema before migration';
    END IF;
END
$rehearsal$;`;

// The catalog checks identify the schema. The caller must also select the
// disposable Neon branch in the SQL editor before executing the generated SQL.
process.stdout.write([
    '-- Run only on the disposable payverify-migration-rehearsal branch.',
    'BEGIN;',
    'SET LOCAL search_path = public, pg_catalog;',
    preflight,
    ...sections,
    'ROLLBACK;',
].join('\n\n') + '\n');
