DROP INDEX IF EXISTS notifications_customer_assistance_conversation_idx;
DROP INDEX IF EXISTS notifications_customer_assistance_site_visit_idx;

CREATE UNIQUE INDEX notifications_active_customer_assistance_conversation_idx
    ON notifications (conversation_id)
    WHERE kind = 'customer_assistance'
      AND acknowledged_at IS NULL
      AND response_status IS DISTINCT FROM 'Resolved';

CREATE UNIQUE INDEX notifications_active_customer_assistance_site_visit_idx
    ON notifications (site_visit_id)
    WHERE kind = 'customer_assistance'
      AND acknowledged_at IS NULL
      AND response_status IS DISTINCT FROM 'Resolved';
