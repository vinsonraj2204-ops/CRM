ALTER TABLE notifications
    ADD COLUMN viewed_at TIMESTAMPTZ,
    ADD COLUMN acknowledged_at TIMESTAMPTZ;

UPDATE notifications
SET acknowledged_at = COALESCE(read_at, first_response_at, created_at)
WHERE read_at IS NOT NULL
   OR first_response_at IS NOT NULL
   OR response_status IN ('Responded', 'Resolved');

CREATE INDEX notifications_pending_acknowledgement_idx
    ON notifications (created_at DESC)
    WHERE acknowledged_at IS NULL;
