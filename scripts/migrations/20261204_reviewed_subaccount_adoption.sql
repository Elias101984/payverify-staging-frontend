BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.settlement_account_change_requests
    ADD COLUMN IF NOT EXISTS reviewed_subaccount_code varchar(100)
    CHECK (reviewed_subaccount_code IS NULL OR
        (gateway_mode = 'live' AND reviewed_by IS NOT NULL AND reviewed_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$'));
CREATE UNIQUE INDEX IF NOT EXISTS settlement_one_open_reviewed_subaccount
    ON public.settlement_account_change_requests (reviewed_subaccount_code)
    WHERE reviewed_subaccount_code IS NOT NULL AND status IN ('APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED');
COMMIT;
