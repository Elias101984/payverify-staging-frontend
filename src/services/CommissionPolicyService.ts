import { QueryTypes, Transaction as DbTransaction } from "sequelize";
import { sequelize } from "../config/db";
import {
    calculateMerchantCommission,
    CommissionQuote
} from "./MerchantCommissionService";

type GlobalPolicyRow = {
    enabled: boolean;
    version: string | number;
    default_rate_bps: number;
};

type MerchantPolicyRow = {
    override_rate_bps: number | null;
    override_approved: boolean;
    zero_fee_pilot_approved: boolean;
    version: string | number;
    approved_by: number | null;
    approved_at: Date | null;
};

export type ReservedCommission = CommissionQuote & {
    globalEnabled: boolean;
    globalVersion: string | number;
    merchantVersion: string | number | null;
};

export class CommissionPolicyService {
    static async quoteForReservation(
        merchantId: number,
        amountKobo: number,
        transaction: DbTransaction
    ): Promise<ReservedCommission> {
        // Read policy inside checkout's transaction.
        // Shared locks prevent concurrent policy updates until reservation commits.
        const globalRows = await sequelize.query<GlobalPolicyRow>(
            `SELECT enabled, version, default_rate_bps
             FROM payverify_commission_settings
             WHERE id = 1 FOR SHARE`,
            { type: QueryTypes.SELECT, transaction }
        );

        if (globalRows.length !== 1) {
            throw new Error("Commission settings missing: migration required");
        }

        const global = globalRows[0];

        if (!Number.isSafeInteger(Number(global.default_rate_bps)) || Number(global.default_rate_bps) < 1 || Number(global.default_rate_bps) >= 10000) {
            throw new Error("Invalid global commission rate");
        }

        // Lock the merchant even when no commission policy exists.
        // Admin updates acquire FOR UPDATE on this same merchant row.
        const lockedMerchants = await sequelize.query<{ id: number }>(
            `SELECT id FROM merchants WHERE id = $1 FOR SHARE`,
            {
                bind: [merchantId],
                type: QueryTypes.SELECT,
                transaction
            }
        );

        if (lockedMerchants.length !== 1) {
            throw new Error("Merchant not found during commission reservation");
        }

        const merchantRows = await sequelize.query<MerchantPolicyRow>(
            `SELECT override_rate_bps, override_approved,
                    zero_fee_pilot_approved, version,
                    approved_by, approved_at
             FROM merchant_commission_policies
             WHERE merchant_id = $1 FOR SHARE`,
            {
                bind: [merchantId],
                type: QueryTypes.SELECT,
                transaction
            }
        );

        const policy = merchantRows[0];

        // OFF means zero commission, never checkout disabled.
        // No merchant-specific approval can bypass the global switch.
        if (!global.enabled) {
            const quote = calculateMerchantCommission(amountKobo, {
                zeroFeePilotApproved: true
            });

            return {
                ...quote,
                globalEnabled: false,
                globalVersion: global.version,
                merchantVersion: policy?.version ?? null
            };
        }

        if (
            policy &&
            (policy.override_approved || policy.zero_fee_pilot_approved) &&
            (policy.approved_by == null || policy.approved_at == null)
        ) {
            throw new Error("Merchant commission approval is incomplete");
        }

        const quote = calculateMerchantCommission(amountKobo, {
            merchantRateBps: policy?.override_approved === true
                ? Number(policy.override_rate_bps)
                : Number(global.default_rate_bps),
            overrideApproved: true,
            allowGlobalRate: policy?.override_approved !== true,
            zeroFeePilotApproved: policy?.zero_fee_pilot_approved === true
        });

        return {
            ...quote,
            globalEnabled: true,
            globalVersion: global.version,
            merchantVersion: policy?.version ?? null
        };
    }
}
