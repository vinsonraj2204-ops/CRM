ALTER TABLE leads
    ALTER COLUMN phone DROP NOT NULL,
    ALTER COLUMN phone_normalized DROP NOT NULL;

ALTER TABLE conversations
    ADD COLUMN assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN subject TEXT NOT NULL DEFAULT '';

ALTER TABLE chat_messages
    ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'sent',
    ADD COLUMN read_at TIMESTAMPTZ,
    ADD COLUMN metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE lead_identities (
    channel TEXT NOT NULL CHECK (channel IN ('live_chat', 'email', 'telegram')),
    external_id TEXT NOT NULL,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (channel, external_id)
);

CREATE INDEX lead_identities_lead_idx ON lead_identities (lead_id);

CREATE TABLE conversation_tokens (
    token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX conversation_tokens_conversation_idx ON conversation_tokens (conversation_id);

CREATE TABLE channel_webhook_updates (
    channel TEXT NOT NULL CHECK (channel IN ('email', 'telegram')),
    external_update_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'processed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 1,
    last_error TEXT,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (channel, external_update_id)
);

CREATE TABLE notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('new_lead', 'new_conversation', 'site_visit', 'customer_message')),
    channel TEXT CHECK (channel IN ('live_chat', 'email', 'telegram')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    lead_id UUID REFERENCES leads(id) ON DELETE CASCADE,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    site_visit_id UUID REFERENCES site_visits(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at TIMESTAMPTZ
);

CREATE INDEX notifications_unread_idx ON notifications (created_at DESC) WHERE read_at IS NULL;

CREATE TABLE email_templates (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX conversations_channel_activity_idx ON conversations (channel, updated_at DESC);
CREATE INDEX chat_messages_unread_idx ON chat_messages (conversation_id, read_at) WHERE role = 'customer';
