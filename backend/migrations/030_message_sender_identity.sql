ALTER TABLE chat_messages
    ADD COLUMN sender_id UUID REFERENCES users(id) ON DELETE RESTRICT;

CREATE INDEX chat_messages_sender_id_idx
    ON chat_messages (sender_id)
    WHERE sender_id IS NOT NULL;
