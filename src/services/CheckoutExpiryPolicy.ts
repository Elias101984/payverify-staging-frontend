export const CHECKOUT_EXPIRY_HOURS = 24;

export const CHECKOUT_EXPIRY_MS =
    CHECKOUT_EXPIRY_HOURS * 60 * 60 * 1000;

export function checkoutExpiresAt(
    issuedAt: Date | string
): Date {
    const issued = new Date(issuedAt).getTime();

    if (!Number.isFinite(issued)) {
        throw new Error("Invalid invoice issuance timestamp");
    }

    return new Date(issued + CHECKOUT_EXPIRY_MS);
}

export function isCheckoutExpired(
    issuedAt: Date | string,
    existingExpiry?: Date | string | null,
    now: number = Date.now()
): boolean {
    const policyExpiry = checkoutExpiresAt(issuedAt).getTime();

    if (existingExpiry == null) {
        return now >= policyExpiry;
    }

    const storedExpiry = new Date(existingExpiry).getTime();

    if (!Number.isFinite(storedExpiry)) {
        return true;
    }

    return now >= Math.min(policyExpiry, storedExpiry);
}