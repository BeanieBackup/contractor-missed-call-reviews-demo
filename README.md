# Summit Home Services — Missed-Call Text-Back + Review Booster

An automation for home service contractors — HVAC, plumbing, roofing, and electrical — that texts customers back after a missed call and asks for feedback after a completed job.

It works alongside the [contractor website demo](https://github.com/BeanieBackup/contractor-site-demo) and the [instant lead-response demo](https://github.com/BeanieBackup/contractor-lead-response-demo).

**Demo mode needs no paid accounts, API keys, or runtime dependencies.** All messages are simulated and recorded in the dashboard.

**Summit Home Services and all included customers are fictional.** Sample data uses fictional 555 phone numbers and reserved example email domains.

## Public click-through demo

**[Open the public demo](https://beaniebackup.github.io/contractor-missed-call-reviews-demo/)** — no login, no server, and no real calls, texts, or emails.

The public demo is a static GitHub Pages copy of the same dashboard, message logic, and rating pages. It runs entirely in the visitor's browser, stores changes in `localStorage`, and starts with the fictional Summit Home Services sample data. **Reset demo** restores that starting point.

A prospect can:

1. Open the phone simulator and click **Miss a call** to see the automatic text-back.
2. Reply as the customer, then open the owner's conversation and reply from the dashboard.
3. Mark the job complete and see the simulated review request.
4. Rate the job. **4–5 stars** opens a clearly labeled placeholder review page inside the demo, not a real Google business. **1–3 stars** captures private feedback.
5. View dashboard stats, including missed calls recovered and estimated revenue saved.

Every page is labeled **Demo — fictional business, no real calls or texts**, includes `noindex,nofollow`, and is covered by `robots.txt` disallowing search engines. The real owner dashboard remains password-protected; this public copy needs no password and does not display one.

Build the static demo locally with `npm run build`. The rebuildable output is `dist/`. Set `BASE_PATH` to the site's path when hosting under a subpath; GitHub Actions supplies it automatically. Without `BASE_PATH`, links are relative so the output can be served from any directory.

![Desktop dashboard](screenshots-preview/desktop.png)

<details>
<summary>Conversations, rating page, and mobile views</summary>

![Customer conversation](screenshots-preview/desktop-conversation.png)

![Rating page](screenshots-preview/desktop-rating.png)

<img src="screenshots-preview/mobile.png" alt="Mobile dashboard" width="300">
<img src="screenshots-preview/mobile-conversation.png" alt="Mobile conversation" width="300">
<img src="screenshots-preview/mobile-rating.png" alt="Mobile rating page" width="300">

</details>

## Why contractors pay for it

**Missed calls are lost jobs.** A homeowner with a broken furnace, a leaking pipe, or a power problem often calls the next contractor when nobody answers. The owner's hands are frequently full on a job. An immediate text keeps that homeowner in touch and gives the owner a chance to book the work.

**More reviews bring more calls.** Homeowners comparing contractors look at reviews and ratings. Asking every customer for feedback shortly after finishing a job makes it easier to collect reviews, while unhappy customers get a direct way to tell the owner what went wrong.

Offer this as a one-time setup fee plus a monthly retainer covering hosting, monitoring, message changes, and support. Bill messaging and email costs separately or include an allowance. Pricing depends on your market; any financial benefit is an illustration, not a guarantee.

**Sales pitch:** "I'll set up a phone number that rings your cell first. If you can't answer, the customer gets a text right away, and you can reply from one dashboard. When you finish a job, the customer automatically gets a polite request for feedback. Try calling now and see the whole thing work."

## Features

### Missed-call text-back

- Twilio forwards incoming calls during business hours to the owner's cell phone.
- If the owner doesn't answer within the timeout (20 seconds by default), the line is busy, or the caller hangs up, the customer receives a text with a booking link.
- After-hours calls go straight to text-back.
- Optional call screening asks the owner to press 1, so the owner's personal voicemail is less likely to count as an answered call.
- The owner receives SMS and email notifications for missed calls and incoming texts. Configure or disable these in the environment.
- The dashboard shows each customer's SMS conversation and lets the owner reply.
- Repeat missed calls from the same number within 60 minutes don't send duplicate text-backs.

### Review booster

- Complete a job from the **dashboard**, through an authenticated **webhook**, or by **CSV import**.
- Send a review request by SMS, email, or both, only where that channel's consent was recorded.
- The customer opens a mobile-friendly rating page. **4–5 stars** redirect to the business's Google review link. **1–3 stars** open a private feedback form and notify the owner.
- Send **one reminder** after a configurable number of days (default 3; set to 0 to disable). No reminder is sent after the customer rates the job or replies to the review text.
- Honor SMS opt-outs such as **STOP**, and email unsubscribe links.
- Queue customer messages during **quiet hours** (default 8 PM–8 AM in the business's time zone).

### Dashboard

Password-protected and mobile-friendly. Shows missed calls, recovered calls, conversations, review requests sent, links opened, ratings, private feedback, message delivery status, and estimated revenue saved. Switch between this month and all time. Edit average job value, conversion estimate, reminder timing, and quiet hours under **Settings**.

A missed call counts as **recovered** when the caller replies by text within seven days (excluding opt-out and help keywords), or the owner marks it recovered, for example after the customer books online. Several unanswered calls from the same customer followed by one reply count as one recovery.

Estimated revenue saved = recovered calls × average job value × estimated conversion percentage. The default conversion percentage is 100%, so the result is an upper-bound illustration. This is not actual sales data.

## Run locally

Requires **Node.js 22.13 or newer**. No installation is needed beyond Node itself.

```sh
npm run seed
npm start
```

Open <http://localhost:3001/dashboard>.

- Username: `owner`
- Password: `demo-summit`

These are public, local demo credentials. Set a unique `DASHBOARD_PASSWORD` before making a demo accessible to others.

| Command | Purpose |
| --- | --- |
| `npm start` | Start the server |
| `npm run seed` | Add fictional calls and jobs if the database is empty |
| `npm run seed -- --reset` | Delete demo data and restore the original samples; **stop the server first** |
| `npm run simulate` | Run an end-to-end simulation against the running demo |
| `npm test` | Run automated tests; no real messages are sent |

Storage defaults to SQLite in `data/missed-call-reviews.sqlite`. `STORAGE=json` uses a separate JSON file. Demo and live records are kept separate.

## Use the simulator

### In the browser

Open <http://localhost:3001/simulator>, or select **Demo simulator** in the dashboard.

1. Set **Simulation time** to **During business hours**.
2. Choose **No answer**, **Busy**, **Owner answers**, or **Caller hangs up**, then select **Simulate call**.
3. Send a customer text from the same number and open **Conversations** to reply as the owner.
4. Complete a fictional job and open its rating page.
5. Send `STOP` as a customer text to test opting out, or `START` to opt back in.
6. Select **Run review reminders** to make pending reminders due immediately.

The default simulation time is the actual current time. Use **After hours, before quiet hours** to test an evening call that gets an immediate text, or **Quiet hours** to see messages wait in the queue. Switching back to business hours immediately sends queued messages.

### From the command line

While the server is running:

```sh
# Run a missed call, customer reply, completed job, and high and low ratings
npm run simulate -- demo --time open

# Individual events
npm run simulate -- call 555-555-0180 no-answer
npm run simulate -- call 555-555-0181 busy
npm run simulate -- call 555-555-0182 completed
npm run simulate -- sms 555-555-0180 "Can you fix my leaking faucet?"
npm run simulate -- sms 555-555-0180 STOP
npm run simulate -- job
npm run simulate -- rate 5
npm run simulate -- rate 2
npm run simulate -- reminders

# Change the demo clock behavior
npm run simulate -- time after-hours
npm run simulate -- time quiet
npm run simulate -- time auto
```

The simulator and simulation time settings are disabled in live mode. If you changed the dashboard credentials, make the same values available to the simulator in `.env` or your shell.

## Send completed jobs automatically

### Webhook

Set `WEBHOOK_SECRET` to a long random value, for example one generated with `openssl rand -hex 32`. The webhook is disabled when no secret is configured.

```sh
curl -X POST http://localhost:3001/webhook/jobs \
  -H 'Content-Type: application/json' \
  -H 'X-Webhook-Secret: YOUR-WEBHOOK-SECRET' \
  -d '{
    "id": "job-1001",
    "name": "Alex Morgan",
    "phone": "+15555550191",
    "email": "alex@example.com",
    "service": "Furnace tune-up",
    "channel": "sms",
    "sms_consent": true,
    "email_consent": false
  }'
```

Send only completed jobs. Connect field-service software directly or through an integration tool such as Zapier or Make. `Authorization: Bearer YOUR-WEBHOOK-SECRET` is also accepted, as is a form-encoded body.

- `id` is required. Repeating an existing completed job ID does not send another request.
- `name` and at least one of `phone` or `email` are required.
- `channel` is `sms`, `email`, or `both`. If omitted, the configured default is used, falling back to the available contact when the preferred contact is missing.
- `sms_consent` and `email_consent` must explicitly be true to send on that channel. Otherwise the job is saved and that message is marked skipped.

### CSV import

Open **Jobs & reviews**, download the sample CSV, upload a file or paste its contents, and select **Preview import**. Nothing is sent until you confirm.

```csv
id,name,phone,email,service,channel,sms_consent,email_consent
a1,Alex Morgan,+15555550191,alex@example.com,Furnace tune-up,sms,true,false
a2,Jamie Lee,,jamie@example.com,Drain cleaning,email,false,true
```

Up to 500 rows can be imported at once. Existing job IDs are skipped. If any row is invalid, no rows are imported.

## Connect Twilio

1. Create a Twilio account and buy or bring a US phone number that supports **voice and SMS**. Twilio calls and messages are billed by Twilio.
2. For US local numbers, complete Twilio's **A2P 10DLC** brand and campaign registration before sending automated texts. See the compliance section below.
3. Deploy the app to a public HTTPS address, or use an HTTPS tunnel for local testing.
4. Copy `.env.example` to `.env` and set:

```dotenv
APP_MODE=live
PUBLIC_BASE_URL=https://reviews.client.example
GOOGLE_REVIEW_URL=https://search.google.com/local/writereview?placeid=YOUR_PLACE_ID
BOOKING_URL=https://www.client.example/book
DASHBOARD_PASSWORD=replace-with-a-long-unique-password
WEBHOOK_SECRET=replace-with-a-long-random-secret
OWNER_PHONE=+1XXXXXXXXXX
OWNER_EMAIL=owner@client.example
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_FROM_NUMBER=+1XXXXXXXXXX
RESEND_API_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
EMAIL_FROM=messages@client.example
```

5. In the Twilio Console, open **Phone Numbers → Manage → Active numbers**, select the number, and configure its webhooks with **HTTP POST**:

| Twilio setting | URL |
| --- | --- |
| Voice — A call comes in | `https://YOUR-SERVICE/webhooks/twilio/voice` |
| Voice — Call status changes | `https://YOUR-SERVICE/webhooks/twilio/voice/status` |
| Messaging — A message comes in | `https://YOUR-SERVICE/webhooks/twilio/sms` |

6. If you use a Twilio Messaging Service, configure its incoming-message webhook to the same SMS URL and make sure it sends from `TWILIO_FROM_NUMBER`. Leaving `TWILIO_MESSAGING_SERVICE_SID` empty is the simplest setup.
7. Start or redeploy the service. Call the Twilio number, let it ring, reply to the text, and reply again from the dashboard.
8. Use the Twilio number as the public business number, or configure the client's existing business phone to forward calls to it. Don't configure a loop in which the owner's phone forwards back to the Twilio number. If the existing carrier only forwards missed calls, the business should preferably publish the Twilio number so that this app can distinguish answered calls.

Every live Twilio webhook is checked against `X-Twilio-Signature`. `PUBLIC_BASE_URL` must exactly match the public origin Twilio calls.

If the owner's personal voicemail answers before the timeout, Twilio reports the call as answered. Set `SCREEN_CALLS=true` to require the owner to press 1, or shorten the app's ring timeout.

### Email

- **Resend:** default in live mode. Verify the sending domain, then set `RESEND_API_KEY` and `EMAIL_FROM`.
- **SMTP:** set `EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `EMAIL_FROM`. Port 587 uses STARTTLS; port 465 uses implicit TLS.
- **SMS only:** set `EMAIL_PROVIDER=disabled` and `OWNER_NOTIFICATIONS=sms`.

`OWNER_NOTIFICATIONS` accepts `both`, `sms`, `email`, or `none`. Owner notifications are sent immediately, including during customer quiet hours.

### Add another provider

Register a factory in `src/providers.mjs` before creating the app:

```js
registerProvider("sms", "my-provider", (settings, { fetchImpl, logger }) => ({
  name: "my-provider",
  async send(message) {
    // message contains to, subject, body, audience, and channel.
    return { id: "provider-message-id" };
  },
}));
```

## Deploy to Render

1. Push this repository to GitHub.
2. In Render, choose **New → Blueprint**, select the repository, and apply `render.yaml`.
3. Find the generated `DASHBOARD_PASSWORD` in the service's environment settings. Sign in as `owner` at `https://YOUR-SERVICE.onrender.com/dashboard`.
4. Render supplies `RENDER_EXTERNAL_URL`, which the app uses for links when `PUBLIC_BASE_URL` is empty.

The included Blueprint starts a **free demo** with simulated business hours. Render's free service sleeps when idle, and its filesystem is ephemeral, so data disappears after restarts, redeploys, or sleep. Sample data is recreated when the database is empty. A sleeping or free service can delay incoming calls and queued messages.

For a paying client:

1. Use an always-on paid instance and attach a [persistent disk](https://render.com/docs/disks), for example at `/var/data`.
2. Set `DATA_DIR=/var/data`.
3. Set `APP_MODE=live`, `SEED_DEMO_DATA=false`, and the live settings described above.
4. Run only **one instance**, redeploy, and make a real test call.

### Other hosts and Docker

- **Railway:** deploy from GitHub or the Dockerfile, attach a volume at `/app/data`, and ensure the container user can write to it.
- **Fly.io:** attach a persistent volume at `/app/data`, run one machine, and route the internal port to the configured `PORT` (default 3001).
- **Docker:**

```sh
docker build -t contractor-missed-call-reviews .
docker run --rm -p 3001:3001 -v reviews-data:/app/data \
  -e SEED_DEMO_DATA=true contractor-missed-call-reviews
```

Static hosts and temporary serverless functions aren't a direct target because this app runs a background worker and stores data on disk.

## Rebrand for a client

Edit **`business.config.mjs`** and restart the server:

- Company name, phone, email, website, and booking link.
- Owner details.
- Brand colors.
- Time zone and business hours.
- Ring timeout, repeat-call cooldown, and call screening.
- Default average job value, review channel, reminder delay, and quiet hours.
- SMS and email message templates.

Environment variables override several defaults. Settings saved in the dashboard override the corresponding startup values; use **Restore defaults** to return to startup values.

Run a separate deployment and database for each client.

## Compliance notes

This section is general information, not legal advice. Requirements depend on location and circumstances; check current rules with the relevant providers or a qualified adviser.

- **A2P 10DLC:** Twilio requires registration for most automated messaging from US 10-digit local numbers. Register the client's brand and messaging campaign, describe the actual messages, and wait for approval. Other sender types, such as toll-free numbers, have their own verification requirements.
- **Consent:** Record the customer's permission before sending automated texts or review requests. In the US, the TCPA and other federal and state laws may apply to calls and texts. A customer placing a call does not necessarily consent to every later message. Make sure the business tells customers what messages they will receive.
- **Opt-outs:** Reply `STOP` or another supported opt-out keyword to stop texts. The app cancels that customer's queued texts and blocks dashboard replies. The customer can send `START` to opt back in. SMS and email opt-outs are tracked separately; if a customer asks to stop all contact, record both. Twilio normally sends its own confirmation for standard opt-out, opt-in, and help keywords.
- **Email:** Include an unsubscribe option in commercial emails. The app adds an unsubscribe link and headers to review emails. US CAN-SPAM rules and similar laws elsewhere may impose additional requirements.
- **Quiet hours:** Default quiet hours use the **business's** time zone. Adjust them if customers are in other time zones or local rules are stricter.
- **Reviews:** Google restricts selectively soliciting positive reviews and discouraging negative ones. This app directs 4–5 star ratings to Google and offers 1–3 star ratings a private feedback form. By default, customers who leave a low rating can still open the Google review link. Keep that option available, don't offer rewards for reviews, and check Google's current review policies.
- **Data:** Store only the customer information the business needs, protect the dashboard, use HTTPS, and back up or delete data according to the client's needs.

## Security and limitations

- Live Twilio requests require valid signatures. Job webhooks require a shared secret.
- Dashboard sessions use HttpOnly, SameSite cookies. Mutations require a dashboard request header. Login attempts are rate-limited.
- Customer SMS is limited to `SMS_ALLOWED_PREFIXES` (default `+1`), and a daily customer-message limit reduces unexpected costs.
- Calls are not recorded. MMS attachments are noted in the conversation but aren't stored by this app.
- Calls must reach the Twilio number for this app to handle them.
- "Sent" means the messaging provider accepted the message. Carrier delivery receipts are not collected. Failed messages can be retried from **Message activity**.
- Opening a review link counts as a click. Email security scanners and dashboard previews can also open links and affect this count.
- The app doesn't know whether a customer actually published a review on Google.
- The scheduler runs every 15 seconds and whenever new events arrive. The server must remain running to send queued messages and reminders.
- This is a single-business, single-instance application. Stop the server before seeding or resetting its database.
- Live sending was tested with mocked provider requests; verify with real accounts before handing the service to a client.

## Project structure

```text
business.config.mjs    Client branding, hours, and message templates
src/server.mjs         Server startup
src/app.mjs            HTTP routes, Twilio webhooks, authentication, rating pages
src/service.mjs        Calls, conversations, reviews, reminders, and statistics
src/providers.mjs      Console, Twilio, Resend, and provider registry
src/smtp.mjs           SMTP adapter
src/storage.mjs        SQLite and JSON storage
src/time.mjs           Business hours and quiet-hour calculations
src/csv.mjs            CSV import parser
src/public/            Dashboard, login, and customer-page styles
scripts/               Seed and simulation scripts
tests/                 Automated tests
```

Fonts are DM Sans and DM Serif Display, under the SIL Open Font License 1.1. See [src/public/fonts/LICENSE.txt](src/public/fonts/LICENSE.txt).
