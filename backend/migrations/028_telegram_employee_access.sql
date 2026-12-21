CREATE TABLE telegram_employee_link_tokens (
    token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    telegram_user_id TEXT,
    chat_id TEXT,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((used_at IS NULL AND telegram_user_id IS NULL AND chat_id IS NULL)
        OR (used_at IS NOT NULL AND telegram_user_id IS NOT NULL AND chat_id IS NOT NULL))
);

CREATE INDEX telegram_employee_link_tokens_user_idx
    ON telegram_employee_link_tokens (user_id, created_at DESC);

CREATE TABLE telegram_employee_links (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    telegram_user_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    unlinked_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX telegram_employee_links_user_active_idx
    ON telegram_employee_links (user_id)
    WHERE unlinked_at IS NULL;

CREATE UNIQUE INDEX telegram_employee_links_telegram_user_active_idx
    ON telegram_employee_links (telegram_user_id)
    WHERE unlinked_at IS NULL;

CREATE UNIQUE INDEX telegram_employee_links_chat_active_idx
    ON telegram_employee_links (chat_id)
    WHERE unlinked_at IS NULL;

CREATE TABLE telegram_employee_access_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    telegram_user_id TEXT,
    chat_id TEXT,
    event_type TEXT NOT NULL,
    command TEXT,
    outcome TEXT NOT NULL,
    result_count INTEGER CHECK (result_count IS NULL OR result_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX telegram_employee_access_logs_user_created_idx
    ON telegram_employee_access_logs (user_id, created_at DESC);

CREATE INDEX telegram_employee_access_logs_chat_created_idx
    ON telegram_employee_access_logs (chat_id, created_at DESC);

ALTER TABLE telegram_account_link_tokens
    ALTER COLUMN reservation_id DROP NOT NULL,
    ADD COLUMN site_visit_id UUID REFERENCES site_visits(id) ON DELETE CASCADE,
    ADD CONSTRAINT telegram_account_link_tokens_target_check
        CHECK ((reservation_id IS NOT NULL AND site_visit_id IS NULL)
            OR (reservation_id IS NULL AND site_visit_id IS NOT NULL));

CREATE INDEX telegram_account_link_tokens_site_visit_idx
    ON telegram_account_link_tokens (site_visit_id, created_at DESC);
