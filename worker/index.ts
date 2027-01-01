import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

// ---------------------------------------------------------------------------
// BookMySeat worker — API, auth, seat inventory, Razorpay test mode, tickets.
// Storage: Cloudflare D1 (SQLite). Every seat decision is a single guarded SQL
// statement, so simultaneous requests cannot oversell the 100-seat hall.
// ---------------------------------------------------------------------------

type Role = 'attendee' | 'organizer';

type Env = {
  DB: D1Database;
  ASSETS?: Fetcher;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  ORGANIZER_EMAIL?: string;
  ORGANIZER_PASSWORD?: string;
};

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: Role;
  created_at: number;
};

type BookingRow = {
  id: string;
  event_id: string;
  user_id: string;
  quantity: number;
  amount_paise: number;
  status: string;
  created_at: number;
  expires_at: number;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  ticket_code: string | null;
  confirmed_at: number | null;
  checked_in_at: number | null;
  checked_in_by: string | null;
  refund_status: string | null;
  refund_id: string | null;
  refunded_at: number | null;
  failure_reason: string | null;
};

type EventRow = {
  id: string;
  name: string;
  tagline: string;
  description: string;
  venue: string;
  starts_at: number;
  price_paise: number;
  capacity: number;
};

type AppEnv = { Bindings: Env; Variables: { user: UserRow | null } };

const EVENT_ID = 'encore-27';
const HOLD_MS = 5 * 60 * 1000;
const MAX_QTY = 4;
const MAX_ACTIVE_HOLDS = 2;
const SESSION_DAYS = 7;
const COOKIE = 'bms_session';
const TICKET_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const enc = new TextEncoder();

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomTicketCode(): string {
  const groups: string[] = [];
  for (let g = 0; g < 3; g++) {
    let part = '';
    for (let i = 0; i < 4; i++) {
      const b = new Uint8Array(1);
      crypto.getRandomValues(b);
      part += TICKET_ALPHABET[b[0] % TICKET_ALPHABET.length];
    }
    groups.push(part);
  }
  return `BMS-${groups.join('-')}`;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

async function hashPassword(password: string, saltHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations: 100_000, hash: 'SHA-256' },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function publicUser(u: UserRow) {
  return { id: u.id, name: u.name, email: u.email, role: u.role };
}

// ---------------------------------------------------------------------------
// Schema + seeding
// ---------------------------------------------------------------------------

const DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'attendee' CHECK (role IN ('attendee','organizer')),
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tagline TEXT NOT NULL,
    description TEXT NOT NULL,
    venue TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    price_paise INTEGER NOT NULL,
    capacity INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND ${MAX_QTY}),
    amount_paise INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending_payment','confirmed','expired','cancelled','paid_no_seat')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    razorpay_order_id TEXT,
    razorpay_payment_id TEXT,
    ticket_code TEXT UNIQUE,
    confirmed_at INTEGER,
    checked_in_at INTEGER,
    checked_in_by TEXT,
    refund_status TEXT,
    refund_id TEXT,
    refunded_at INTEGER,
    failure_reason TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bookings_event ON bookings(event_id, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_bookings_order ON bookings(razorpay_order_id)`,
  `CREATE TABLE IF NOT EXISTS payment_orders (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT,
    action TEXT NOT NULL,
    booking_id TEXT,
    detail TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    window_start INTEGER NOT NULL
  )`,
];

let initPromise: Promise<void> | null = null;

async function init(env: Env): Promise<void> {
  const db = env.DB;
  const now = Date.now();
  await db.batch(DDL.map((sql) => db.prepare(sql)));

  await db
    .prepare(
      `INSERT OR IGNORE INTO events (id, name, tagline, description, venue, starts_at, price_paise, capacity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      EVENT_ID,
      'Encore ’27 — Headline Night',
      'The CSI Chapter’s flagship fest night. One stage, one crowd, one hundred seats.',
      'Encore ’27 closes the annual CSI fest with a headline night of live music, stand-up sets and the fest awards. Seating is general admission and limited to 100 seats. Every ticket is tied to one account and one single-use QR pass that is scanned at the gate.',
      'Main Auditorium, CSI Campus',
      Date.parse('2027-02-20T18:30:00+05:30'),
      19900,
      100,
    )
    .run();

  const organizerEmail = (env.ORGANIZER_EMAIL || 'organizer@bookmyseat.in').trim().toLowerCase();
  const existing = await db.prepare('SELECT id FROM users WHERE email = ?').bind(organizerEmail).first();
  if (!existing) {
    const salt = randomHex(16);
    const hash = await hashPassword(env.ORGANIZER_PASSWORD || 'Organizer@199', salt);
    await db
      .prepare(
        `INSERT OR IGNORE INTO users (id, email, name, password_hash, password_salt, role, created_at)
         VALUES (?, ?, ?, ?, ?, 'organizer', ?)`,
      )
      .bind(crypto.randomUUID(), organizerEmail, 'Organizer Desk', hash, salt, now)
      .run();
  }

  await db
    .prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .bind('ticket_secret', randomHex(32))
    .run();
}

async function ready(env: Env): Promise<void> {
  if (!initPromise) {
    initPromise = init(env).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function ticketSecret(env: Env): Promise<string> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
    .bind('ticket_secret')
    .first<{ value: string }>();
  return row?.value ?? 'fallback-secret';
}

async function audit(
  env: Env,
  action: string,
  bookingId: string | null,
  detail: string,
  actor: string | null = null,
): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO audit_log (actor, action, booking_id, detail, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(actor, action, bookingId, detail, Date.now())
    .run();
}

// ---------------------------------------------------------------------------
// Rate limiting (stored in D1 so all isolates share one counter)
// ---------------------------------------------------------------------------

async function overLimit(env: Env, key: string, limit: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const cutoff = now - windowMs;
  await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END`,
  )
    .bind(key, now, cutoff, cutoff, now)
    .run();
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ count: number }>();
  return (row?.count ?? 0) > limit;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

async function createSession(env: Env, userId: string): Promise<string> {
  const token = randomHex(32);
  const now = Date.now();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(await sha256Hex(token), userId, now + SESSION_DAYS * 86400_000, now)
    .run();
  return token;
}

// ---------------------------------------------------------------------------
// Booking / inventory SQL. These strings are the heart of the no-overbooking
// guarantee: capacity is checked inside the same single SQL statement that
// writes the row, and SQLite (D1) serialises writers.
// ---------------------------------------------------------------------------

const OCCUPIED = `(status = 'confirmed' OR (status = 'pending_payment' AND expires_at > ?))`;

const RESERVE_SQL = `
  INSERT INTO bookings
    (id, event_id, user_id, quantity, amount_paise, status, created_at, expires_at, razorpay_order_id)
  SELECT ?, ?, ?, ?, ?, 'pending_payment', ?, ?, ?
  WHERE (SELECT capacity FROM events WHERE id = ?) >=
        (SELECT COALESCE(SUM(quantity), 0) FROM bookings WHERE event_id = ? AND ${OCCUPIED}) + ?
    AND (SELECT COUNT(*) FROM bookings WHERE user_id = ? AND event_id = ?
         AND status = 'pending_payment' AND expires_at > ?) < ${MAX_ACTIVE_HOLDS}`;

const CONFIRM_RESCUE_SQL = `
  UPDATE bookings
  SET status = 'confirmed', confirmed_at = ?, razorpay_payment_id = ?, ticket_code = ?,
      refund_status = NULL, failure_reason = NULL
  WHERE id = ? AND status IN ('pending_payment', 'expired', 'cancelled')
    AND (SELECT COALESCE(SUM(b2.quantity), 0) FROM bookings b2
         WHERE b2.event_id = bookings.event_id AND b2.id != bookings.id
           AND (b2.status = 'confirmed' OR (b2.status = 'pending_payment' AND b2.expires_at > ?))) + bookings.quantity
        <= (SELECT capacity FROM events WHERE id = bookings.event_id)`;

async function sweepExpired(env: Env): Promise<void> {
  await env.DB.prepare(
    `UPDATE bookings SET status = 'expired', failure_reason = 'hold_timeout'
     WHERE status = 'pending_payment' AND expires_at <= ?`,
  )
    .bind(Date.now())
    .run();
}

async function availability(env: Env, event: EventRow) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'confirmed' THEN quantity ELSE 0 END), 0) AS confirmedSeats,
       COALESCE(SUM(CASE WHEN status = 'pending_payment' AND expires_at > ? THEN quantity ELSE 0 END), 0) AS heldSeats,
       COALESCE(SUM(CASE WHEN status = 'pending_payment' AND expires_at > ? THEN 1 ELSE 0 END), 0) AS activeHolds
     FROM bookings WHERE event_id = ?`,
  )
    .bind(now, now, event.id)
    .first<{ confirmedSeats: number; heldSeats: number; activeHolds: number }>();
  const confirmedSeats = row?.confirmedSeats ?? 0;
  const heldSeats = row?.heldSeats ?? 0;
  const remaining = Math.max(0, event.capacity - confirmedSeats - heldSeats);
  return { confirmedSeats, heldSeats, activeHolds: row?.activeHolds ?? 0, remaining };
}

function bookingView(b: BookingRow, extra: { qrPayload?: string | null; user?: { name: string; email: string } } = {}) {
  const view: Record<string, unknown> = {
    id: b.id,
    quantity: b.quantity,
    amountPaise: b.amount_paise,
    status: b.status,
    createdAt: b.created_at,
    expiresAt: b.expires_at,
    razorpayOrderId: b.razorpay_order_id,
    razorpayPaymentId: b.razorpay_payment_id,
    ticketCode: b.ticket_code,
    confirmedAt: b.confirmed_at,
    checkedInAt: b.checked_in_at,
    refundStatus: b.refund_status,
    refundId: b.refund_id,
    refundedAt: b.refunded_at,
    failureReason: b.failure_reason,
  };
  if (extra.qrPayload !== undefined) view.qrPayload = extra.qrPayload;
  if (extra.user) view.user = extra.user;
  return view;
}

async function qrPayloadFor(env: Env, ticketCode: string): Promise<string> {
  const secret = await ticketSecret(env);
  const sig = await hmacHex(secret, ticketCode);
  return `BMS1.${ticketCode}.${sig}`;
}

// ---------------------------------------------------------------------------
// Payment helpers
// ---------------------------------------------------------------------------

function razorpayConfigured(env: Env): boolean {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

async function createPaymentOrder(
  env: Env,
  bookingId: string,
  amountPaise: number,
): Promise<{ id: string; amount: number; currency: string; keyId: string | null; demo: boolean }> {
  if (razorpayConfigured(env)) {
    const auth = btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`);
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: bookingId,
        notes: { booking_id: bookingId, event: EVENT_ID, app: 'BookMySeat' },
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Razorpay order failed: ${res.status} ${text.slice(0, 200)}`);
    }
    const order = (await res.json()) as { id: string; amount: number; currency: string };
    return { id: order.id, amount: order.amount, currency: order.currency, keyId: env.RAZORPAY_KEY_ID!, demo: false };
  }
  return {
    id: `order_demo_${randomHex(9)}`,
    amount: amountPaise,
    currency: 'INR',
    keyId: null,
    demo: true,
  };
}

async function recordOrder(env: Env, orderId: string, bookingId: string, amountPaise: number) {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO payment_orders (id, booking_id, amount_paise, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(orderId, bookingId, amountPaise, Date.now())
    .run();
}

/**
 * Confirms a booking after money has been taken. Idempotent.
 * 1. Fast path: the hold is still live -> confirm in place.
 * 2. Rescue path: the hold expired / was cancelled while the payment was in
 *    flight -> confirm anyway IF a seat is still free (guarded SQL).
 * 3. Otherwise mark paid_no_seat so the organizer can refund; the attendee is
 *    told clearly and is never silently charged without a ticket.
 */
async function confirmPaid(
  env: Env,
  bookingId: string,
  paymentId: string,
): Promise<{ booking: BookingRow; outcome: 'confirmed' | 'paid_no_seat' | 'not_found' }> {
  const now = Date.now();
  const ticketCode = randomTicketCode();
  const booking = await env.DB.prepare('SELECT * FROM bookings WHERE id = ?')
    .bind(bookingId)
    .first<BookingRow>();
  if (!booking) return { booking: booking as unknown as BookingRow, outcome: 'not_found' };
  if (booking.status === 'confirmed') return { booking, outcome: 'confirmed' };

  const fast = await env.DB.prepare(
    `UPDATE bookings SET status = 'confirmed', confirmed_at = ?, razorpay_payment_id = ?,
       ticket_code = ?, refund_status = NULL, failure_reason = NULL
     WHERE id = ? AND status = 'pending_payment' AND expires_at > ?`,
  )
    .bind(now, paymentId, ticketCode, bookingId, now)
    .run();
  if (fast.meta.changes === 1) {
    await audit(env, 'booking_confirmed', bookingId, `payment ${paymentId} qty ${booking.quantity}`);
    return { booking: (await getBooking(env, bookingId))!, outcome: 'confirmed' };
  }

  // Rescue: a seat may still be free after expiry/cancel.
  const rescue = await env.DB.prepare(CONFIRM_RESCUE_SQL)
    .bind(now, paymentId, ticketCode, bookingId, now)
    .run();
  if (rescue.meta.changes === 1) {
    const reason = booking.status === 'expired' ? 'hold expired before payment landed' : `booking was ${booking.status} when payment landed`;
    await audit(env, 'booking_recovered', bookingId, `${reason}; payment ${paymentId}`);
    return { booking: (await getBooking(env, bookingId))!, outcome: 'confirmed' };
  }

  const fresh = await getBooking(env, bookingId);
  if (fresh?.status === 'confirmed') return { booking: fresh, outcome: 'confirmed' };

  await env.DB.prepare(
    `UPDATE bookings SET status = 'paid_no_seat', razorpay_payment_id = ?, refund_status = 'pending',
       failure_reason = 'no_seats_when_payment_landed'
     WHERE id = ? AND status != 'confirmed'`,
  )
    .bind(paymentId, bookingId)
    .run();
  await audit(env, 'paid_no_seat', bookingId, `payment ${paymentId} captured with no seat; refund needed`);
  return { booking: (await getBooking(env, bookingId))!, outcome: 'paid_no_seat' };
}

async function getBooking(env: Env, id: string): Promise<BookingRow | null> {
  return env.DB.prepare('SELECT * FROM bookings WHERE id = ?').bind(id).first<BookingRow>();
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = new Hono<AppEnv>();

app.use('/api/*', async (c, next) => {
  await ready(c.env);
  c.set('user', null);
  const token = getCookie(c, COOKIE);
  if (token) {
    const row = await c.env.DB.prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(await sha256Hex(token), Date.now())
      .first<UserRow>();
    if (row) c.set('user', row);
  }

  // Same-origin check for browser writes (webhooks come from Razorpay).
  const method = c.req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && !c.req.path.startsWith('/api/webhooks/')) {
    const origin = c.req.header('origin');
    if (origin) {
      try {
        if (new URL(origin).host !== new URL(c.req.url).host) {
          return c.json({ error: 'Cross-origin request blocked.', code: 'bad_origin' }, 403);
        }
      } catch {
        return c.json({ error: 'Cross-origin request blocked.', code: 'bad_origin' }, 403);
      }
    }
  }
  await next();
});

app.onError((err, c) => {
  console.error('Unhandled API error', err);
  return c.json({ error: 'Something went wrong on our side. Please try again.', code: 'server_error' }, 500);
});

function requireUser(c: { get: (k: 'user') => UserRow | null }): UserRow | null {
  return c.get('user');
}

// ------------------------------- Public -----------------------------------

app.get('/api/health', (c) => c.json({ ok: true, time: Date.now() }));

app.get('/api/config', (c) => {
  const configured = razorpayConfigured(c.env);
  return c.json({
    demoPayments: !configured,
    razorpayKeyId: configured ? c.env.RAZORPAY_KEY_ID : null,
  });
});

app.get('/api/event', async (c) => {
  await sweepExpired(c.env);
  const event = await c.env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(EVENT_ID).first<EventRow>();
  if (!event) return c.json({ error: 'Event not found.', code: 'not_found' }, 404);
  const avail = await availability(c.env, event);
  return c.json({
    event: {
      id: event.id,
      name: event.name,
      tagline: event.tagline,
      description: event.description,
      venue: event.venue,
      startsAt: event.starts_at,
      pricePaise: event.price_paise,
      capacity: event.capacity,
      holdSeconds: HOLD_MS / 1000,
      maxPerBooking: MAX_QTY,
      maxActiveHolds: MAX_ACTIVE_HOLDS,
    },
    availability: avail,
    serverTime: Date.now(),
  });
});

// ------------------------------- Auth --------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

app.post('/api/auth/register', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | { name?: string; email?: string; password?: string }
    | null;
  if (!body) return c.json({ error: 'Invalid request body.', code: 'bad_request' }, 400);
  const name = (body.name ?? '').trim();
  const email = (body.email ?? '').trim().toLowerCase();
  const password = body.password ?? '';

  if (name.length < 2 || name.length > 60) {
    return c.json({ error: 'Enter your name (2 to 60 characters).', code: 'bad_name' }, 400);
  }
  if (!EMAIL_RE.test(email) || email.length > 120) {
    return c.json({ error: 'Enter a valid email address.', code: 'bad_email' }, 400);
  }
  if (password.length < 8 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return c.json(
      { error: 'Password must be at least 8 characters and include a letter and a number.', code: 'bad_password' },
      400,
    );
  }

  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) {
    return c.json({ error: 'An account with this email already exists. Try signing in.', code: 'email_taken' }, 409);
  }

  const id = crypto.randomUUID();
  const salt = randomHex(16);
  const hash = await hashPassword(password, salt);
  try {
    await c.env.DB.prepare(
      `INSERT INTO users (id, email, name, password_hash, password_salt, role, created_at)
       VALUES (?, ?, ?, ?, ?, 'attendee', ?)`,
    )
      .bind(id, email, name, hash, salt, Date.now())
      .run();
  } catch {
    return c.json({ error: 'An account with this email already exists. Try signing in.', code: 'email_taken' }, 409);
  }

  const token = await createSession(c.env, id);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  });
  return c.json({ user: { id, name, email, role: 'attendee' } }, 201);
});

app.post('/api/auth/login', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { email?: string; password?: string } | null;
  if (!body) return c.json({ error: 'Invalid request body.', code: 'bad_request' }, 400);
  const email = (body.email ?? '').trim().toLowerCase();
  const password = body.password ?? '';
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  if (await overLimit(c.env, `login:${ip}`, 20, 10 * 60 * 1000)) {
    return c.json({ error: 'Too many sign-in attempts. Wait a few minutes and try again.', code: 'rate_limited' }, 429);
  }
  if (await overLimit(c.env, `login-email:${email}`, 10, 10 * 60 * 1000)) {
    return c.json({ error: 'Too many sign-in attempts. Wait a few minutes and try again.', code: 'rate_limited' }, 429);
  }

  const row = await c.env.DB.prepare('SELECT * FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow & { password_hash: string; password_salt: string }>();
  const generic = { error: 'Email or password is incorrect.', code: 'bad_credentials' };
  if (!row) return c.json(generic, 401);
  const hash = await hashPassword(password, row.password_salt);
  if (!safeEqual(hash, row.password_hash)) return c.json(generic, 401);

  const token = await createSession(c.env, row.id);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  });
  return c.json({ user: publicUser(row) });
});

app.post('/api/auth/logout', async (c) => {
  const token = getCookie(c, COOKIE);
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

app.get('/api/auth/me', (c) => {
  const user = requireUser(c);
  return c.json({ user: user ? publicUser(user) : null });
});

// ----------------------------- Bookings ------------------------------------

app.get('/api/bookings/mine', async (c) => {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in to view your bookings.', code: 'unauthorized' }, 401);
  await sweepExpired(c.env);
  const rows = await c.env.DB.prepare(
    'SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
  )
    .bind(user.id)
    .all<BookingRow>();
  const bookings = [];
  for (const b of rows.results) {
    const extra: { qrPayload?: string | null } = {};
    if (b.status === 'confirmed' && b.ticket_code) extra.qrPayload = await qrPayloadFor(c.env, b.ticket_code);
    bookings.push(bookingView(b, extra));
  }
  return c.json({ bookings, serverTime: Date.now() });
});

app.post('/api/bookings/hold', async (c) => {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in to reserve a seat.', code: 'unauthorized' }, 401);
  if (user.role === 'organizer') {
    return c.json({ error: 'Organizer accounts cannot book seats. Use an attendee account.', code: 'organizer_cannot_book' }, 403);
  }
  const body = (await c.req.json().catch(() => null)) as { quantity?: number } | null;
  const quantity = Number(body?.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) {
    return c.json({ error: `Choose between 1 and ${MAX_QTY} seats.`, code: 'bad_quantity' }, 400);
  }

  if (await overLimit(c.env, `hold:${user.id}`, 15, 5 * 60 * 1000)) {
    return c.json({ error: 'You are reserving too often. Wait a minute and try again.', code: 'rate_limited' }, 429);
  }

  await sweepExpired(c.env);
  const event = await c.env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(EVENT_ID).first<EventRow>();
  if (!event) return c.json({ error: 'Event not found.', code: 'not_found' }, 404);
  if (Date.now() > event.starts_at) {
    return c.json({ error: 'Booking is closed for this event.', code: 'booking_closed' }, 409);
  }

  // Reject early when clearly unavailable, so we do not create unused gateway orders.
  const before = await availability(c.env, event);
  if (before.remaining < quantity) {
    const mine = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND event_id = ? AND status = 'pending_payment' AND expires_at > ?`,
    )
      .bind(user.id, EVENT_ID, Date.now())
      .first<{ n: number }>();
    const code = (mine?.n ?? 0) >= MAX_ACTIVE_HOLDS && before.remaining > 0 ? 'hold_limit' : 'sold_out';
    return c.json(
      {
        error:
          code === 'hold_limit'
            ? `You already have ${MAX_ACTIVE_HOLDS} active reservations. Complete or cancel one first.`
            : before.remaining === 0
              ? 'All 100 seats are taken right now. Holds expire every few minutes, so try again soon.'
              : `Only ${before.remaining} seat${before.remaining === 1 ? '' : 's'} left.`,
        code,
        availability: before,
      },
      409,
    );
  }

  const bookingId = crypto.randomUUID();
  const amountPaise = event.price_paise * quantity;
  let order: Awaited<ReturnType<typeof createPaymentOrder>>;
  try {
    order = await createPaymentOrder(c.env, bookingId, amountPaise);
  } catch (err) {
    console.error('Payment order creation failed', err);
    return c.json({ error: 'Could not reach the payment gateway. No seat was held. Try again.', code: 'gateway_error' }, 502);
  }

  const now = Date.now();
  const expiresAt = now + HOLD_MS;
  const results = await c.env.DB.batch([
    c.env.DB.prepare(RESERVE_SQL).bind(
      bookingId, EVENT_ID, user.id, quantity, amountPaise, now, expiresAt, order.id,
      EVENT_ID, EVENT_ID, now, quantity, user.id, EVENT_ID, now,
    ),
    c.env.DB.prepare(
      `INSERT INTO payment_orders (id, booking_id, amount_paise, created_at)
       SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ?)`,
    ).bind(order.id, bookingId, amountPaise, now, bookingId),
  ]);

  if (results[0].meta.changes !== 1) {
    const after = await availability(c.env, event);
    const mine = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND event_id = ? AND status = 'pending_payment' AND expires_at > ?`,
    )
      .bind(user.id, EVENT_ID, Date.now())
      .first<{ n: number }>();
    const isHoldLimit = (mine?.n ?? 0) >= MAX_ACTIVE_HOLDS && after.remaining > 0;
    return c.json(
      {
        error: isHoldLimit
          ? `You already have ${MAX_ACTIVE_HOLDS} active reservations. Complete or cancel one first.`
          : after.remaining === 0
            ? 'Those seats were just taken. All 100 seats are now reserved or held.'
            : `Only ${after.remaining} seat${after.remaining === 1 ? '' : 's'} left. Choose a smaller quantity.`,
        code: isHoldLimit ? 'hold_limit' : 'sold_out',
        availability: after,
      },
      409,
    );
  }

  await audit(c.env, 'hold_created', bookingId, `qty ${quantity} seats held for 5 minutes`, user.id);
  const booking = await getBooking(c.env, bookingId);
  return c.json(
    {
      booking: bookingView(booking!),
      order: { id: order.id, amount: order.amount, currency: order.currency, keyId: order.keyId, demo: order.demo },
      availability: await availability(c.env, event),
    },
    201,
  );
});

app.get('/api/bookings/:id', async (c) => {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in first.', code: 'unauthorized' }, 401);
  const booking = await getBooking(c.env, c.req.param('id'));
  if (!booking) return c.json({ error: 'Booking not found.', code: 'not_found' }, 404);
  if (booking.user_id !== user.id && user.role !== 'organizer') {
    return c.json({ error: 'This booking belongs to another account.', code: 'forbidden' }, 403);
  }
  const extra: { qrPayload?: string | null } = {};
  if (booking.status === 'confirmed' && booking.ticket_code) {
    extra.qrPayload = await qrPayloadFor(c.env, booking.ticket_code);
  }
  return c.json({ booking: bookingView(booking, extra), serverTime: Date.now() });
});

app.post('/api/bookings/:id/cancel', async (c) => {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in first.', code: 'unauthorized' }, 401);
  const booking = await getBooking(c.env, c.req.param('id'));
  if (!booking) return c.json({ error: 'Booking not found.', code: 'not_found' }, 404);
  if (booking.user_id !== user.id) return c.json({ error: 'Not your booking.', code: 'forbidden' }, 403);
  if (booking.status !== 'pending_payment') {
    return c.json({ error: 'Only an unpaid reservation can be cancelled here.', code: 'not_cancellable' }, 409);
  }
  const res = await c.env.DB.prepare(
    `UPDATE bookings SET status = 'cancelled', failure_reason = 'cancelled_by_attendee'
     WHERE id = ? AND status = 'pending_payment'`,
  )
    .bind(booking.id)
    .run();
  if (res.meta.changes === 1) await audit(c.env, 'hold_cancelled', booking.id, 'released by attendee', user.id);
  const fresh = await getBooking(c.env, booking.id);
  return c.json({ booking: bookingView(fresh!) });
});

app.post('/api/bookings/:id/reorder', async (c) => {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in first.', code: 'unauthorized' }, 401);
  const booking = await getBooking(c.env, c.req.param('id'));
  if (!booking) return c.json({ error: 'Booking not found.', code: 'not_found' }, 404);
  if (booking.user_id !== user.id) return c.json({ error: 'Not your booking.', code: 'forbidden' }, 403);
  if (booking.status === 'confirmed') {
    return c.json({ error: 'This booking is already paid.', code: 'already_confirmed' }, 409);
  }
  if (booking.status !== 'pending_payment' || booking.expires_at <= Date.now()) {
    return c.json({ error: 'This hold has expired. Reserve a seat again.', code: 'hold_expired' }, 409);
  }
  let order: Awaited<ReturnType<typeof createPaymentOrder>>;
  try {
    order = await createPaymentOrder(c.env, booking.id, booking.amount_paise);
  } catch (err) {
    console.error('Re-order failed', err);
    return c.json({ error: 'Could not reach the payment gateway. Try again.', code: 'gateway_error' }, 502);
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE bookings SET razorpay_order_id = ? WHERE id = ?').bind(order.id, booking.id),
    c.env.DB.prepare(
      'INSERT OR IGNORE INTO payment_orders (id, booking_id, amount_paise, created_at) VALUES (?, ?, ?, ?)',
    ).bind(order.id, booking.id, booking.amount_paise, Date.now()),
  ]);
  return c.json({ order: { id: order.id, amount: order.amount, currency: order.currency, keyId: order.keyId, demo: order.demo } });
});

// Razorpay Checkout success handler -> server-side signature check.
app.post('/api/bookings/:id/verify', async (c) => {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in first.', code: 'unauthorized' }, 401);
  if (!razorpayConfigured(c.env)) {
    return c.json({ error: 'Razorpay keys are not configured on this server.', code: 'not_configured' }, 503);
  }
  const booking = await getBooking(c.env, c.req.param('id'));
  if (!booking) return c.json({ error: 'Booking not found.', code: 'not_found' }, 404);
  if (booking.user_id !== user.id) return c.json({ error: 'Not your booking.', code: 'forbidden' }, 403);
  if (booking.status === 'confirmed') {
    return c.json({ booking: bookingView(booking), outcome: 'confirmed' });
  }

  const body = (await c.req.json().catch(() => null)) as
    | { razorpay_order_id?: string; razorpay_payment_id?: string; razorpay_signature?: string }
    | null;
  const orderId = body?.razorpay_order_id ?? '';
  const paymentId = body?.razorpay_payment_id ?? '';
  const signature = body?.razorpay_signature ?? '';
  if (!orderId || !paymentId || !signature) {
    return c.json({ error: 'Missing payment details.', code: 'bad_request' }, 400);
  }

  const order = await c.env.DB.prepare('SELECT * FROM payment_orders WHERE id = ? AND booking_id = ?')
    .bind(orderId, booking.id)
    .first<{ id: string; amount_paise: number }>();
  if (!order) {
    await audit(c.env, 'payment_rejected', booking.id, `unknown order ${orderId}`, user.id);
    return c.json({ error: 'This payment does not belong to this booking.', code: 'order_mismatch' }, 400);
  }

  const expected = await hmacHex(envSecret(c.env), `${orderId}|${paymentId}`);
  if (!safeEqual(expected, signature.toLowerCase())) {
    await audit(c.env, 'payment_rejected', booking.id, `bad signature for ${paymentId}`, user.id);
    return c.json({ error: 'Payment signature check failed. Your payment was not accepted.', code: 'invalid_signature' }, 400);
  }

  const result = await confirmPaid(c.env, booking.id, paymentId);
  const qrPayload = result.booking.ticket_code ? await qrPayloadFor(c.env, result.booking.ticket_code) : null;
  const status = result.outcome === 'paid_no_seat' ? 409 : 200;
  return c.json(
    {
      booking: bookingView(result.booking, { qrPayload }),
      outcome: result.outcome,
      ...(result.outcome === 'paid_no_seat'
        ? { error: 'Your payment was captured but every seat was taken. Our team will refund it in full.', code: 'paid_no_seat' }
        : {}),
    },
    status,
  );
});

function envSecret(env: Env): string {
  return env.RAZORPAY_KEY_SECRET || '';
}

// Built-in payment simulator, used only when Razorpay keys are absent.
// It drives the exact same confirmPaid() code path as a real capture.
app.post('/api/bookings/:id/demo-pay', async (c) => {
  if (razorpayConfigured(c.env)) {
    return c.json({ error: 'Demo payments are disabled because Razorpay keys are configured.', code: 'demo_disabled' }, 403);
  }
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in first.', code: 'unauthorized' }, 401);
  const booking = await getBooking(c.env, c.req.param('id'));
  if (!booking) return c.json({ error: 'Booking not found.', code: 'not_found' }, 404);
  if (booking.user_id !== user.id) return c.json({ error: 'Not your booking.', code: 'forbidden' }, 403);
  const body = (await c.req.json().catch(() => null)) as { result?: string } | null;

  if (booking.status === 'confirmed') {
    const qrPayload = booking.ticket_code ? await qrPayloadFor(c.env, booking.ticket_code) : null;
    return c.json({ booking: bookingView(booking, { qrPayload }), outcome: 'confirmed' });
  }
  if (body?.result === 'failure') {
    await audit(c.env, 'payment_failed', booking.id, 'simulated failure at checkout', user.id);
    return c.json({ status: 'failed', booking: bookingView(booking) });
  }
  if (booking.status !== 'pending_payment' || booking.expires_at <= Date.now()) {
    await sweepExpired(c.env);
    return c.json({ error: 'Your 5-minute hold expired, so no payment was taken. Reserve again.', code: 'hold_expired' }, 409);
  }
  const paymentId = `pay_demo_${randomHex(9)}`;
  const result = await confirmPaid(c.env, booking.id, paymentId);
  const qrPayload = result.booking.ticket_code ? await qrPayloadFor(c.env, result.booking.ticket_code) : null;
  const status = result.outcome === 'paid_no_seat' ? 409 : 200;
  return c.json(
    {
      booking: bookingView(result.booking, { qrPayload }),
      outcome: result.outcome,
      ...(result.outcome === 'paid_no_seat'
        ? { error: 'Payment captured but no seat remained. It is queued for a full refund.', code: 'paid_no_seat' }
        : {}),
    },
    status,
  );
});

// ---------------------- Razorpay webhook (async safety net) -----------------

app.post('/api/webhooks/razorpay', async (c) => {
  const secret = c.env.RAZORPAY_WEBHOOK_SECRET || c.env.RAZORPAY_KEY_SECRET;
  if (!secret) return c.json({ error: 'Webhook secret is not configured.', code: 'not_configured' }, 503);
  const raw = await c.req.text();
  const signature = (c.req.header('x-razorpay-signature') ?? '').toLowerCase();
  const expected = await hmacHex(secret, raw);
  if (!safeEqual(expected, signature)) {
    return c.json({ error: 'Invalid webhook signature.', code: 'invalid_signature' }, 401);
  }
  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: 'Invalid JSON.', code: 'bad_request' }, 400);
  }
  const type = String(payload?.event ?? '');
  const payment = payload?.payload?.payment?.entity;
  const orderEntity = payload?.payload?.order?.entity;
  const orderId: string | undefined = payment?.order_id ?? orderEntity?.id;
  const paymentId: string | undefined = payment?.id ?? orderEntity?.payment_id;

  if (type === 'payment.captured' || type === 'order.paid') {
    if (!orderId) return c.json({ received: true, ignored: 'missing_order' });
    const order = await c.env.DB.prepare('SELECT * FROM payment_orders WHERE id = ?')
      .bind(orderId)
      .first<{ id: string; booking_id: string; amount_paise: number }>();
    if (!order) {
      await audit(c.env, 'webhook_unknown_order', null, `${type} for unknown order ${orderId}`);
      return c.json({ received: true, ignored: 'unknown_order' });
    }
    const paidAmount = Number(payment?.amount ?? orderEntity?.amount_paid ?? order.amount_paise);
    if (paidAmount !== order.amount_paise) {
      await audit(c.env, 'webhook_amount_mismatch', order.booking_id, `order ${orderId} expected ${order.amount_paise}, got ${paidAmount}`);
      return c.json({ received: true, ignored: 'amount_mismatch' });
    }
    const booking = await getBooking(c.env, order.booking_id);
    if (!booking) return c.json({ received: true, ignored: 'missing_booking' });
    if (booking.razorpay_payment_id && booking.status === 'confirmed' && booking.razorpay_payment_id !== paymentId) {
      // A second capture for an already-confirmed booking: flag for refund.
      await audit(c.env, 'duplicate_payment', booking.id, `extra payment ${paymentId} on confirmed booking`);
      return c.json({ received: true, flagged: 'duplicate_payment' });
    }
    await confirmPaid(c.env, booking.id, paymentId || `pay_${orderId}`);
    return c.json({ received: true });
  }

  if (type === 'payment.failed') {
    if (orderId) {
      const order = await c.env.DB.prepare('SELECT booking_id FROM payment_orders WHERE id = ?')
        .bind(orderId)
        .first<{ booking_id: string }>();
      if (order) {
        await audit(c.env, 'payment_failed', order.booking_id, `webhook: ${payment?.error_description ?? 'failed'}`, 'razorpay');
      }
    }
    return c.json({ received: true });
  }

  return c.json({ received: true, ignored: type });
});

// ----------------------------- Organizer -----------------------------------

async function requireOrganizer(c: any): Promise<UserRow | Response> {
  const user = requireUser(c);
  if (!user) return c.json({ error: 'Sign in as an organizer.', code: 'unauthorized' }, 401);
  if (user.role !== 'organizer') {
    return c.json({ error: 'Organizer access is required for this action.', code: 'forbidden' }, 403);
  }
  return user;
}

app.get('/api/organizer/summary', async (c) => {
  const user = await requireOrganizer(c);
  if (user instanceof Response) return user;
  await sweepExpired(c.env);
  const event = await c.env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(EVENT_ID).first<EventRow>();
  if (!event) return c.json({ error: 'Event not found.', code: 'not_found' }, 404);
  const avail = await availability(c.env, event);
  const stats = await c.env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'confirmed' THEN amount_paise ELSE 0 END), 0) AS revenuePaise,
       COALESCE(SUM(CASE WHEN status = 'confirmed' AND checked_in_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS checkedIn,
       COALESCE(SUM(CASE WHEN status = 'confirmed' THEN quantity ELSE 0 END), 0) AS confirmedSeats,
       COALESCE(SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END), 0) AS expiredHolds,
       COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelledHolds,
       COALESCE(SUM(CASE WHEN status = 'paid_no_seat' AND COALESCE(refund_status, 'pending') = 'pending' THEN 1 ELSE 0 END), 0) AS refundsPending,
       COALESCE(SUM(CASE WHEN status = 'paid_no_seat' AND refund_status = 'refunded' THEN 1 ELSE 0 END), 0) AS refundsDone,
       COUNT(*) AS totalBookings
     FROM bookings WHERE event_id = ?`,
  )
    .bind(event.id)
    .first<Record<string, number>>();
  return c.json({
    event: {
      id: event.id,
      name: event.name,
      venue: event.venue,
      startsAt: event.starts_at,
      pricePaise: event.price_paise,
      capacity: event.capacity,
    },
    availability: avail,
    stats,
    serverTime: Date.now(),
  });
});

app.get('/api/organizer/bookings', async (c) => {
  const user = await requireOrganizer(c);
  if (user instanceof Response) return user;
  await sweepExpired(c.env);
  const status = c.req.query('status') ?? '';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const allowed = ['pending_payment', 'confirmed', 'expired', 'cancelled', 'paid_no_seat'];
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (status && allowed.includes(status)) {
    clauses.push('b.status = ?');
    params.push(status);
  }
  if (q) {
    clauses.push('(LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(COALESCE(b.ticket_code, \'\')) LIKE ? OR LOWER(b.id) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await c.env.DB.prepare(
    `SELECT b.*, u.name AS user_name, u.email AS user_email
     FROM bookings b JOIN users u ON u.id = b.user_id
     ${where}
     ORDER BY b.created_at DESC LIMIT 300`,
  )
    .bind(...params)
    .all<BookingRow & { user_name: string; user_email: string }>();
  return c.json({
    bookings: rows.results.map((b) =>
      bookingView(b, { user: { name: b.user_name, email: b.user_email } }),
    ),
    serverTime: Date.now(),
  });
});

const CODE_RE = /^BMS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

app.post('/api/organizer/checkin', async (c) => {
  const user = await requireOrganizer(c);
  if (user instanceof Response) return user;
  const body = (await c.req.json().catch(() => null)) as { code?: string } | null;
  const raw = (body?.code ?? '').trim();
  if (!raw) return c.json({ error: 'Enter or scan a ticket code.', code: 'bad_request' }, 400);

  let code = raw;
  let fromQr = false;
  if (raw.startsWith('BMS1.')) {
    fromQr = true;
    const parts = raw.split('.');
    if (parts.length !== 3) return c.json({ result: 'invalid', message: 'This QR code is not a BookMySeat ticket.' });
    code = parts[1];
    const sig = parts[2].toLowerCase();
    const expected = await hmacHex(await ticketSecret(c.env), code);
    if (!safeEqual(expected, sig)) {
      await audit(c.env, 'checkin_forged', null, 'QR signature mismatch', user.id);
      return c.json({ result: 'invalid', message: 'This QR code is not genuine. Entry denied.' });
    }
  } else {
    code = code.toUpperCase();
  }
  if (!CODE_RE.test(code)) {
    return c.json({ result: 'invalid', message: 'Not a valid BookMySeat ticket code.' });
  }

  const booking = await c.env.DB.prepare(
    `SELECT b.*, u.name AS user_name, u.email AS user_email
     FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.ticket_code = ?`,
  )
    .bind(code)
    .first<BookingRow & { user_name: string; user_email: string }>();
  if (!booking) {
    return c.json({ result: 'invalid', message: 'No ticket matches this code.' });
  }
  const attendee = { name: booking.user_name, email: booking.user_email };

  if (booking.status !== 'confirmed') {
    return c.json({
      result: 'not_confirmed',
      message: `This booking is ${booking.status.replace('_', ' ')}. It is not a valid entry pass.`,
      booking: bookingView(booking, { user: attendee }),
    });
  }

  const now = Date.now();
  const upd = await c.env.DB.prepare(
    `UPDATE bookings SET checked_in_at = ?, checked_in_by = ?
     WHERE id = ? AND status = 'confirmed' AND checked_in_at IS NULL`,
  )
    .bind(now, user.id, booking.id)
    .run();

  if (upd.meta.changes === 1) {
    await audit(c.env, 'checkin_ok', booking.id, `ticket ${code}${fromQr ? ' (QR)' : ' (manual)'}`, user.id);
    const fresh = await c.env.DB.prepare('SELECT * FROM bookings WHERE id = ?').bind(booking.id).first<BookingRow>();
    return c.json({
      result: 'ok',
      message: `Entry allowed — ${attendee.name}, ${booking.quantity} seat${booking.quantity === 1 ? '' : 's'}.`,
      booking: bookingView(fresh!, { user: attendee }),
    });
  }

  const fresh = await c.env.DB.prepare('SELECT * FROM bookings WHERE id = ?').bind(booking.id).first<BookingRow>();
  await audit(c.env, 'checkin_duplicate', booking.id, `ticket ${code} already used`, user.id);
  return c.json({
    result: 'duplicate',
    message: `This ticket was already used at ${new Date(fresh!.checked_in_at!).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST. Only one entry is allowed.`,
    booking: bookingView(fresh!, { user: attendee }),
  });
});

app.post('/api/organizer/refund/:id', async (c) => {
  const user = await requireOrganizer(c);
  if (user instanceof Response) return user;
  const booking = await getBooking(c.env, c.req.param('id'));
  if (!booking) return c.json({ error: 'Booking not found.', code: 'not_found' }, 404);
  if (booking.status !== 'paid_no_seat') {
    return c.json({ error: 'Only unmatched payments (paid, no seat) can be refunded here.', code: 'not_refundable' }, 409);
  }
  if (booking.refund_status === 'refunded') {
    return c.json({ booking: bookingView(booking), already: true });
  }
  let refundId = `rfnd_demo_${randomHex(8)}`;
  if (razorpayConfigured(c.env) && booking.razorpay_payment_id) {
    try {
      const auth = btoa(`${c.env.RAZORPAY_KEY_ID}:${c.env.RAZORPAY_KEY_SECRET}`);
      const res = await fetch(`https://api.razorpay.com/v1/payments/${booking.razorpay_payment_id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: booking.amount_paise, notes: { reason: 'No seat available', booking_id: booking.id } }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        await audit(c.env, 'refund_failed', booking.id, `razorpay ${res.status} ${text.slice(0, 160)}`, user.id);
        return c.json({ error: 'Razorpay rejected the refund. Check the payment in your dashboard.', code: 'gateway_error' }, 502);
      }
      const refund = (await res.json()) as { id: string };
      refundId = refund.id;
    } catch (err) {
      console.error('Refund failed', err);
      return c.json({ error: 'Could not reach Razorpay to refund. Try again.', code: 'gateway_error' }, 502);
    }
  }
  await c.env.DB.prepare(
    `UPDATE bookings SET refund_status = 'refunded', refund_id = ?, refunded_at = ? WHERE id = ?`,
  )
    .bind(refundId, Date.now(), booking.id)
    .run();
  await audit(c.env, 'refund_issued', booking.id, `refund ${refundId} for ${booking.amount_paise} paise`, user.id);
  return c.json({ booking: bookingView((await getBooking(c.env, booking.id))!) });
});

app.get('/api/organizer/activity', async (c) => {
  const user = await requireOrganizer(c);
  if (user instanceof Response) return user;
  const rows = await c.env.DB.prepare(
    'SELECT id, actor, action, booking_id, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 120',
  ).all<{ id: number; actor: string | null; action: string; booking_id: string | null; detail: string; created_at: number }>();
  return c.json({
    activity: rows.results.map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      bookingId: r.booking_id,
      detail: r.detail,
      createdAt: r.created_at,
    })),
  });
});

app.all('/api/*', (c) => c.json({ error: 'Not found.', code: 'not_found' }, 404));

// Everything else is the single-page app (static assets + SPA fallback).
app.all('*', (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text('Not found', 404)));

export default app;
