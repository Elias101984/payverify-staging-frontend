BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.settlement_activation_operations
    ADD COLUMN IF NOT EXISTS adopt_existing boolean NOT NULL DEFAULT false
        CHECK (NOT adopt_existing OR
               (gateway_mode = 'live' AND prior_subaccount_code IS NOT NULL AND prior_subaccount_id > 0));

COMMIT;
