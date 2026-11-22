BEGIN;
ALTER TABLE payverify_commission_settings DROP CONSTRAINT IF EXISTS payverify_commission_settings_default_rate_bps_check;
ALTER TABLE payverify_commission_settings ADD CONSTRAINT payverify_commission_settings_default_rate_bps_check CHECK (default_rate_bps >= 1 AND default_rate_bps < 10000);
COMMIT;
