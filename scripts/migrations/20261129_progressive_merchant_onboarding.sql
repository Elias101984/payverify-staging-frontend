BEGIN;

-- Allow progressive merchant onboarding.
ALTER TABLE public.merchants
    ALTER COLUMN cac_number DROP NOT NULL,
    ALTER COLUMN bank_name DROP NOT NULL,
    ALTER COLUMN account_number DROP NOT NULL;

-- Record the authorized representative.
ALTER TABLE public.merchants
    ADD COLUMN IF NOT EXISTS representative_name VARCHAR(200);

-- Versioned legal documents.
CREATE TABLE IF NOT EXISTS public.legal_documents (
    id BIGSERIAL PRIMARY KEY,
    document_type VARCHAR(50) NOT NULL,
    version VARCHAR(30) NOT NULL,
    content_hash VARCHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'draft',
    effective_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (document_type, version),

    CHECK (status IN ('draft', 'published', 'retired')),

    CHECK (
        content_hash ~ '^[a-f0-9]{64}$'
    ),

    CHECK (
        status <> 'published'
        OR effective_at IS NOT NULL
    )
);

-- Record legal acknowledgment without unnecessary personal data.
CREATE TABLE IF NOT EXISTS public.user_legal_acknowledgments (
    id BIGSERIAL PRIMARY KEY,

    user_id INTEGER NOT NULL
        REFERENCES public.users(id),

    legal_document_id BIGINT NOT NULL
        REFERENCES public.legal_documents(id),

    acknowledgment_type VARCHAR(30) NOT NULL,

    acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        acknowledgment_type IN (
            'terms_acceptance',
            'privacy_acknowledgment',
            'consent'
        )
    ),

    UNIQUE (
        user_id,
        legal_document_id,
        acknowledgment_type
    )
);

-- Record eligibility without collecting date of birth.
CREATE TABLE IF NOT EXISTS public.merchant_eligibility_attestations (
    id BIGSERIAL PRIMARY KEY,

    merchant_id INTEGER NOT NULL
        REFERENCES public.merchants(id),

    user_id INTEGER NOT NULL
        REFERENCES public.users(id),

    policy_version VARCHAR(30) NOT NULL,

    minimum_age INTEGER NOT NULL DEFAULT 18,

    age_confirmed BOOLEAN NOT NULL,

    authorized_representative_confirmed BOOLEAN NOT NULL,

    attested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (minimum_age >= 18),

    CHECK (age_confirmed IS TRUE),

    CHECK (authorized_representative_confirmed IS TRUE),

    UNIQUE (
        merchant_id,
        user_id,
        policy_version
    )
);

CREATE INDEX IF NOT EXISTS
    idx_merchant_eligibility_user
ON public.merchant_eligibility_attestations(user_id);

COMMIT;