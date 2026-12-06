BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
    IF current_database() <> 'pv_unified_local_v2'
       OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
    THEN
        RAISE EXCEPTION 'Unexpected database';
    END IF;
END $$;

CREATE UNIQUE INDEX merchants_unique_subaccount_code
ON public.merchants (TRIM(paystack_subaccount_code))
WHERE NULLIF(TRIM(paystack_subaccount_code), '') IS NOT NULL;

CREATE UNIQUE INDEX merchants_unique_subaccount_id
ON public.merchants (paystack_subaccount_id)
WHERE paystack_subaccount_id IS NOT NULL;

COMMIT;