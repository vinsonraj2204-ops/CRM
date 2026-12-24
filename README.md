# ShinecoreX CRM

The existing React/Vite CRM frontend runs independently on port `5173`. Its Express API runs on port `4000` and stores real property, lead, deal, task, calendar-event, conversation, site-visit, and property-reservation data in PostgreSQL.

## Local setup

1. Create a **new, empty PostgreSQL database** for this CRM. Do not point it at another application's database. For example, an administrator can create a dedicated role and database:

   ```sql
   CREATE ROLE shinecorex_app LOGIN PASSWORD 'set-a-private-password';
   CREATE DATABASE shinecorex_crm OWNER shinecorex_app;
   ```

2. Copy `backend\.env.example` to `backend\.env`. Set `DATABASE_URL` to that database, generate private values for `JWT_SECRET` and `CRM_INTEGRATION_TOKEN`, and set the bootstrap admin's registered display name, email, and password. The API does not include credentials; do not commit `.env`.

3. Install and start the API:

   ```powershell
   cd backend
   npm install
   npm run dev
   ```

   Startup runs additive migrations. The bootstrap administrator is created only if the database has no users. No sample properties or leads are seeded.

4. In a separate terminal, install and start the CRM frontend:

   ```powershell
   npm install
   npm run dev -- --port 5173 --strictPort
   ```

   Open `http://localhost:5173` and sign in with the bootstrap admin account, or create an employee account and verify its email with the one-time code. Sign-in keeps the JWT in the current browser session by default; **Remember me** stores it persistently for up to 30 days. Password reset is available from the sign-in page. Google and Microsoft sign-in remain disabled until their OAuth integrations are configured.

5. To connect the Real Estate Agent, use `http://localhost:4000` for its server-side `CRM_API_URL`, and set the same `CRM_INTEGRATION_TOKEN` in both backend `.env` files. Set the Agent frontend's `VITE_CRM_API_URL` to `http://localhost:4000/api`.

6. For inbound email/Telegram conversations, set `AI_AGENT_BASE_URL=http://localhost:8000` in the CRM backend `.env`. Configure `CRM_WEB_URL` to the public CRM frontend URL and `HAVEN_EMAIL_FROM` to a verified sender such as `HAVEN Real Estate <haven@example.com>` for assignment email links and branding. Configure outbound email with either the existing HTTPS `MAIL_WEBHOOK_URL`/`MAIL_WEBHOOK_SECRET` integration or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in the CRM backend environment; local `.env` values are not copied to Render. Use port `465` for implicit TLS or `587` for STARTTLS. Render Free blocks outbound SMTP ports `25`, `465`, and `587`, so SMTP delivery requires a hosting plan/environment that permits outbound SMTP; code changes cannot bypass this restriction. Use a provider-issued SMTP app password where applicable and keep credentials only in the backend environment. Email providers must POST JSON to `/api/webhooks/email` with `X-Email-Webhook-Secret` and the fields `external_update_id`, `message_id`, `from_email`, optional `from_name`/`subject`, and `text`. Use a random `EMAIL_WEBHOOK_SECRET` of at least 32 characters.

   Gmail inbox synchronization uses Gmail API OAuth separately from outbound SMTP delivery. In Google Cloud, enable the Gmail API, create a Web application OAuth client, and add the exact `GMAIL_OAUTH_REDIRECT_URI` as an authorized redirect URI. Configure `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_OAUTH_REDIRECT_URI`, and a private 64-hex-character `GMAIL_CREDENTIAL_ENCRYPTION_KEY` only in the CRM backend `.env`; generate the key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Never put OAuth credentials or refresh tokens in frontend configuration or logs. Once migrations `032_email_and_task_workflows` and `033_gmail_inbox_oauth` are present, an administrator can use **Communication → Email → Connect Gmail** to authorize the company mailbox with the read-only `gmail.readonly` scope. The CRM verifies the mailbox through Gmail API, encrypts the refresh token in PostgreSQL, imports inbox messages, then polls Gmail history every 60 seconds. **Gmail Cloud Pub/Sub push notifications are not configured.** Initial synchronization imports the inbox in bounded batches; select **Sync inbox** again if the UI reports that more messages remain. Imported messages do not trigger AI replies or send email, and outbound delivery remains independent.

   Migration `033_gmail_inbox_oauth` creates the Gmail configuration and one-time OAuth-state tables. Migration `034_telegram_customer_links` creates the expiring, one-use Telegram customer-link token table. Migration `037_telegram_team_site_visit_notifications` adds durable, idempotent Website AI Agent team booking notifications and per-recipient delivery tracking. Migration `038_site_visit_telegram_chat_id` stores the Telegram chat ID on Telegram-created site visits. Migration `042_account_authentication` adds verified employee-account registration, one-time email-code storage, and session-version tracking. Migration `043_site_visit_follow_up_tasks` links follow-up tasks to completed visits and prevents duplicate task creation. The migration runner applies pending migrations at startup; on an existing CRM database, take and verify a PostgreSQL backup before running `npm run db:migrate` or starting the API. Do not start the API to apply migrations if a verified backup is unavailable.

   Migration `045_haven_callback_assignment` stores idempotent HAVEN callback notifications and durable employee/customer email-submission status. Migration `046_callback_confirmation` tracks employee-confirmed callback times and confirmation-email delivery. Migration `047_lead_callback_assignment` stores the CRM lead's assigned employee and assignment timestamp, linking callback-notification assignment to the same lead used by the Leads page. Callback times remain customer preferences until the assigned employee explicitly confirms them; assignment and confirmation messages are added to the same conversation, and outbound email submissions retry with stable idempotency keys and are visible in notification statuses.

   To configure Telegram, set a public HTTPS `TELEGRAM_WEBHOOK_URL` ending in `/api/webhooks/telegram` and a 32-byte hexadecimal `TELEGRAM_CREDENTIAL_ENCRYPTION_KEY`, then open **Settings → Integrations → Telegram Bot** as an admin. Connecting a bot validates its token with Telegram `getMe`, stores the token encrypted, and registers a secret-protected webhook. Environment-managed bots must also set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` in the backend `.env`. On API startup, the Telegram supervisor waits for the local health endpoint, reuses an existing HTTPS ngrok tunnel targeting the CRM API or starts ngrok from its existing local configuration, then checks the callback with Telegram `getWebhookInfo`. If the public URL changed, it registers and verifies the new `/api/webhooks/telegram` URL without dropping pending updates. Startup failures retry with backoff; logs include safe error codes, HTTP status, current URL, and pending-update count, never credentials. The optional `NGROK_EXECUTABLE` and `NGROK_API_URL` variables override the ngrok binary and its local agent API (default `http://127.0.0.1:4040/api/tunnels`). The supervisor stops only the ngrok process it started. Use **Test connection**, **Register webhook**, and **Verify webhook** for separate manual checks; registration subscribes to message and inline-button callback updates and refreshes `setMyCommands`. The endpoint is `POST /api/webhooks/telegram`; it acknowledges deduplicated updates before continuing processing in the background.

   Telegram greetings ask for a name. Existing CRM records are matched by normalized phone, not name alone. When verification is needed, the bot accepts Telegram's **Share my number** contact only when its Telegram user ID matches the sender; a typed name can be verified by sharing the number or entering its last four digits. After three failed verification attempts, the bot withholds CRM information and directs the customer to `/human`. Verified existing customers are linked to their CRM lead without replacing its original acquisition source. A CRM lead's **Send Telegram link** action creates a one-time `t.me/<bot>?start=<token>` link that expires after 24 hours. Run `cd backend; npm run db:report-telegram-links` for a read-only count of customers with phone numbers, Telegram-linked customers, and possible duplicate-phone groups; the report does not merge records.

   Greetings and unrelated messages are handled without property searches; property searches use explicitly supplied, chat-scoped filters and currently available Chennai CRM inventory. Available demo listings are labeled as demo, and other cities are not included in assistant results. Search replies list up to five properties with title, locality, price, bedrooms, type, and ID, then ask a follow-up; location-only searches run without a budget and then ask for one. Generic browse requests return listings without adding a location filter. Locality filters are validated against database locality/city values; filler words and numbered options are not treated as locations. Numbered replies such as `Option 1` show details for the corresponding recent result. Filters reset on `/start`, `reset`, `start over`, after 30 minutes idle, or when a new search begins; budget and other filter values persist only after a successful inventory query. `/properties`, `/search`, `/location`, and `/budget` support browsing and filtering; `/property <ID or code>` requests details. `/book` starts or guides a booking: it uses the selected property, asks the customer to choose from recent results, or shows up to five available listings. `/book <ID or code>` selects a property directly. The booking flow asks for the customer's name before the visit date, then collects date/time, confirms the summary, and reuses a saved/shared phone or asks for one before creating the CRM visit. `/bookings` and `/myvisits` list visits, `/mybookings` shows all bookings for a linked CRM customer or starts name/phone verification, `/visit` shows the next visit, and `/reschedule` or `/cancel <visit reference>` updates an existing visit after confirmation. `/cancel` without a reference clears only the pending chat flow. Global messages such as `book another property`, `change visit`, `start over`, `menu`, and `cancel` are handled before the active booking slot. Site visits appear newest-first on the existing Bookings page with a booking-source badge and refresh automatically every 15 seconds. CRM status/date updates are queued idempotently for customer Telegram notification, and assigned employees receive the existing in-CRM notification. The CRM uses three-second notification polling; Telegram handoffs show a toast, play the notification sound once after browser audio is unlocked, and open the exact conversation channel. Property reservations remain a separate workflow; their existing Telegram confirmation is sent after the reservation status transitions to `Confirmed`.

## Vercel + Render deployment

The repository root is the Vite/React frontend; the Express API is in `backend`. The API uses PostgreSQL through `pg` and the existing numbered SQL migrations. There is no Prisma dependency, schema, or migration history in this project, so deployment must continue using the existing SQL migration runner.

### Vercel frontend

- Root directory: repository root (`.`).
- Install command: `pnpm install --frozen-lockfile` (uses the committed `pnpm-lock.yaml`).
- Build command: `pnpm run build`.
- Output directory: `dist`.
- Set the Vercel build environment variable `VITE_API_URL` to `https://<your-render-service>.onrender.com/api`.
- `vercel.json` sends SPA navigation to `index.html`; the Express API is not deployed on Vercel.
- The frontend root `.env.example` contains only this public API URL setting. Do not put backend secrets in `VITE_*` variables.

### Render API

- Create a Node web service from this repository with root directory `backend`.
- Build command: `npm ci`.
- Start command: `npm start`.
- Health check path: `/api/health` (the existing endpoint checks PostgreSQL with `SELECT 1`).
- `render.yaml` uses the existing PostgreSQL through `DATABASE_URL`; it does not provision or reset a database. Set the existing database's Render-reachable connection URL in the Render dashboard, with SSL required where the provider requires it.
- Render supplies `PORT`; the server binds to `0.0.0.0`.
- Set `CORS_ORIGINS` to the exact Vercel production origin(s), comma-separated, without paths or trailing slashes. Production does not allow the development localhost origins.
- Required private backend variables: `DATABASE_URL`, `JWT_SECRET` (at least 32 characters), `CRM_INTEGRATION_TOKEN` (at least 32 characters), and `CORS_ORIGINS`. `NODE_ENV=production` is set in `render.yaml`.
- Set `TELEGRAM_WEBHOOK_URL` to `https://<your-render-service>.onrender.com/api/webhooks/telegram` when Telegram is enabled. Production registers this public URL directly and does not try to launch a local ngrok tunnel.
- Configure SMTP, email-webhook, Telegram, Gmail OAuth, and Website Agent variables only when those existing integrations are enabled. Render Free blocks outbound SMTP ports `25`, `465`, and `587`; use SMTP-compatible hosting for email. Keep every secret in Render's environment settings.
- Leave `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_DISPLAY_NAME`, and `BOOTSTRAP_ADMIN_PASSWORD` unset for a database that already has an active verified administrator. These variables are only for initial bootstrap on a database with no active verified administrator.

`npm start` runs the existing pending SQL migrations before starting the API. Before the first production start against the existing database, take and verify a PostgreSQL backup and review pending migration files. The migration runner applies numbered SQL files transactionally and records versions; do not run `prisma db push`, reset, or drop the production database. After deployment, verify `https://<your-render-service>.onrender.com/api/health` before testing authenticated CRM workflows.

The checked-in Render manifest uses `sync: false` for private values; enter them in the Render dashboard. Configure `VITE_API_URL` in the Vercel dashboard. The actual Vercel domain and production database credentials are deployment-specific and are intentionally not committed.

## Haven demo inventory

After both backend `.env` files have the same server-side `CRM_INTEGRATION_TOKEN`, set `AI_AGENT_BASE_URL=http://localhost:8000` in the CRM backend and run:

```powershell
cd backend
npm run db:migrate
npm run db:import-haven-demos
```

The importer reads Haven's inventory API and inserts only missing records among the 50 properties marked as Haven demos, using their property codes. Existing property codes are skipped without changing their records. CRM stores inserted records with `is_demo=true` and `demo_source=haven_seed`; the unique property-code index makes reruns safe. The importer writes only to `properties`, not to leads or bookings. Haven's agent inventory endpoint excludes demo-marked CRM copies so the local Haven demos remain visible once and are never presented as live CRM listings.

The cleanup command is intentionally guarded and was not run during the import:

```powershell
npm run db:remove-haven-demos -- --confirm-haven-demo-removal
```

It targets only rows marked as Haven demos from `haven_seed` and refuses removal while leads or site visits reference them.

## Implemented API workflows

- JWT sign-in and active-user verification.
- Authenticated property create, read, update, and archive.
- Authenticated lead creation, update, and search. Haven conversation sync advances a lead to Qualified when both budget and requirements are present, and a scheduled site visit advances it to Site Visit.
- Authenticated deal create, search, update, and stage pipeline. Deals link an open CRM lead to a non-demo CRM property; deal amounts are stored as numeric INR values. Creating or moving a deal updates its lead stage in the same database transaction.
- Authenticated task assignment, employee-scoped task lists, Accept / In Progress / Completed transitions, task notes, and admin-visible employee counts. Assignment attribution and task notes are stored in CRM; task summaries and overdue counts are calculated by PostgreSQL, with the Employee Management view refreshing from the API.
- Authenticated calendar event create, move, and update. Month-range calendar reads combine persisted team events with non-cancelled CRM site visits; calendar event times use `Asia/Kolkata`.
- Authenticated site-visit create, update, assignment, completion, search, and persisted history. Completing an assigned visit creates or advances its open deal to Negotiation and creates one follow-up task in the same transaction. The Bookings page offers **Create reservation** for completed visits linked to CRM properties. The shared Site Visits module stores CRM-linked bookings and local AI Agent bookings with a property snapshot and source ID; local visits do not require or create a CRM property. Site visits remain appointments and never reserve a property. Telegram-created site visits store their chat ID and start in `Pending Assignment`; assigning or reassigning an employee through the existing CRM interface records history, notifies the employee in CRM, and queues a customer Telegram update. Website AI Agent bookings queue a customer Telegram update and a separate team Telegram alert in the booking transaction; dispatch occurs after commit, customer messages go only to a linked chat, and team alerts go only to active CRM admins/employees with linked Telegram accounts. Customer messages omit phone/email, are idempotent, and retry after logged delivery failures. Haven bookings retain `Pending Confirmation` when availability is not verified, and the availability status is visible in the CRM booking details.
- HAVEN AI Agent booking confirmations use a branded HTML/text email after the booking is saved. A CRM confirmation sends a customer Telegram update and submits the confirmation email independently; a Telegram failure does not block email. The customer is told the email was submitted only after SMTP accepts the recipient; email failure does not roll back the booking. Email status and submission time appear in booking details, and an administrator or the assigned employee can retry an unsent/failed confirmation from `POST /api/site-visits/:id/email/resend`. Submitted confirmations are not sent again automatically.
- Customer requests for employee assistance are saved as CRM notifications linked to the site visit and conversation. Each request stores its original creation time and two-minute response deadline; the Notifications page polls for new alerts, displays the persistent SLA countdown, and supports assignment, explicit reassignment, takeover, and conversation handoff. Browser sound preferences are stored per employee/browser and audio must be initialized after an employee interaction; desktop alerts require browser permission.
- Authenticated property reservations are separate from site visits, link CRM leads/properties and optional deals/assignees, track payment and status history, and prevent more than one active reservation per property. Active reservations mark a property Reserved; cancellation or expiry releases it. Expired reservations are processed when reservation data is read or changed.
- Calendar reads include active property reservations on their reservation date. Dashboard counts report site visits and active/confirmed reservations separately; new reservations and confirmations create notifications.
- Agent-only available-property reads, conversation/history synchronization, idempotent source-aware site-visit booking, and booking-scoped customer chat.
- Integration site-visit requests may set `source` to `AI Agent` or `Live chat`; omitted source defaults to `AI Agent`. CRM-created bookings are labeled `Manual`, and Telegram bookings are labeled `Telegram`.
- A database-backed Communication inbox with live-chat replies, employee assignment, takeover/AI handback, and notification records. Employees can compose email through the configured SMTP service to an existing customer/lead or a manually entered address; sent and webhook- or Gmail-received messages appear in Recent Emails with delivery status and sender attribution. Failed manual emails can be retried by their sender or an administrator. Gmail inbox imports use read-only OAuth and incremental history polling; automated booking confirmations retain their separate sender and retry workflow.
- HAVEN phone callback requests are saved as idempotent CRM notifications and assigned through the existing employee workflow. Assignment adds a message to the same customer conversation and queues HAVEN-branded employee/customer emails once requested callback time and recipient details are available; CRM tracks submission status and retries failures. Requested times are explicitly described as preferences until confirmed.
- Configuration-driven email and Telegram inbound webhooks plus SMTP and Bot API replies. External delivery requires SMTP credentials and publicly reachable HTTPS webhooks.
- Exact CORS allowlist for the local CRM and Agent frontends.

The CRM database does not seed sample properties, leads, or deals. Haven's 50 illustrative demo properties can be explicitly imported with the guarded, insert-only command above; existing property codes are skipped, demo records remain marked, are excluded from Haven's live CRM inventory endpoint, and cannot be linked to deals. Google Sheets sync and user invitation/management are not implemented in this backend yet.
