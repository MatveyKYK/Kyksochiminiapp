# Otiva

Otiva is a Telegram Mini App marketplace prototype for classifieds in Russia.

## Current implementation

- Static Mini App frontend in `index.html`.
- Cloudflare Worker API in `src/worker.js`.
- Cloudflare D1 schema in `migrations/0001_init.sql`.
- Telegram Mini App initData verification for write actions.
- Listings, seller's own listings, favorites, reports and admin moderation endpoints.
- Cash-only, in-person marketplace policy: no platform payments or delivery.
- Seller contact is returned only after an authenticated user explicitly requests it.
- One-time in-person deal confirmation codes and mutual reviews after confirmed deals (API foundation).
- New listings enter `pending` status and must be approved before appearing publicly.
- Admin interface in the profile area loads the pending queue for Telegram IDs listed in `ADMIN_IDS`, with approve/reject actions.
- Local demo mode cannot publish listings; real publication requires the configured Worker API and Telegram authentication.

## Backend deployment (Cloudflare)

The API requires a Cloudflare Worker and D1 database. Cloudflare Workers Builds is connected to the `main` branch, so a new commit triggers a build and deployment. This does not provision D1 resources or configure secrets.

1. Install Wrangler and authenticate:
   ```bash
   npm install -g wrangler
   wrangler login
   ```
2. Create the D1 database:
   ```bash
   wrangler d1 create otiva-db
   ```
3. Copy the returned database UUID into `wrangler.jsonc`, replacing `REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID`.
4. Apply the schema only after checking the database's migration history. If the tables were created manually in the D1 console, reconcile the migration history first; do not blindly run the migrations because `0003_moderation_feedback.sql` adds a column that may already exist.
5. Add secrets (never commit these values):
   ```bash
   wrangler secret put BOT_TOKEN
   wrangler secret put ADMIN_IDS
   ```
   `BOT_TOKEN` is the token of the Telegram bot that owns the Mini App. `ADMIN_IDS` is a comma-separated list of trusted Telegram numeric user IDs.
6. Push a commit to `main` to trigger the connected Cloudflare build, or deploy manually with:
   ```bash
   wrangler deploy
   ```
7. Copy the resulting Worker URL into `api-config.js` as `window.OTIVA_API_BASE`. Commit and push that change. The GitHub Pages frontend will then use the shared API instead of local demo storage.

## API

- `GET /api/health`
- `GET /api/listings?q=&category=&city=&maxPrice=` (approved listings only)
- `POST /api/listings` (Telegram-authenticated; creates pending listing)
- `GET /api/listings/:id/contact` (Telegram-authenticated; returns contact only on explicit request)
- `POST /api/deals` with a listing ID (creates a one-day confirmation code for an in-person deal)
- `POST /api/deals/confirm` with a deal ID and 8-digit code (seller confirms the meeting)
- `POST /api/reviews` with a deal ID, rating and comment (only after confirmed deal; one review per participant)
- `GET /api/listings/:id/reviews` (public seller rating and recent reviews)
- `GET /api/me`
- `GET /api/favorites`
- `PUT /api/favorites` with `{ "listing_id": 123 }`
- `DELETE /api/favorites/:listingId`
- `POST /api/reports` with `{ "listing_id": 123, "reason": "..." }`
- `GET /api/admin/listings` (admin only)
- `POST /api/admin/listings/:id` with `{ "status": "active" | "rejected" | "blocked" }`
- `GET /api/admin/reports` (admin only)
- `POST /api/admin/reports/:id` with `{ "status": "reviewed" | "dismissed" }`

Authenticated requests send Telegram's raw `Telegram.WebApp.initData` in the `X-Telegram-Init-Data` header. The backend validates its HMAC signature and rejects stale auth data.

## Important

This is an MVP foundation, not a production marketplace yet. Before public launch, configure the D1 database, Worker secrets, deploy the API, connect the frontend to its Worker URL, test Telegram authentication and admin access, add image storage (for example Cloudflare R2), rate limiting, abuse controls, moderation reasons and an admin audit log. Never trust `initDataUnsafe` for authentication; the server must validate `initData`.


## Safety and privacy product rules

- Otiva is a classifieds platform for arranging in-person meetings. It does not collect payments, arrange shipping, hold funds or guarantee a transaction.
- Buyer and seller should inspect the item together and exchange cash in person only after inspection.
- Never ask users to send deposits, card transfers, SMS/Telegram login codes, or click payment/collection links.
- No delivery services (including CDEK) are offered or supported by Otiva.
- Telegram is the recommended initial sign-in. A Russian phone-number check should be optional and introduced only with a reputable SMS provider and a clear privacy notice.
- Do not collect passport details or bank-card data for ordinary marketplace accounts.
- Keep phone/contact information private in listing queries and return it only after an authenticated user explicitly taps the contact action.
- Review creation is restricted to participants in a confirmed in-person deal; one review per participant per deal.
- Production launch requires a privacy policy, data-retention/deletion workflow, admin audit log, abuse/rate limiting, backups and legal review of Russian personal-data localization requirements.

## Standalone website authentication (new)

The website now includes a separate email/password registration and login flow. It uses PBKDF2-SHA-256 password hashing and opaque 256-bit bearer session tokens; only token hashes are stored in D1. Telegram Mini App authentication remains supported.

Before testing web registration, apply the SQL in `migrations/0004_web_auth.sql` once in the Cloudflare D1 Console for `otiva-db`. This schema is additive and does not alter the existing Telegram tables. The current first iteration does not yet send email verification or password-reset messages, so it must be treated as a private MVP test, not a public production authentication system. Add verified email, reset flow, login/register rate limiting, and abuse protection before public launch.

The frontend API base remains intentionally unset in `api-config.js` until the new D1 tables are created and the Worker deployment is confirmed.
