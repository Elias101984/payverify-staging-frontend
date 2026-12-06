BEGIN;

CREATE TABLE IF NOT EXISTS checkout_initializations (
    gateway_reference VARCHAR(120) PRIMARY KEY
        REFERENCES payment_commission_snapshots(gateway_reference),

    payment_intent_id UUID NOT NULL
        REFERENCES payment_intents(id),

    gateway_environment VARCHAR(10) NOT NULL
        CHECK (gateway_environment IN ('test', 'live')),

    initialization_status VARCHAR(30) NOT NULL
        DEFAULT 'reserved'
        CHECK (
            initialization_status IN (
                'reserved',
                'initializing',
                'initialized',
                'uncertain',
                'recovery_required'
            )
        ),

    lease_owner UUID,
    lease_expires_at TIMESTAMPTZ,

    attempt_count INTEGER NOT NULL DEFAULT 0
        CHECK (attempt_count >= 0),

    last_error_code VARCHAR(120),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        (lease_owner IS NULL AND lease_expires_at IS NULL)
        OR
        (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_checkout_init_intent
ON checkout_initializations(payment_intent_id);

CREATE INDEX IF NOT EXISTS idx_checkout_init_recovery
ON checkout_initializations(
    initialization_status,
    lease_expires_at
);

COMMIT;