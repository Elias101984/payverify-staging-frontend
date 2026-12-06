import { Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
import { Merchant } from '../models/Merchant';

export const getDashboardFinancials = async (
    req: Request,
    res: Response
) => {
    try {
        const userId = Number(req.user?.id);
        const role = String(req.user?.role || '').toLowerCase();

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            return res.status(401).json({
                message: 'Unauthorized'
            });
        }

        if (!['admin', 'merchant'].includes(role)) {
            return res.status(403).json({
                message: 'Forbidden'
            });
        }

        let merchantId: number | null = null;

        if (role === 'merchant') {
            const merchant = await Merchant.findOne({
                where: { userId }
            });

            if (!merchant) {
                return res.status(404).json({
                    message: 'Merchant not found'
                });
            }

            merchantId = Number(merchant.id);
        }

        const scope = role === 'admin'
            ? ''
            : 'AND pi.merchant_id = :merchantId';

        const replacements = merchantId === null
            ? {}
            : { merchantId };

        const base = `
            SELECT
                pi.id,
                pi.gateway_reference AS reference,
                pi.merchant_id AS "merchantId",
                m.name AS "merchantName",
                ROUND(pi.amount::numeric * 100)::bigint
                    AS "grossKobo",
                cs.commission_kobo AS "commissionKobo",
                cs.merchant_amount_kobo
                    AS "merchantAllocationKobo",
                cs.fee_bearer AS "feeBearer",
                pc.gateway_fee_kobo AS "gatewayFeeKobo",
                CASE
                    WHEN cs.fee_bearer = 'subaccount'
                     AND pc.gateway_fee_kobo IS NOT NULL
                     AND cs.merchant_amount_kobo >= pc.gateway_fee_kobo
                    THEN cs.merchant_amount_kobo - pc.gateway_fee_kobo
                    WHEN cs.fee_bearer = 'account'
                     AND pc.gateway_fee_kobo IS NOT NULL
                    THEN cs.merchant_amount_kobo
                    ELSE NULL
                END AS "netMerchantAllocationKobo",
                pi.settlement_amount_kobo
                    AS "settlementAmountKobo",
                COALESCE(pi.settlement_status, 'unknown')
                    AS "settlementStatus",
                pi.settlement_date AS "settlementDate",
                pi.paid_at AS "paidAt"
            FROM payment_intents pi
            JOIN merchants m ON m.id = pi.merchant_id
            LEFT JOIN payment_commission_snapshots cs
                ON cs.payment_intent_id = pi.id
                AND cs.gateway_reference = pi.gateway_reference
                AND cs.merchant_id = pi.merchant_id
            LEFT JOIN paystack_charges pc
                ON pc.payment_intent_id = pi.id
                AND pc.merchant_id = pi.merchant_id
                AND pc.paystack_reference = pi.gateway_reference
                AND pc.amount_kobo = ROUND(pi.amount::numeric * 100)::bigint
                AND pc.currency = 'NGN'
            WHERE pi.status = 'paid'
            ${scope}
        `;

        const summary = await sequelize.query(`
            WITH financials AS (${base})
            SELECT
                COUNT(*)::int AS "paidTransactions",
                COALESCE(SUM("grossKobo"), 0)
                    AS "grossKobo",
                SUM("gatewayFeeKobo") AS "recordedGatewayFeeKobo",
                SUM("netMerchantAllocationKobo") AS "recordedNetMerchantAllocationKobo",
                SUM("commissionKobo")
                    AS "recordedCommissionKobo",
                SUM("merchantAllocationKobo")
                    AS "recordedMerchantAllocationKobo",
                COUNT(*) FILTER (
                    WHERE "commissionKobo" IS NULL
                )::int AS "missingCommissionSnapshots",
                COUNT(*) FILTER (
                    WHERE "gatewayFeeKobo" IS NULL
                )::int AS "missingGatewayFees",
                COUNT(*) FILTER (
                    WHERE LOWER("settlementStatus")
                        IN ('success', 'settled')
                )::int AS "settledTransactions",
                COUNT(*) FILTER (
                    WHERE LOWER("settlementStatus")
                        NOT IN ('success', 'settled')
                )::int AS "unconfirmedSettlements"
            FROM financials
        `, {
            type: QueryTypes.SELECT,
            replacements
        });

        const transactions = await sequelize.query(`
            WITH financials AS (${base})
            SELECT *
            FROM financials
            ORDER BY "paidAt" DESC NULLS LAST, id DESC
            LIMIT 100
        `, {
            type: QueryTypes.SELECT,
            replacements
        });

        res.setHeader('Cache-Control', 'no-store');

        return res.json({
            scope: role === 'admin' ? 'all' : 'merchant',
            currency: 'NGN',
            summary: summary[0],
            transactions,
            limitations: {
                gatewayFeesAvailable: transactions.some(
                    (row: any) => row.gatewayFeeKobo != null
                ),
                settlementAmountsAreReconciledNet: false,
                transactionLimit: 100
            }
        });
    } catch (error) {
        console.error('Financial dashboard error', error);

        return res.status(500).json({
            message: 'Unable to load financial reporting'
        });
    }
};