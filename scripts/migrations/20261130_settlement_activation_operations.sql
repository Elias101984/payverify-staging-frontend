BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
 IF current_database() <> 'pv_unified_local_v2' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' THEN
  RAISE EXCEPTION 'Unexpected database';
 END IF;
END $$;
CREATE TABLE public.settlement_activation_operations (
 request_id uuid PRIMARY KEY,
 merchant_id integer NOT NULL,
 authorized_by integer NOT NULL REFERENCES public.users(id),
 gateway_mode varchar(8) NOT NULL CHECK (gateway_mode = 'test'),
 status varchar(32) NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','DISPATCHED','RECONCILIATION_REQUIRED','PROVIDER_CONFIRMED','COMMITTED','FAILED_NO_CREATION')),
 provider_subaccount_code varchar(100),
 provider_subaccount_id bigint,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (request_id, merchant_id) REFERENCES public.settlement_account_change_requests(id, merchant_id),
 CHECK ((provider_subaccount_code IS NULL) = (provider_subaccount_id IS NULL)),
 CHECK (provider_subaccount_id IS NULL OR provider_subaccount_id > 0),
 CHECK (provider_subaccount_code IS NULL OR provider_subaccount_code ~ '^ACCT_[A-Za-z0-9]+$'),
 CHECK (status NOT IN ('PROVIDER_CONFIRMED','COMMITTED') OR provider_subaccount_code IS NOT NULL),
 UNIQUE (gateway_mode, provider_subaccount_code),
 UNIQUE (gateway_mode, provider_subaccount_id)
);
CREATE UNIQUE INDEX settlement_one_active_operation ON public.settlement_activation_operations(merchant_id) WHERE status IN ('RESERVED','DISPATCHED','RECONCILIATION_REQUIRED','PROVIDER_CONFIRMED');
ALTER TABLE public.settlement_account_change_requests DROP CONSTRAINT settlement_account_change_requests_status_check;
ALTER TABLE public.settlement_account_change_requests ADD CONSTRAINT settlement_account_change_requests_status_check CHECK (status IN ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','REJECTED','CANCELLED','SIMULATED_ACTIVATED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED','ACTIVATED','ACTIVATION_FAILED'));
DROP INDEX public.settlement_one_open_request;
CREATE UNIQUE INDEX settlement_one_open_request ON public.settlement_account_change_requests(merchant_id) WHERE status IN ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED');
COMMIT;