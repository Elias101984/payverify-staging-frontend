BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
 IF current_database() <> 'pv_unified_local_v2' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' THEN RAISE EXCEPTION 'Local database required'; END IF;
END $$;
-- No live operation is authorized by this schema. Existing test-only constraint stays intact.
CREATE TABLE public.settlement_notification_deliveries (
 outbox_id bigint NOT NULL REFERENCES public.settlement_notification_outbox(id),
 channel varchar(8) NOT NULL CHECK (channel IN ('email','sms')),
 status varchar(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dispatching','accepted','failed','reconciliation_required')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
 provider_reference text,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(outbox_id,channel)
);
COMMIT;