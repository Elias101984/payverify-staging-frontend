BEGIN;

CREATE TABLE IF NOT EXISTS payverify_commission_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    default_rate_bps INTEGER NOT NULL DEFAULT 100
        CHECK (default_rate_bps = 100),
    version BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO payverify_commission_settings (id, enabled, default_rate_bps)
VALUES (1, FALSE, 100)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS merchant_commission_policies (
    merchant_id INTEGER PRIMARY KEY REFERENCES merchants(id),
    override_rate_bps INTEGER
        CHECK (override_rate_bps >= 100 AND override_rate_bps < 10000),
    override_approved BOOLEAN NOT NULL DEFAULT FALSE,
    zero_fee_pilot_approved BOOLEAN NOT NULL DEFAULT FALSE,
    approved_by INTEGER,
    approved_at TIMESTAMPTZ,
    version BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        NOT (zero_fee_pilot_approved AND override_approved)
    ),
    CHECK (
        NOT override_approved OR override_rate_bps IS NOT NULL
    ),
    CHECK (
        NOT (zero_fee_pilot_approved OR override_approved)
        OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS commission_policy_audit_events (
    id BIGSERIAL PRIMARY KEY,
    actor_user_id INTEGER NOT NULL,
    merchant_id INTEGER,
    action VARCHAR(80) NOT NULL,
    previous_value JSONB,
    new_value JSONB NOT NULL,
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_commission_snapshots (
    gateway_reference VARCHAR(120) PRIMARY KEY,
    payment_intent_id UUID NOT NULL REFERENCES payment_intents(id),
    merchant_id INTEGER NOT NULL REFERENCES merchants(id),
    transaction_id INTEGER NOT NULL REFERENCES transactions(id),
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
    rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps < 10000),
    commission_kobo BIGINT NOT NULL
        CHECK (commission_kobo >= 0 AND commission_kobo < amount_kobo),
    merchant_amount_kobo BIGINT NOT NULL
        CHECK (merchant_amount_kobo = amount_kobo - commission_kobo),
    global_commission_enabled BOOLEAN NOT NULL,
    global_policy_version BIGINT NOT NULL,
    merchant_policy_version BIGINT,
    subaccount_code VARCHAR(120) NOT NULL,
    fee_bearer VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION prevent_commission_snapshot_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Commission snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS commission_snapshot_immutable
ON payment_commission_snapshots;

CREATE TRIGGER commission_snapshot_immutable
BEFORE UPDATE OR DELETE ON payment_commission_snapshots
FOR EACH ROW
EXECUTE FUNCTION prevent_commission_snapshot_mutation();

COMMIT;
