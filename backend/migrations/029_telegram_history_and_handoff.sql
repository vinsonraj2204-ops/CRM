ALTER TABLE telegram_booking_notifications
    ADD COLUMN is_historical BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO telegram_booking_notifications (
    reservation_id, lead_id, status, is_historical
)
SELECT r.id, r.lead_id, 'not_linked', TRUE
FROM property_reservations r
WHERE r.status = 'Confirmed'
  AND NOT EXISTS (
      SELECT 1
      FROM telegram_booking_notifications n
      WHERE n.reservation_id = r.id
  )
ON CONFLICT (reservation_id) DO NOTHING;

CREATE TABLE conversation_control_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    control_version INTEGER NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'customer_requested_handoff',
        'employee_takeover',
        'returned_to_ai',
        'reassigned'
    )),
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL,
    previous_mode TEXT CHECK (previous_mode IS NULL OR previous_mode IN ('ai', 'human')),
    new_mode TEXT NOT NULL CHECK (new_mode IN ('ai', 'human')),
    previous_assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    previous_assignee_name TEXT,
    assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    assignee_name TEXT,
    message_id BIGINT REFERENCES chat_messages(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX conversation_control_events_history_idx
    ON conversation_control_events (conversation_id, created_at, id);

CREATE INDEX conversation_control_events_message_idx
    ON conversation_control_events (message_id)
    WHERE message_id IS NOT NULL;
