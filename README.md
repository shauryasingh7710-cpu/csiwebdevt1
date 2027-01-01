# BookMySeat

Ticketing for **Encore ’27 — Headline Night**, the CSI Chapter annual fest headline event.

- **Live app:** https://bookmyseat-b4fmg6.freebuff.site
- **Preview build:** https://bookmyseat-b4fmg6-preview.freebuff.site
- **Repository:** https://github.com/shauryasingh7710-cpu/csiwebdevt1

100 seats. ₹199 per seat. A 5-minute hold on every reservation. One single-use QR pass per confirmed booking. No overbooking, no double entry, no silent charge without a ticket.

> **Organizer desk login (seeded):** `organizer@bookmyseat.in` / `Organizer@199`
> Change it with the `ORGANIZER_PASSWORD` (and optional `ORGANIZER_EMAIL`) variable before the first run. Organizer accounts cannot book seats; attendees cannot open the organizer desk.

---

## 1. What it does

| Requirement | How BookMySeat does it |
| --- | --- |
| User authentication with access privileges | Email + password accounts. Passwords hashed with PBKDF2-SHA256 (100,000 iterations, per-user salt). HttpOnly session cookie, sessions stored as SHA-256 token hashes in D1. Two roles: `attendee` and `organizer`. |
| View event details and seat availability | Landing page and booking page show event details and live counts: confirmed, on hold, free. Polls every 6–8 s. |
| Reserve seats and complete payment | Hold 1–4 seats for 5 minutes against the 100-seat limit, then pay ₹199/seat through Razorpay Checkout Test Mode (or the built-in test simulator when no keys are set). |
| Generate and validate digital tickets | Every confirmed booking gets a unique pass code `BMS-XXXX-XXXX-XXXX` and a signed QR payload (`BMS1.<code>.<hmac>`). Organizer desk scans with the camera (jsQR) or types the code. |
| Incomplete / abandoned reservations | Holds expire after exactly 300 s. Expired holds are marked `expired` and their seats return to the pool automatically. Attendees can also cancel a hold early. |
| Organizers monitor transactions and check-ins | Organizer desk: live stats, all bookings and payments with filters/search, activity log of every hold/payment/webhook/check-in/refund, check-in station with duplicate detection, and a refund queue. |
| No overbooking under simultaneous bookings | Capacity is checked inside the same single SQL `INSERT … SELECT … WHERE` that creates the hold. SQLite (D1) serialises writers, so the last seat can only be won once. |
| Payment inconsistencies | Server-side Razorpay signature verification, webhook reconciliation, amount checks, idempotent confirmation, rescue-after-expiry, and a `paid_no_seat` state with organizer-issued refunds. |
| Ticket misuse | QR carries an HMAC signature bound to the ticket code. Check-in is an atomic `UPDATE … WHERE checked_in_at IS NULL`; a second scan is refused and shows the first entry time. |
| Fairness under high demand | Per-account caps: max 4 seats per booking and max 2 active (unpaid) holds. Login and hold endpoints are rate limited. Unpaid seats are recycled every 5 minutes. |

---

## 2. Live demo notes

- The deployed app currently runs the **built-in Razorpay Test Mode simulator** (clearly labelled in the checkout dialog), because no Razorpay keys were provided. It creates a test order, shows a Razorpay-style test sheet, and drives the **same server confirmation path** used by real payments. It is not a mock of the booking logic — only of the external gateway call.
- To switch to **real Razorpay Test Mode**, set these secrets on the hosting (Sites → Secrets) or in `.dev.vars` locally:
  - `RAZORPAY_KEY_ID` = `rzp_test_…`
  - `RAZORPAY_KEY_SECRET`
  - `RAZORPAY_WEBHOOK_SECRET` (optional but recommended)
- Webhook URL to add in the Razorpay Dashboard (Test Mode → Webhooks), subscribed to `payment.captured`, `order.paid`, `payment.failed`:
  `https://bookmyseat-b4fmg6.freebuff.site/api/webhooks/razorpay`
- When keys are present, the booking page loads Razorpay Checkout with the server-created `order_id`, and the handler sends `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature` to `POST /api/bookings/:id/verify`. The server recomputes `HMAC_SHA256(order_id + "|" + payment_id, key_secret)` and only confirms when it matches.

---

## 3. Tech stack and why

| Layer | Choice | Reason |
| --- | --- | --- |
| Frontend | React 19 + Vite + TypeScript | Fast build, small bundle, no framework runtime on the server. Styling is plain CSS (a clean white and blue theme with DM Sans and IBM Plex Mono). |
| API | Hono on a Cloudflare Worker | One small worker module (`dist/worker.js`) serves `/api/*` and falls through to static assets. Web Crypto is available natively for PBKDF2/HMAC/SHA-256. |
| Database | Cloudflare D1 (SQLite) | Single-writer serialised transactions let one guarded SQL statement enforce capacity. No separate cache or lock service to go out of sync. Batches are atomic. |
| Payments | Razorpay Orders API + Checkout + webhook (Test Mode) | Standard Razorpay flow; amount is fixed server-side on the order; verification uses the documented HMAC scheme. |
| QR | `qrcode` (generation), `jsqr` (camera scan) | Client-side QR image generation and in-browser scanning; no image upload or third-party scanner. |
| Hosting | Cloudflare Workers via Freebuff Sites, D1 binding `DB` | Deployed from `deploy.json`; the worker serves the SPA for all non-API routes. |

```
Browser (React SPA)
   │  fetch /api/*  (session cookie)
   ▼
Worker (Hono)
   ├── auth: PBKDF2 password check, hashed session tokens, role guard
   ├── inventory: guarded SQL on D1 (holds, expiry, confirmation, rescue)
   ├── payments: Razorpay Orders API, HMAC verify, webhook
   └── tickets: signed QR payload, atomic single-use check-in
   ▼
D1 (SQLite): users, sessions, events, bookings, payment_orders, audit_log, settings, rate_limits
```

---

## 4. Data model (D1)

- `users` — id, email (unique), name, password_hash, password_salt, role (`attendee` | `organizer`), created_at
- `sessions` — token_hash (PK), user_id, expires_at, created_at
- `events` — single row `encore-27`: name, tagline, description, venue, starts_at, price_paise `19900`, capacity `100`
- `bookings` — id, event_id, user_id, quantity (1–4), amount_paise, status, created_at, expires_at, razorpay_order_id, razorpay_payment_id, ticket_code (unique), confirmed_at, checked_in_at, checked_in_by, refund_status, refund_id, refunded_at, failure_reason
  - statuses: `pending_payment`, `confirmed`, `expired`, `cancelled`, `paid_no_seat`
- `payment_orders` — every Razorpay/demo order ever created for a booking (so webhooks for an old order after “retry payment” still find the booking)
- `audit_log` — every hold, confirmation, rejected signature, webhook event, recovery, refund and check-in
- `settings` — `ticket_secret` (random 32-byte HMAC key generated at first run, stored in the DB so QR signatures survive restarts/deploys)
- `rate_limits` — shared counters for login and hold rate limits

Schema and seeds are created idempotently on the first API request (`CREATE TABLE IF NOT EXISTS`, `INSERT OR IGNORE`).

### How occupied seats are counted

A seat is occupied when the booking is `confirmed`, **or** it is `pending_payment` and `expires_at > now`. Expired holds therefore stop counting immediately, even before the lazy sweeper flips their status.

### The single statement that prevents overbooking

```sql
INSERT INTO bookings (id, event_id, user_id, quantity, amount_paise, status, created_at, expires_at, razorpay_order_id)
SELECT ?, ?, ?, ?, ?, 'pending_payment', ?, ?, ?
WHERE (SELECT capacity FROM events WHERE id = ?) >=
      (SELECT COALESCE(SUM(quantity), 0) FROM bookings WHERE event_id = ? AND
        (status = 'confirmed' OR (status = 'pending_payment' AND expires_at > ?))) + ?
  AND (SELECT COUNT(*) FROM bookings WHERE user_id = ? AND event_id = ?
       AND status = 'pending_payment' AND expires_at > ?) < 2
```

The capacity check and the write are one statement, executed inside one D1 transaction. If `meta.changes !== 1`, the API returns `409` with the honest reason (`sold_out` or `hold_limit`) and the new availability. Two users racing for the last seat produce exactly one row.

### Confirmation, rescue and `paid_no_seat`

After a valid payment the server runs a guarded update:

1. **Fast path** — hold still live (`status = 'pending_payment' AND expires_at > now`): confirm in place. The seat was already counted for the hold.
2. **Rescue path** — payment landed after expiry/cancel: confirm only if a seat is still free, using the same capacity guard (excluding this booking). A paying user who slipped past 5:00 is not punished if the hall still has room.
3. **Otherwise** — the hall is truly full: mark `paid_no_seat` with `refund_status = 'pending'`. No QR is issued. The attendee sees a clear “refund due” message; the organizer sees it in **Refund issues** and issues a full refund (Razorpay Refunds API when keys are set, simulated refund id otherwise). The attendee’s tickets page shows the refund status.

All three paths are idempotent: repeated verify calls, repeated webhooks or a webhook racing the browser handler end with one confirmed booking and one ticket code.

---

## 5. Payment flows

### Real Razorpay Test Mode (keys configured)

1. `POST /api/bookings/hold` creates the booking id, calls `POST https://api.razorpay.com/v1/orders` with `amount = quantity × 19900`, `currency = INR`, `receipt = booking id`, then inserts the hold (guarded) and the `payment_orders` row in one batch.
2. Browser opens Razorpay Checkout with `key`, `order_id`, `amount`, prefill.
3. On success the browser calls `POST /api/bookings/:id/verify`. Server checks the booking belongs to the caller, the order belongs to the booking, and the HMAC signature matches. Only then does it confirm.
4. Razorpay sends webhooks to `POST /api/webhooks/razorpay`. The server verifies `X-Razorpay-Signature` against the raw body, checks the paid amount equals the order amount, ignores duplicate captures on an already-confirmed booking (logged as `duplicate_payment`), and confirms the booking if the browser never came back.

### Built-in test simulator (no keys)

`POST /api/bookings/:id/demo-pay` with `{result: "success" | "failure"}`. It only exists while keys are absent, is attendee-authenticated, refuses after expiry, and calls the exact same `confirmPaid()` function as the real path. “Simulate failed payment” records the failure, takes no money and leaves the hold active so the user can retry before the timer ends.

### Retry and cancel

- `POST /api/bookings/:id/cancel` — attendee cancels an unpaid hold; seats return immediately.
- `POST /api/bookings/:id/reorder` — creates a fresh payment order if the previous attempt failed or the page was reloaded (old orders remain mapped for webhook lookups).

---

## 6. Tickets, QR and gate checks

- Pass code: `BMS-` + 12 characters from a 31-symbol CSPRNG alphabet (no 0/O/1/I ambiguity).
- QR payload: `BMS1.<ticket_code>.<HMAC_SHA256(ticket_secret, ticket_code)>`.
- The QR is rendered client-side only for the ticket owner after confirmation, and can be saved as a PNG.
- Organizer check-in accepts either the scanned QR payload or the typed pass code:
  - QR → signature is verified first. A tampered or hand-made payload is denied as “not genuine” before any database lookup.
  - Lookup → must be `confirmed`; unpaid/expired bookings are denied.
  - Entry → `UPDATE bookings SET checked_in_at = ?, checked_in_by = ? WHERE id = ? AND status = 'confirmed' AND checked_in_at IS NULL`.
  - If that update changes 0 rows, the ticket was already used. The desk shows **ALREADY USED** with the attendee, seat count and the first entry time, and the gate refuses a second entry.
- The organizer can always see the attendee’s name and seat count on a valid scan, so a legitimate attendee whose first scan failed for a technical reason can be handled by the desk.

---

## 7. Setup (local development)

Requirements: Node.js 20+ (tested on Node 26), npm, Git. Wrangler is a dev dependency and uses local SQLite for D1 — no Cloudflare account needed for local work.

```bash
git clone https://github.com/shauryasingh7710-cpu/csiwebdevt1.git
cd csiwebdevt1
npm install
npm run build          # builds dist/client (Vite) and dist/worker.js (esbuild)

# Terminal 1 — worker + built SPA + local D1 on http://127.0.0.1:8787
npm run start:local
```

Open http://127.0.0.1:8787. The database schema and the event/organizer seeds are created on the first API request.

Optional: for frontend hot reload, run `npm run dev` (Vite on http://127.0.0.1:5173, proxies `/api` to port 8787) alongside the worker.

### Environment variables

Copy `.dev.vars.example` to `.dev.vars` (local) or add them as hosting secrets:

| Variable | Purpose |
| --- | --- |
| `RAZORPAY_KEY_ID` | Razorpay Test Mode key id (`rzp_test_…`). When set together with the secret, real Razorpay Checkout and Orders API are used. |
| `RAZORPAY_KEY_SECRET` | Razorpay Test Mode key secret. Used to sign/verify payment signatures. |
| `RAZORPAY_WEBHOOK_SECRET` | Secret configured on the Razorpay webhook. Falls back to the key secret if unset. |
| `ORGANIZER_EMAIL` | Email for the seeded organizer (default `organizer@bookmyseat.in`). |
| `ORGANIZER_PASSWORD` | Password for the seeded organizer (default `Organizer@199`). Only applied when the account is first created. |

### Scripts

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript check for client and worker. |
| `npm run build` | Production build (`dist/client` + `dist/worker.js`). |
| `npm run check` | Typecheck + build. |
| `npm run start:local` | Local worker + assets + local D1 on 127.0.0.1:8787. |
| `npm run dev` | Vite dev server on 127.0.0.1:5173 (proxies `/api`). |
| `npm run test:api` | Runs `scripts/test-api.mjs` against a **local** server. |

### Tests

`npm run test:api` runs 106 checks against a fresh local server (`npm run start:local`, demo mode). It covers auth and roles, cross-origin blocking, quantity/hold caps, failed payment keeping the hold, idempotent confirmation, 42 accounts racing for 96 seats, 12 accounts racing for the last seat (exactly one winner, hall exactly full), forged QR, duplicate check-in, cross-account ticket access, organizer filters/summary, and logout invalidation.

During development the Razorpay signature/webhook paths were also exercised locally with test keys and locally computed HMACs: valid signature confirms, tampered signature is rejected, replayed verify returns the same ticket, wrong-order signature is rejected, webhook with bad signature is refused, `payment.captured` after expiry recovers the booking when a seat is free, duplicate webhook is idempotent, a second capture is flagged, an amount mismatch is ignored, a capture with a full hall becomes `paid_no_seat` with a pending refund, and organizer refund is idempotent.

---

## 8. Deployment

The app is deployed as a Cloudflare Worker with a D1 database bound as `DB`, using `deploy.json`:

```json
{
  "entrypoint": "worker.js",
  "compatibilityDate": "2026-10-01",
  "assetsDirectory": "dist/client",
  "spa": true,
  "modules": [{ "name": "worker.js", "type": "esm", "path": "dist/worker.js" }]
}
```

The worker handles `/api/*` and forwards every other request to the static assets binding. On this repository the deploy was done with Freebuff Sites (D1 storage `DB` added to preview and production environments, `deploy.json` as the manifest).

To enable real Razorpay Test Mode on the live site: add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in Sites → Secrets, then add the webhook URL in the Razorpay Dashboard. No redeploy is needed for secrets.

---

## 9. API overview

| Method & path | Access | Purpose |
| --- | --- | --- |
| `GET /api/event` | public | Event details + live availability |
| `GET /api/config` | public | Payment mode (real keys vs simulator) |
| `POST /api/auth/register` | public | Create attendee account, start session |
| `POST /api/auth/login` | public | Sign in (rate limited) |
| `POST /api/auth/logout` | session | End session |
| `GET /api/auth/me` | session | Current user |
| `GET /api/bookings/mine` | attendee | Own bookings, active holds, QR payload for confirmed tickets |
| `POST /api/bookings/hold` | attendee | Reserve 1–4 seats for 5 minutes |
| `GET /api/bookings/:id` | owner / organizer | Booking details (+ QR payload for owner) |
| `POST /api/bookings/:id/cancel` | owner | Release an unpaid hold |
| `POST /api/bookings/:id/reorder` | owner | New payment order for an unpaid hold |
| `POST /api/bookings/:id/verify` | owner | Verify Razorpay signature and confirm |
| `POST /api/bookings/:id/demo-pay` | owner | Built-in simulator (only when no keys) |
| `POST /api/webhooks/razorpay` | Razorpay signature | Async payment reconciliation |
| `GET /api/organizer/summary` | organizer | Stats, revenue, availability |
| `GET /api/organizer/bookings` | organizer | All bookings, status filter, search |
| `POST /api/organizer/checkin` | organizer | Validate QR/code and mark entry atomically |
| `POST /api/organizer/refund/:id` | organizer | Refund a `paid_no_seat` payment |
| `GET /api/organizer/activity` | organizer | Audit log |

Writes from browsers are rejected when the `Origin` header does not match the host. Error responses are JSON `{ error, code }`.

---

## 10. Edge cases and how they are handled

| Edge case | Behaviour |
| --- | --- |
| Many users submit a hold for the same last seats at once | Single guarded SQL statement + serialised writers. One wins; the rest get `409 sold_out` with the updated count. Never more than 100 occupied. |
| One user tries to hoard seats | Max 4 seats per booking, max 2 active unpaid holds per account, 15 hold requests per 5 minutes, 20 login attempts per IP / 10 per email per 10 minutes. |
| User reserves and never pays | Hold is counted only while `expires_at > now`; at 5:00 the seats free up, the row is marked `expired`, no charge exists. |
| User pays at the exact moment the hold expires | Fast path fails; rescue path confirms if a seat is free. Otherwise `paid_no_seat` + queued refund. Never a silent charge. |
| Razorpay checkout says “success” but the client is lying or replayed | Verify endpoint rejects missing/bad signatures and orders that do not belong to the booking. A confirmation needs a valid HMAC from the key secret. |
| Browser closes before calling verify | `payment.captured` / `order.paid` webhook confirms the booking (same idempotent function). Webhook signature is checked against the raw body. |
| Webhook arrives late or twice | Confirmation is conditional and idempotent: one ticket, same code on repeat. |
| Webhook amount differs from the order | Logged as `webhook_amount_mismatch`; booking is not confirmed. |
| Second payment on an already-confirmed booking | Logged as `duplicate_payment` for the organizer to refund; the booking is not confirmed twice. |
| Retry payment creates a new order id | `payment_orders` keeps every order, so a late webhook for an older order still resolves to the right booking. |
| QR is screenshotted and shared | First scan sets `checked_in_at` atomically. Second scan gets `duplicate` with the first entry time and is refused. |
| QR is edited or forged | Payload signature (HMAC with a random secret stored in `settings`) fails before any database access. |
| Someone types a random pass code | Pass codes are ~59 bits of CSPRNG entropy; lookup finds nothing → denied. |
| Attendee tries to view or pay another person’s booking | Every booking endpoint checks ownership; organizer endpoints require role `organizer`; organizer accounts cannot hold seats. |
| Bookings made after the event start time | Hold endpoint returns `409 booking_closed`; UI disables booking. |
| Event fills while the attendee is on the booking page | Booking page polls availability; if seats run out the reserve button reflects it and the server still enforces the limit. |
| D1/worker cold start or deploy restart | Session cookies are opaque and checked against D1; ticket HMAC secret lives in D1, so QR passes stay valid. |

---

## 11. Known limitations

- There is one headline event, seeded with the given rules (100 seats, ₹199, 5-minute hold). The schema keeps `event_id` so more events can be added later.
- Seats are general admission; there is no per-seat numbering or seat map by choice (the requirement is capacity + fairness).
- The built-in payment simulator is active on the public demo because Razorpay test keys are not stored in this repository. Real Razorpay Test Mode code paths (order creation, checkout, verify, webhook, refunds) are implemented but need your test keys to run against Razorpay’s servers.
- Camera scanning needs HTTPS and camera permission; the organizer desk always allows manual pass-code entry as a fallback.
- No email delivery: the QR pass lives in the app under “My tickets” and can be saved as an image.

---

## 12. Credits

Event content, product design and code for BookMySeat — designed & developed by **Shaurya**.

Visual assets: two event photos live in `public/img/` (hero crowd and main-stage band), icons are inline SVG in `src/components/Icons.tsx`, and the 100-seat hall map in `src/components/SeatMap.tsx` is drawn from the live seat counts.
