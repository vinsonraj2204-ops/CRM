ALTER TABLE telegram_site_visit_notifications
    DROP CONSTRAINT telegram_site_visit_notifications_event_type_check;

ALTER TABLE telegram_site_visit_notifications
    ADD CONSTRAINT telegram_site_visit_notifications_event_type_check
        CHECK (event_type IN (
            'request_received', 'confirmed', 'rescheduled', 'cancelled',
            'assigned', 'reassigned', 'unassigned', 'completed'
        ));
