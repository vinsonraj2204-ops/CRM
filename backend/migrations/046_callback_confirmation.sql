ALTER TABLE notifications
    ADD COLUMN callback_confirmed_at TIMESTAMPTZ;

ALTER TABLE callback_assignment_email_deliveries
    DROP CONSTRAINT callback_assignment_email_deliveries_recipient_type_check,
    ADD CONSTRAINT callback_assignment_email_deliveries_recipient_type_check
        CHECK (recipient_type IN ('employee', 'customer', 'customer_confirmation'));
