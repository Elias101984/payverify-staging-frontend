import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';

export async function getSettlementAccountLastFour(merchant: {
    id: number;
    account_number?: string | null;
    paystack_subaccount_code?: string | null;
}): Promise<string | null> {
    if (merchant.account_number) return merchant.account_number.slice(-4);
    if (!merchant.paystack_subaccount_code) return null;

    const [active] = await sequelize.query<{ account_last_four: string }>(
        `SELECT r.account_last_four
         FROM public.settlement_activation_operations o
         JOIN public.settlement_account_change_requests r ON r.id = o.request_id AND r.merchant_id = o.merchant_id
         WHERE o.merchant_id = :merchantId AND o.provider_subaccount_code = :subaccount
           AND o.gateway_mode = 'live' AND o.status = 'COMMITTED' AND r.status = 'ACTIVATED'`,
        {
            type: QueryTypes.SELECT,
            replacements: { merchantId: merchant.id, subaccount: merchant.paystack_subaccount_code }
        }
    );
    return active?.account_last_four ?? null;
}
