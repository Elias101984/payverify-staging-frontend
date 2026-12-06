BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.settlement_notification_deliveries
    DROP CONSTRAINT IF EXISTS settlement_notification_deliveries_status_check,
    ADD CONSTRAINT settlement_notification_deliveries_status_check
        CHECK (status IN ('pending','dispatching','accepted','delivered','delivery_failed','failed','reconciliation_required'));
CREATE INDEX IF NOT EXISTS settlement_notification_reconcile_due
    ON public.settlement_notification_deliveries (updated_at, outbox_id, channel)
    WHERE status IN ('accepted', 'reconciliation_required') AND provider_reference IS NOT NULL;

COMMIT;
