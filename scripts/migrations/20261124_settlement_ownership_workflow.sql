BEGIN;

DO $$
BEGIN
    IF current_database() <> 'pv_refund_commission_disposable' THEN
        RAISE EXCEPTION 'Unexpected database';
    END IF;
END $$;

CREATE TABLE settlement_account_change_requests (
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

CREATE UNIQUE INDEX settlement_one_open_request
ON settlement_account_change_requests(merchant_id)
WHERE status IN (
    'PENDING_REVIEW',
    'ADDITIONAL_INFORMATION_REQUIRED',
    'APPROVED'
);

CREATE TABLE settlement_ownership_documents (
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

CREATE TABLE settlement_account_audit_events (
    id BIGSERIAL PRIMARY KEY,
    request_id UUID NOT NULL
        REFERENCES settlement_account_change_requests(id),
    actor_user_id INTEGER NOT NULL REFERENCES users(id),
    event_type VARCHAR(60) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE settlement_notification_outbox (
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

CREATE INDEX settlement_review_queue
ON settlement_account_change_requests(status, created_at);

CREATE INDEX settlement_document_request
ON settlement_ownership_documents(request_id);

CREATE INDEX settlement_outbox_pending
ON settlement_notification_outbox(status, created_at);

COMMIT;