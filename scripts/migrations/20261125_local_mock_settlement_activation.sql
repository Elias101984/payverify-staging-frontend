BEGIN;
SET LOCAL lock_timeout='5s';
DO $$ BEGIN
 IF current_database() <> 'pv_unified_local_v2' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1' THEN RAISE EXCEPTION 'Local database required'; END IF;
END $$;
CREATE TABLE public.settlement_mock_activations (
 request_id uuid PRIMARY KEY REFERENCES public.settlement_account_change_requests(id),
 merchant_id integer NOT NULL REFERENCES public.merchants(id),
 activated_by integer NOT NULL REFERENCES public.users(id),
 bank_code varchar(10) NOT NULL,
 account_last_four varchar(4) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.settlement_account_change_requests DROP CONSTRAINT settlement_account_change_requests_status_check;
ALTER TABLE public.settlement_account_change_requests ADD CONSTRAINT settlement_account_change_requests_status_check CHECK (status IN ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','REJECTED','CANCELLED','SIMULATED_ACTIVATED'));
COMMIT;