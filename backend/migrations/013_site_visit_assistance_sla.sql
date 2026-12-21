ALTER TABLE notifications
    DROP CONSTRAINT notifications_kind_check,
    ADD CONSTRAINT notifications_kind_check
        CHECK (kind IN ('new_lead', 'new_conversation', 'site_visit', 'customer_message', 'property_reservation', 'customer_assistance')),
    ADD COLUMN additional_question TEXT NOT NULL DEFAULT '',
    ADD COLUMN response_deadline_at TIMESTAMPTZ,
    ADD COLUMN assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN response_status TEXT
        CHECK (response_status IS NULL OR response_status IN ('Pending', 'Assigned', 'Responded', 'Overdue', 'Resolved')),
    ADD COLUMN first_response_at TIMESTAMPTZ,
    ADD COLUMN sla_met BOOLEAN,
    ADD CONSTRAINT customer_assistance_deadline_check
        CHECK (kind <> 'customer_assistance' OR response_deadline_at IS NOT NULL);

CREATE UNIQUE INDEX notifications_customer_assistance_site_visit_idx
    ON notifications (site_visit_id)
    WHERE kind = 'customer_assistance';

ALTER TABLE site_visits
    ADD COLUMN email_status TEXT NOT NULL DEFAULT 'Not submitted'
        CHECK (email_status IN ('Not submitted', 'Submitting', 'Submitted', 'Failed', 'Not configured')),
    ADD COLUMN email_submitted_at TIMESTAMPTZ;
