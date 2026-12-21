ALTER TABLE users
    ADD COLUMN profile_image_url TEXT;

ALTER TABLE site_visits
    DROP CONSTRAINT site_visits_status_check;

UPDATE site_visits
SET status = 'Pending Confirmation'
WHERE status = 'Pending confirmation';

ALTER TABLE site_visits
    ADD CONSTRAINT site_visits_status_check
        CHECK (status IN ('Pending Confirmation', 'Assigned', 'Confirmed', 'Completed', 'Cancelled', 'Rescheduled'));

INSERT INTO users (id, email, password_hash, display_name, role, is_active, profile_image_url)
VALUES
    ('11111111-1111-4111-8111-111111111111', 'maya.chen@shinecorex.demo', 'disabled-demo-account', 'Maya Chen', 'employee', TRUE, '/employees/maya-chen.svg'),
    ('22222222-2222-4222-8222-222222222222', 'daniel.kim@shinecorex.demo', 'disabled-demo-account', 'Daniel Kim', 'employee', TRUE, '/employees/daniel-kim.svg'),
    ('33333333-3333-4333-8333-333333333333', 'iris.cole@shinecorex.demo', 'disabled-demo-account', 'Iris Cole', 'employee', TRUE, '/employees/iris-cole.svg'),
    ('44444444-4444-4444-8444-444444444444', 'noah.williams@shinecorex.demo', 'disabled-demo-account', 'Noah Williams', 'employee', TRUE, '/employees/noah-williams.svg'),
    ('55555555-5555-4555-8555-555555555555', 'amelia.gray@shinecorex.demo', 'disabled-demo-account', 'Amelia Gray', 'employee', TRUE, '/employees/amelia-gray.svg'),
    ('66666666-6666-4666-8666-666666666666', 'leo.adams@shinecorex.demo', 'disabled-demo-account', 'Leo Adams', 'employee', TRUE, '/employees/leo-adams.svg')
ON CONFLICT (email) DO UPDATE
SET display_name = EXCLUDED.display_name,
    role = 'employee',
    is_active = TRUE,
    profile_image_url = EXCLUDED.profile_image_url;
