BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.settlement_account_change_requests
    ADD COLUMN IF NOT EXISTS gateway_mode varchar(8) NOT NULL DEFAULT 'test'
        CHECK (gateway_mode IN ('test', 'live'));

ALTER TABLE public.settlement_activation_operations
    DROP CONSTRAINT IF EXISTS settlement_activation_operations_gateway_mode_check,
    ADD CONSTRAINT settlement_activation_operations_gateway_mode_check
        CHECK (gateway_mode IN ('test', 'live')),
    ADD COLUMN IF NOT EXISTS provider_correlation uuid UNIQUE,
    ADD COLUMN IF NOT EXISTS prior_subaccount_code varchar(120),
    ADD COLUMN IF NOT EXISTS prior_subaccount_id bigint;

COMMIT;
