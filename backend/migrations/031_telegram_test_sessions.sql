CREATE TABLE telegram_test_sessions (
    id UUID PRIMARY KEY,
    enrollment_token_hash CHAR(64) UNIQUE,
    chat_id_hash CHAR(64),
    bot_username VARCHAR(32) NOT NULL,
    status VARCHAR(16) NOT NULL CHECK (status IN ('pending', 'active', 'expired', 'closed')),
    enrollment_expires_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX telegram_test_sessions_chat_id_hash_idx
    ON telegram_test_sessions (chat_id_hash, created_at DESC)
    WHERE chat_id_hash IS NOT NULL;

CREATE UNIQUE INDEX telegram_test_sessions_one_active_chat_uq
    ON telegram_test_sessions (chat_id_hash)
    WHERE status = 'active' AND chat_id_hash IS NOT NULL;

CREATE INDEX telegram_test_sessions_expiry_idx
    ON telegram_test_sessions (status, expires_at, enrollment_expires_at);

CREATE TABLE telegram_test_updates (
    id BIGSERIAL PRIMARY KEY,
    session_id UUID NOT NULL REFERENCES telegram_test_sessions(id) ON DELETE CASCADE,
    external_update_id TEXT NOT NULL,
    incoming_text TEXT NOT NULL,
    response_text TEXT,
    status VARCHAR(16) NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
    error_code VARCHAR(80),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, external_update_id),
    CHECK (
        (status = 'completed' AND response_text IS NOT NULL AND error_code IS NULL)
        OR (status = 'failed' AND error_code IS NOT NULL)
        OR (status = 'processing' AND response_text IS NULL AND error_code IS NULL)
    )
);

CREATE INDEX telegram_test_updates_history_idx
    ON telegram_test_updates (session_id, created_at, id);
