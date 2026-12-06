BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public;

-- Install the settlement schema on environments that did not run the local-only migrations.
CREATE TABLE IF NOT EXISTS public.settlement_account_change_requests (
    id UUID PRIMARY KEY,
    merchant_id INTEGER NOT NULL REFERENCES merchants(id),
    requested_by INTEGER NOT NULL REFERENCES users(id),
    bank_code VARCHAR(10) NOT NULL,
    account_last_four VARCHAR(4) NOT NULL,
    encrypted_account BYTEA NOT NULL,
    account_iv VARCHAR(24) NOT NULL,
    account_auth_tag VARCHAR(32) NOT NULL,
    key_version VARCHAR(32) NOT NULL,
    ownership_type VARCHAR(16) NOT NULL
        CHECK (ownership_type IN ('business','personal')),
    status VARCHAR(40) NOT NULL
        CHECK (status IN (
            'PENDING_REVIEW',
            'ADDITIONAL_INFORMATION_REQUIRED',
            'APPROVED',
            'REJECTED',
            'CANCELLED'
        )),
    reviewed_by INTEGER REFERENCES users(id),
    review_reason TEXT,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, merchant_id)
);

CREATE TABLE IF NOT EXISTS public.settlement_ownership_documents (
    id UUID PRIMARY KEY,
    request_id UUID NOT NULL,
    merchant_id INTEGER NOT NULL,
    ciphertext BYTEA NOT NULL,
    mime_type VARCHAR(30) NOT NULL
        CHECK (mime_type IN ('image/jpeg','image/png')),
    size_bytes INTEGER NOT NULL
        CHECK (size_bytes BETWEEN 1 AND 10485760),
    sha256 VARCHAR(64) NOT NULL,
    original_sha256 VARCHAR(64) NOT NULL,
    iv VARCHAR(24) NOT NULL,
    auth_tag VARCHAR(32) NOT NULL,
    key_version VARCHAR(32) NOT NULL,
    scanned_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (request_id, merchant_id)
        REFERENCES settlement_account_change_requests(id, merchant_id)
);

CREATE TABLE IF NOT EXISTS public.settlement_account_audit_events (
    id BIGSERIAL PRIMARY KEY,
    request_id UUID NOT NULL
        REFERENCES settlement_account_change_requests(id),
    actor_user_id INTEGER NOT NULL REFERENCES users(id),
    event_type VARCHAR(60) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.settlement_notification_outbox (
    id BIGSERIAL PRIMARY KEY,
    request_id UUID NOT NULL
        REFERENCES settlement_account_change_requests(id),
    recipient_type VARCHAR(20) NOT NULL
        CHECK (recipient_type IN ('merchant','admin')),
    event_type VARCHAR(60) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS settlement_review_queue
ON settlement_account_change_requests(status, created_at);

CREATE INDEX IF NOT EXISTS settlement_document_request
ON settlement_ownership_documents(request_id);

CREATE INDEX IF NOT EXISTS settlement_outbox_pending
ON settlement_notification_outbox(status, created_at);

CREATE TABLE IF NOT EXISTS public.settlement_activation_operations (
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
CREATE UNIQUE INDEX IF NOT EXISTS settlement_one_active_operation ON public.settlement_activation_operations(merchant_id) WHERE status IN ('RESERVED','DISPATCHED','RECONCILIATION_REQUIRED','PROVIDER_CONFIRMED');

CREATE TABLE IF NOT EXISTS public.settlement_notification_deliveries (
 outbox_id bigint NOT NULL REFERENCES public.settlement_notification_outbox(id),
 channel varchar(8) NOT NULL CHECK (channel IN ('email','sms')),
 status varchar(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dispatching','accepted','failed','reconciliation_required')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
 provider_reference text,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(outbox_id,channel)
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_constraint
        WHERE conrelid = 'public.settlement_account_change_requests'::regclass
          AND conname = 'settlement_account_change_requests_status_check'
          AND pg_get_constraintdef(oid) LIKE '%RECONCILIATION_REQUIRED%'
    ) THEN
        ALTER TABLE public.settlement_account_change_requests
            DROP CONSTRAINT IF EXISTS settlement_account_change_requests_status_check,
            ADD CONSTRAINT settlement_account_change_requests_status_check CHECK (status IN (
                'PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','REJECTED','CANCELLED',
                'SIMULATED_ACTIVATED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED','ACTIVATED','ACTIVATION_FAILED'
            ));
    END IF;

    IF NOT EXISTS (
        SELECT FROM pg_index
        WHERE indexrelid = to_regclass('public.settlement_one_open_request')
          AND pg_get_expr(indpred, indrelid) LIKE '%RECONCILIATION_REQUIRED%'
    ) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS settlement_one_open_operational_request
        ON public.settlement_account_change_requests (merchant_id)
        WHERE status IN ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED');
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS merchants_unique_subaccount_code
ON public.merchants (TRIM(paystack_subaccount_code))
WHERE NULLIF(TRIM(paystack_subaccount_code), '') IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS merchants_unique_subaccount_id
ON public.merchants (paystack_subaccount_id)
WHERE paystack_subaccount_id IS NOT NULL;

COMMIT;
