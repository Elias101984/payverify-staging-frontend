export const MerchantOnboardingPolicy = Object.freeze({
    eligibilityVersion: '1.0',
    minimumAge: 18,
    requireAgeAttestation: true,
    requireAuthorizedRepresentative: true,
    requireEmailVerification: true,
    requireAdminApproval: true,
    requireSettlementVerification: true
});

export function validateMerchantEligibility(
    input: unknown
): string | null {
    if (!input || typeof input !== 'object') {
        return 'Merchant eligibility confirmation is required.';
    }

    const body = input as Record<string, unknown>;

    if (body.ageEligibilityConfirmed !== true) {
        return 'You must confirm that you are at least 18 years old.';
    }

    if (body.authorizedRepresentativeConfirmed !== true) {
        return 'You must confirm that you are authorized to represent this business.';
    }

    if (
        body.eligibilityVersion !==
        MerchantOnboardingPolicy.eligibilityVersion
    ) {
        return 'Please refresh the registration page and confirm the current eligibility requirements.';
    }

    return null;
}