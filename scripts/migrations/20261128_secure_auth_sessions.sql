BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
    IF current_database() <> 'pv_unified_local_v2'
       OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    THEN
        RAISE EXCEPTION 'Unexpected database environment';
    END IF;
END
$$;

CREATE TABLE public.auth_sessions (
    id UUID PRIMARY KEY,

    user_id INTEGER NOT NULL
        REFERENCES public.users(id)
        ON DELETE CASCADE,

    auth_version INTEGER NOT NULL
        CHECK (auth_version >= 0),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    expires_at TIMESTAMPTZ NOT NULL,

    revoked_at TIMESTAMPTZ,

    revocation_reason VARCHAR(64),

    CONSTRAINT auth_session_expiration_check
        CHECK (expires_at > created_at),

    CONSTRAINT auth_session_revocation_check
        CHECK (
            (revoked_at IS NULL AND revocation_reason IS NULL)
            OR
            (revoked_at IS NOT NULL AND revocation_reason IS NOT NULL)
        )
);

CREATE INDEX idx_auth_sessions_user
    ON public.auth_sessions(user_id);

CREATE INDEX idx_auth_sessions_active
    ON public.auth_sessions(user_id, expires_at)
    WHERE revoked_at IS NULL;

CREATE INDEX idx_auth_sessions_expiration
    ON public.auth_sessions(expires_at);

CREATE TABLE public.auth_refresh_tokens (
    id UUID PRIMARY KEY,

    session_id UUID NOT NULL
        REFERENCES public.auth_sessions(id)
        ON DELETE CASCADE,

    token_hash CHAR(64) NOT NULL UNIQUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    expires_at TIMESTAMPTZ NOT NULL,

    consumed_at TIMESTAMPTZ,

    revoked_at TIMESTAMPTZ,

    parent_token_id UUID,

    CONSTRAINT auth_refresh_token_session_identity
        UNIQUE (session_id, id),

    CONSTRAINT auth_refresh_token_parent
        FOREIGN KEY (session_id, parent_token_id)
        REFERENCES public.auth_refresh_tokens(session_id, id),

    CONSTRAINT auth_refresh_token_single_rotation
        UNIQUE (parent_token_id),

    CONSTRAINT auth_refresh_token_hash_format
        CHECK (token_hash ~ '^[0-9a-f]{64}$'),

    CONSTRAINT auth_refresh_token_expiration_check
        CHECK (expires_at > created_at),

    CONSTRAINT auth_refresh_token_parent_check
        CHECK (parent_token_id IS NULL OR parent_token_id <> id)
);

CREATE INDEX idx_auth_refresh_tokens_session
    ON public.auth_refresh_tokens(session_id);

CREATE INDEX idx_auth_refresh_tokens_expiration
    ON public.auth_refresh_tokens(expires_at);

CREATE UNIQUE INDEX idx_auth_refresh_one_active
    ON public.auth_refresh_tokens(session_id)
    WHERE consumed_at IS NULL AND revoked_at IS NULL;

COMMIT;