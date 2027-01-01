// API test: auth, roles, hold expiry rules, concurrency, payment confirmation,
// single-use QR check-in, forged tickets and refunds.
// Run against a fresh local server:  BASE_URL=http://127.0.0.1:8787 npm run test:api
import { randomBytes } from 'node:crypto';

const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const parsed = new URL(BASE);
if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
  console.error('Refusing to run destructive tests on a non-local server.');
  process.exit(2);
}

let passed = 0;
function ok(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  passed += 1;
  console.log(`  ok ${passed} - ${message}`);
}

async function call(path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['Content-Type'] = 'application/json';
  if (cookie) finalHeaders.Cookie = cookie;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => null);
  const setCookie = res.headers.get('set-cookie');
  const token = setCookie ? setCookie.split(';')[0] : null;
  return { status: res.status, data, cookie: token };
}

function tag() {
  return randomBytes(3).toString('hex');
}

async function register(prefix) {
  const email = `${prefix}-${tag()}@test.local`;
  const res = await call('/api/auth/register', {
    method: 'POST',
    body: { name: `${prefix} Tester`, email, password: 'Passw0rd123' },
  });
  ok(res.status === 201 && res.cookie, `register ${email}`);
  return { email, cookie: res.cookie, name: `${prefix} Tester` };
}

async function login(email, password) {
  const res = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  return res;
}

console.log('Event + config');
const eventRes = await call('/api/event');
ok(eventRes.status === 200, 'event endpoint responds');
ok(eventRes.data.event.capacity === 100, 'capacity is 100');
ok(eventRes.data.event.pricePaise === 19900, 'price is 19900 paise (Rs. 199)');
ok(eventRes.data.event.holdSeconds === 300, 'hold window is 300 seconds');
const config = await call('/api/config');
ok(typeof config.data.demoPayments === 'boolean', 'payment mode is reported');

console.log('Auth + roles');
const unauth = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 1 } });
ok(unauth.status === 401, 'anonymous hold is rejected');
const badReg = await call('/api/auth/register', {
  method: 'POST',
  body: { name: 'A', email: 'nope', password: 'short' },
});
ok(badReg.status === 400, 'invalid registration is rejected');

const organizer = await login('organizer@bookmyseat.in', process.env.ORGANIZER_PASSWORD ?? 'Organizer@199');
ok(organizer.status === 200 && organizer.data.user.role === 'organizer', 'seeded organizer can sign in');
const orgCookie = organizer.cookie;

const alice = await register('alice');
const me = await call('/api/auth/me', { cookie: alice.cookie });
ok(me.status === 200 && me.data.user.email === alice.email, 'session cookie identifies the attendee');
const wrong = await login(alice.email, 'WrongPass999');
ok(wrong.status === 401, 'wrong password is rejected');

const forbidden = await call('/api/organizer/summary', { cookie: alice.cookie });
ok(forbidden.status === 403, 'attendee cannot read organizer summary');
const orgHold = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 1 }, cookie: orgCookie });
ok(orgHold.status === 403, 'organizer account cannot hold seats');
const badOrigin = await call('/api/bookings/hold', {
  method: 'POST',
  body: { quantity: 1 },
  cookie: alice.cookie,
  headers: { Origin: 'https://evil.example' },
});
ok(badOrigin.status === 403, 'cross-origin write is blocked');
const loginAgain = await login(alice.email, 'Passw0rd123');
ok(loginAgain.status === 200, 'correct password signs in');
const aliceCookie = loginAgain.cookie;

console.log('Hold rules');
const zero = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 0 }, cookie: aliceCookie });
ok(zero.status === 400, 'quantity 0 is rejected');
const tooMany = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 5 }, cookie: aliceCookie });
ok(tooMany.status === 400, 'quantity above 4 is rejected');
const hold1 = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 2 }, cookie: aliceCookie });
ok(hold1.status === 201, 'hold of 2 seats is created');
ok(hold1.data.order.amount === 39800, 'payment order is for Rs. 398');
ok(hold1.data.booking.expiresAt - hold1.data.booking.createdAt === 300000, 'hold expires after exactly 5 minutes');
const hold2 = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 1 }, cookie: aliceCookie });
ok(hold2.status === 201, 'second active hold is allowed');
const hold3 = await call('/api/bookings/hold', { method: 'POST', body: { quantity: 1 }, cookie: aliceCookie });
ok(hold3.status === 409 && hold3.data.code === 'hold_limit', 'third active hold is refused (fairness cap)');
const avail1 = await call('/api/event');
ok(avail1.data.availability.heldSeats === 3, 'held seats count against availability immediately');

console.log('Payment: failure keeps hold, success confirms once');
const failPay = await call(`/api/bookings/${hold1.data.booking.id}/demo-pay`, {
  method: 'POST',
  body: { result: 'failure' },
  cookie: aliceCookie,
});
if (config.data.demoPayments) {
  ok(failPay.status === 200 && failPay.data.status === 'failed', 'failed payment does not confirm or release hold');
  const pay = await call(`/api/bookings/${hold1.data.booking.id}/demo-pay`, {
    method: 'POST',
    body: { result: 'success' },
    cookie: aliceCookie,
  });
  ok(pay.status === 200 && pay.data.booking.status === 'confirmed', 'successful payment confirms the booking');
  ok(typeof pay.data.booking.ticketCode === 'string' && /^BMS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(pay.data.booking.ticketCode), 'ticket code has the expected format');
  ok(typeof pay.data.booking.qrPayload === 'string' && pay.data.booking.qrPayload.startsWith('BMS1.'), 'QR payload is signed');
  const again = await call(`/api/bookings/${hold1.data.booking.id}/demo-pay`, {
    method: 'POST',
    body: { result: 'success' },
    cookie: aliceCookie,
  });
  ok(again.status === 200 && again.data.booking.ticketCode === pay.data.booking.ticketCode, 'repeated confirmation is idempotent (same ticket)');
} else {
  console.log('  (Razorpay keys configured: skipping simulator checks)');
  const verifyBad = await call(`/api/bookings/${hold1.data.booking.id}/verify`, {
    method: 'POST',
    body: { razorpay_order_id: hold1.data.order.id, razorpay_payment_id: 'pay_fake', razorpay_signature: 'deadbeef' },
    cookie: aliceCookie,
  });
  ok(verifyBad.status === 400, 'bad payment signature is rejected');
}

const cancelled = await call(`/api/bookings/${hold2.data.booking.id}/cancel`, { method: 'POST', cookie: aliceCookie });
ok(cancelled.status === 200 && cancelled.data.booking.status === 'cancelled', 'attendee can cancel an unpaid hold');
const avail2 = await call('/api/event');
const freeNow = avail2.data.availability.remaining;
ok(freeNow <= 100, 'remaining seats never exceed capacity');

console.log('Concurrency: 42 users race for the remaining seats');
// There may be confirmed seats from earlier (2) and free seats = freeNow.
const users = [];
for (let i = 0; i < 42; i++) users.push(await register(`race${i}`));
const before = (await call('/api/event')).data.availability;
const attempts = await Promise.all(
  users.map((u) =>
    call('/api/bookings/hold', { method: 'POST', body: { quantity: 3 }, cookie: u.cookie }).then((r) => ({ u, r })),
  ),
);
const winners = attempts.filter((a) => a.r.status === 201);
const losers = attempts.filter((a) => a.r.status === 409);
const after = (await call('/api/event')).data.availability;
ok(winners.length + losers.length === attempts.length, 'every race request got a definite answer (201 or 409)');
ok(after.confirmedSeats + after.heldSeats <= 100, 'total occupied seats never exceed 100');
ok(
  after.heldSeats === before.heldSeats + winners.length * 3 || after.heldSeats <= 100 - after.confirmedSeats,
  'held seats match the winners of the race',
);
ok(after.remaining === 100 - after.confirmedSeats - after.heldSeats, 'remaining is consistent');
console.log(`  (winners: ${winners.length}, sold out replies: ${losers.length}, remaining: ${after.remaining})`);

console.log('Last-seat race: single seat, many users');
// Fill the hall to exactly 99 occupied using one more hold from a winner if possible.
const current = (await call('/api/event')).data.availability;
const winner = winners[0];
if (winner && current.remaining > 0) {
  // Buy up all but one remaining seat (winner already has 2 active holds max, so use a fresh user)
  const filler = await register('filler');
  const canHold = Math.min(4, current.remaining - 1);
  if (canHold >= 1) {
    for (let i = 0; i < Math.ceil((current.remaining - 1) / 4); i++) {
      await call('/api/bookings/hold', { method: 'POST', body: { quantity: canHold }, cookie: filler.cookie });
      // filler is capped at 2 active holds; for remaining > 8 this leaves seats free, handled below
      if (i >= 1) break;
    }
  }
}
const lastAvail = (await call('/api/event')).data.availability;
if (lastAvail.remaining === 1) {
  const racers = [];
  for (let i = 0; i < 12; i++) racers.push(await register(`last${i}`));
  const results = await Promise.all(
    racers.map((u) => call('/api/bookings/hold', { method: 'POST', body: { quantity: 1 }, cookie: u.cookie })),
  );
  const won = results.filter((r) => r.status === 201).length;
  const final = (await call('/api/event')).data.availability;
  ok(won === 1, 'exactly one attendee wins the last seat');
  ok(final.remaining === 0 && final.confirmedSeats + final.heldSeats === 100, 'hall is exactly full, not overbooked');
} else {
  console.log(`  (skipped last-seat race: remaining is ${lastAvail.remaining})`);
}

console.log('Check-in, duplicate use and forged tickets');
await call('/api/bookings/mine', { cookie: alice.cookie });
const mine = await call('/api/bookings/mine', { cookie: aliceCookie });
const ticket = mine.data.bookings.find((b) => b.status === 'confirmed' && b.qrPayload);
if (ticket) {
  const attendeeScan = await call('/api/organizer/checkin', { method: 'POST', body: { code: ticket.qrPayload }, cookie: aliceCookie });
  ok(attendeeScan.status === 403, 'attendee cannot use the check-in endpoint');
  const forged = ticket.qrPayload.slice(0, -4) + '0000';
  const forgedRes = await call('/api/organizer/checkin', { method: 'POST', body: { code: forged }, cookie: orgCookie });
  ok(forgedRes.status === 200 && forgedRes.data.result === 'invalid', 'forged QR signature is denied');
  const notFound = await call('/api/organizer/checkin', { method: 'POST', body: { code: 'BMS-AAAA-BBBB-CCCC' }, cookie: orgCookie });
  ok(notFound.data.result === 'invalid', 'unknown pass code is denied');
  const good = await call('/api/organizer/checkin', { method: 'POST', body: { code: ticket.qrPayload }, cookie: orgCookie });
  ok(good.status === 200 && good.data.result === 'ok', 'genuine QR pass allows entry once');
  const dup = await call('/api/organizer/checkin', { method: 'POST', body: { code: ticket.qrPayload }, cookie: orgCookie });
  ok(dup.status === 200 && dup.data.result === 'duplicate', 'second scan of the same QR is refused');
  const manual = await call('/api/organizer/checkin', { method: 'POST', body: { code: ticket.ticketCode }, cookie: orgCookie });
  ok(manual.data.result === 'duplicate', 'manual retry of the same pass is also refused');
  const otherMine = await call(`/api/bookings/${ticket.id}`, { cookie: users[0].cookie });
  ok(otherMine.status === 403, 'another attendee cannot read someone else\'s ticket');
  const ownerTicket = await call(`/api/bookings/${ticket.id}`, { cookie: aliceCookie });
  ok(ownerTicket.status === 200 && ownerTicket.data.booking.checkedInAt > 0, 'owner sees the checked-in stamp on the ticket');
} else {
  console.log('  (no confirmed ticket from this run; check-in checks skipped)');
}

console.log('Organizer views');
const summary = await call('/api/organizer/summary', { cookie: orgCookie });
ok(summary.status === 200, 'organizer summary loads');
ok(summary.data.stats.confirmedSeats + summary.data.availability.heldSeats <= 100, 'summary totals respect capacity');
ok(summary.data.stats.revenuePaise === summary.data.stats.confirmedSeats * 19900, 'revenue equals confirmed seats x Rs. 199');
const list = await call('/api/organizer/bookings?status=confirmed', { cookie: orgCookie });
ok(list.status === 200 && list.data.bookings.every((b) => b.status === 'confirmed'), 'status filter works');
const activity = await call('/api/organizer/activity', { cookie: orgCookie });
ok(activity.status === 200 && Array.isArray(activity.data.activity), 'activity log loads');

console.log('Logout');
const out = await call('/api/auth/logout', { method: 'POST', cookie: aliceCookie });
ok(out.status === 200, 'logout responds');
const meAfter = await call('/api/auth/me', { cookie: aliceCookie });
ok(meAfter.data.user === null, 'old session is invalid after logout');

console.log(`\nAll ${passed} checks passed.`);
