CREATE TABLE gmail_inbox_configuration (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    mailbox_email TEXT NOT NULL,
    refresh_token_encrypted TEXT NOT NULL,
    granted_scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    history_id TEXT,
    sync_mode TEXT CHECK (sync_mode IN ('full', 'history')),
    sync_page_token TEXT,
    sync_page_loaded BOOLEAN NOT NULL DEFAULT FALSE,
    sync_target_history_id TEXT,
    pending_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(pending_message_ids) = 'array'),
    status TEXT NOT NULL CHECK (status IN ('connected', 'error')),
    last_synced_at TIMESTAMPTZ,
    last_error_code TEXT,
    last_verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE gmail_oauth_states (
    state_hash CHAR(64) PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    frontend_origin TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX gmail_oauth_states_expiry_idx
    ON gmail_oauth_states (expires_at)
    WHERE consumed_at IS NULL;
