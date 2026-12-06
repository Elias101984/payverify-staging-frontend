BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.merchants DROP CONSTRAINT IF EXISTS merchants_status_check;
ALTER TABLE public.merchants ADD CONSTRAINT merchants_status_check
    CHECK (status IN ('pending','approved','rejected','suspended'));

CREATE OR REPLACE FUNCTION public.reject_suspended_merchant_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE merchant_status text;
BEGIN
    SELECT status INTO merchant_status FROM public.merchants
        WHERE id=(to_jsonb(NEW)->>'merchant_id')::integer FOR SHARE;
    IF merchant_status='suspended' THEN
        RAISE EXCEPTION 'MERCHANT_SUSPENDED' USING ERRCODE='check_violation';
    END IF;
    RETURN NEW;
END $$;

DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['purchase_orders','payment_intents','invoices','settlement_account_change_requests'] LOOP
        IF to_regclass('public.'||target) IS NOT NULL THEN
            EXECUTE format('DROP TRIGGER IF EXISTS merchant_suspension_guard ON public.%I',target);
            EXECUTE format('CREATE TRIGGER merchant_suspension_guard BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.reject_suspended_merchant_insert()',target);
        END IF;
    END LOOP;
END $$;

ALTER TABLE public.merchant_approval_events
    ADD COLUMN IF NOT EXISTS previous_status varchar(24),
    ADD COLUMN IF NOT EXISTS merchant_reason text,
    ADD COLUMN IF NOT EXISTS gateway_mode varchar(8),
    ADD COLUMN IF NOT EXISTS settlement_fingerprint text,
    ADD COLUMN IF NOT EXISTS operation_key uuid;
CREATE UNIQUE INDEX IF NOT EXISTS merchant_lifecycle_operation_key
    ON public.merchant_approval_events(merchant_id,operation_key) WHERE operation_key IS NOT NULL;

ALTER TABLE public.settlement_notification_outbox
    ADD COLUMN IF NOT EXISTS merchant_event_id bigint REFERENCES public.merchant_approval_events(id),
    DROP CONSTRAINT settlement_notification_one_context,
    ADD CONSTRAINT settlement_notification_one_context CHECK (num_nonnulls(request_id,application_id,merchant_event_id)=1);
CREATE UNIQUE INDEX IF NOT EXISTS merchant_lifecycle_outbox
    ON public.settlement_notification_outbox(merchant_event_id,recipient_type) WHERE merchant_event_id IS NOT NULL;

CREATE OR REPLACE VIEW public.settlement_notification_context AS
    SELECT o.id,r.id::text AS reference,r.merchant_id,r.gateway_mode,r.status AS request_status
    FROM public.settlement_notification_outbox o JOIN public.settlement_account_change_requests r ON r.id=o.request_id
    UNION ALL
    SELECT o.id,a.id::text,a.merchant_id,a.gateway_mode,a.status
    FROM public.settlement_notification_outbox o JOIN public.merchant_onboarding_applications a ON a.id=o.application_id
    UNION ALL
    SELECT o.id,e.id::text,e.merchant_id,e.gateway_mode,e.decision
    FROM public.settlement_notification_outbox o JOIN public.merchant_approval_events e ON e.id=o.merchant_event_id;

DROP TRIGGER IF EXISTS sync_onboarding_legacy_approval ON public.merchants;
CREATE TRIGGER sync_onboarding_legacy_approval
    AFTER UPDATE OF status ON public.merchants
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND OLD.status <> 'suspended' AND NEW.status IN ('approved','rejected'))
    EXECUTE FUNCTION public.sync_onboarding_legacy_approval();
COMMIT;
