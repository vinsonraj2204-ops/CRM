CREATE TABLE telegram_customer_link_tokens (
    token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    telegram_chat_id TEXT,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (used_at IS NULL OR telegram_chat_id IS NOT NULL)
);

CREATE INDEX telegram_customer_link_tokens_lead_idx
    ON telegram_customer_link_tokens (lead_id, created_at DESC);
