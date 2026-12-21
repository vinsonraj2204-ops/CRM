ALTER TABLE site_visits
    ADD COLUMN availability_status TEXT NOT NULL DEFAULT 'Not Yet Verified'
        CHECK (availability_status IN ('Verified Available', 'Not Yet Verified'));
