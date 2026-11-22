export const DEFAULT_COMMISSION_BPS = 100;

export type CommissionPolicy = {
    merchantRateBps?: number | null;
    allowGlobalRate?: boolean;
    overrideApproved?: boolean;
    zeroFeePilotApproved?: boolean;
};

export type CommissionQuote = {
    amountKobo: number;
    rateBps: number;
    commissionKobo: number;
    merchantAmountBeforeGatewayFeesKobo: number;
};

export function calculateMerchantCommission(
    amountKobo: number,
    policy: CommissionPolicy = {}
): CommissionQuote {
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
        throw new Error("Invalid transaction amount");
    }

    let rateBps = DEFAULT_COMMISSION_BPS;

    if (policy.zeroFeePilotApproved === true) {
        rateBps = 0;
    } else if (policy.merchantRateBps != null) {
        if (policy.overrideApproved !== true) {
            throw new Error("Merchant commission override is not approved");
        }

        if (
            !Number.isSafeInteger(policy.merchantRateBps) ||
            (policy.allowGlobalRate ? policy.merchantRateBps < 1 : policy.merchantRateBps < DEFAULT_COMMISSION_BPS) ||
            policy.merchantRateBps >= 10000
        ) {
            throw new Error("Invalid merchant commission override");
        }

        rateBps = policy.merchantRateBps;
    }

    const commissionKobo =
        Math.round(amountKobo * rateBps / 10000);

    if (
        !Number.isSafeInteger(commissionKobo) ||
        commissionKobo >= amountKobo
    ) {
        throw new Error("Invalid calculated commission");
    }

    return {
        amountKobo,
        rateBps,
        commissionKobo,
        merchantAmountBeforeGatewayFeesKobo:
            amountKobo - commissionKobo
    };
}