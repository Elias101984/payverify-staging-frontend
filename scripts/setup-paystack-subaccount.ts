import { QueryTypes } from 'sequelize';
import { sequelize } from '../src/config/db';

async function main() {
    const merchantId = Number(process.env.LB_VISION_MERCHANT_ID);
    if (!Number.isSafeInteger(merchantId) || merchantId <= 0) {
        throw new Error('Set LB_VISION_MERCHANT_ID to the confirmed merchant ID.');
    }
    if (process.env.DATABASE_URL || process.env.DB_HOST !== '127.0.0.1' ||
        process.env.DB_NAME !== 'pv_unified_local_v2') {
        throw new Error('Pilot configuration inspection requires the explicit local database settings.');
    }

    const configuration = await sequelize.transaction(async transaction => {
        await sequelize.query('SET TRANSACTION READ ONLY', { transaction });
        const [database] = await sequelize.query<{ local: boolean }>(
            `SELECT current_database() = 'pv_unified_local_v2'
                 AND host(inet_server_addr()) = '127.0.0.1' AND inet_server_port() = 5432 AS local`,
            { type: QueryTypes.SELECT, transaction }
        );
        if (!database?.local) throw new Error('Unexpected database connection.');
        const [merchant] = await sequelize.query(
            `SELECT m.id, m.name, m.status, m.paystack_fee_bearer,
                    COALESCE(m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]+$', false) AS linked,
                    m.paystack_subaccount_id IS NOT NULL AS provider_id_present,
                    p.override_rate_bps, COALESCE(p.override_approved, false) AS override_approved,
                    COALESCE(p.zero_fee_pilot_approved, false) AS zero_fee_pilot_approved,
                    c.enabled AS global_commission_enabled, c.default_rate_bps
             FROM public.merchants m
             LEFT JOIN public.merchant_commission_policies p ON p.merchant_id = m.id
             LEFT JOIN public.payverify_commission_settings c ON c.id = 1
             WHERE m.id = :merchantId`,
            { type: QueryTypes.SELECT, transaction, replacements: { merchantId } }
        );
        if (!merchant) throw new Error('Merchant was not found.');
        return merchant;
    });
    console.log(JSON.stringify(configuration, null, 2));
}

main().catch(() => {
    console.error('Pilot inspection failed. Check the confirmed merchant ID and local database configuration.');
    process.exitCode = 1;
}).finally(() => sequelize.close());
