ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications
    ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('new_lead', 'new_conversation', 'site_visit', 'customer_message', 'property_reservation'));

ALTER TABLE notifications
    ADD COLUMN reservation_id UUID REFERENCES property_reservations(id) ON DELETE CASCADE;
