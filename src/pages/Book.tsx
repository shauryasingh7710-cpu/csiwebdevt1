import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, errorMessage } from '../api';
import type { Availability, Booking, EventResponse, Order } from '../types';
import { fmtDateTime, inr, statusLabel } from '../format';
import { Eyebrow, HoldCountdown, Notice, Spinner, useApp } from '../ui';

declare global {
  interface Window {
    Razorpay?: any;
  }
}

function loadRazorpay(): Promise<any> {
  return new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve(window.Razorpay);
    const existing = document.querySelector<HTMLScriptElement>('script[data-razorpay]');
    if (existing) {
      existing.addEventListener('load', () => resolve(window.Razorpay));
      existing.addEventListener('error', () => reject(new Error('Could not load Razorpay Checkout.')));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.dataset.razorpay = 'true';
    script.onload = () => resolve(window.Razorpay);
    script.onerror = () => reject(new Error('Could not load Razorpay Checkout. Check your connection.'));
    document.body.appendChild(script);
  });
}

type DemoModalState = { booking: Booking; order: Order };

export default function BookPage() {
  const { user, authReady, navigate } = useApp();
  const [event, setEvent] = useState<EventResponse['event'] | null>(null);
  const [avail, setAvail] = useState<Availability | null>(null);
  const [offset, setOffset] = useState(0);
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [orders, setOrders] = useState<Record<string, Order>>({});
  const [demoModal, setDemoModal] = useState<DemoModalState | null>(null);
  const [paidBooking, setPaidBooking] = useState<Booking | null>(null);

  const reload = useCallback(async () => {
    try {
      const [ev, mine] = await Promise.all([
        api<EventResponse>('/event'),
        api<{ bookings: Booking[]; serverTime: number }>('/bookings/mine'),
      ]);
      setEvent(ev.event);
      setAvail(ev.availability);
      setBookings(mine.bookings);
      setOffset(mine.serverTime - Date.now());
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      navigate('/login?next=/book');
      return;
    }
    if (user.role === 'organizer') return;
    let alive = true;
    reload().finally(() => {
      if (alive) setLoading(false);
    });
    const timer = window.setInterval(() => {
      if (alive) void reload();
    }, 8000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [authReady, user, navigate, reload]);

  const activeHold = bookings?.find(
    (b) => b.status === 'pending_payment' && b.expiresAt + offset > Date.now(),
  );

  const reserve = async () => {
    setBusy(true);
    setError(null);
    setPayError(null);
    setNotice(null);
    try {
      const res = await api<{ booking: Booking; order: Order; availability: Availability }>('/bookings/hold', {
        method: 'POST',
        body: { quantity: qty },
      });
      setOrders((prev) => ({ ...prev, [res.booking.id]: res.order }));
      setAvail(res.availability);
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.data?.availability) setAvail(err.data.availability);
      setError(errorMessage(err));
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const verifyPayment = async (
    bookingId: string,
    payload: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
  ) => {
    setBusy(true);
    setPayError(null);
    try {
      const res = await api<{ booking: Booking; outcome: string }>(`/bookings/${bookingId}/verify`, {
        method: 'POST',
        body: payload,
      });
      setDemoModal(null);
      setPaidBooking(res.booking);
      await reload();
    } catch (err) {
      setDemoModal(null);
      if (err instanceof ApiError && err.code === 'paid_no_seat' && err.data?.booking) {
        setPaidBooking(err.data.booking);
      } else {
        setPayError(errorMessage(err));
      }
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const openRazorpay = async (booking: Booking, order: Order) => {
    try {
      const Razorpay = await loadRazorpay();
      const rzp = new Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        order_id: order.id,
        name: 'BookMySeat',
        description: `Encore ’27 — ${booking.quantity} seat${booking.quantity === 1 ? '' : 's'}`,
        prefill: { name: user?.name ?? '', email: user?.email ?? '' },
        notes: { booking_id: booking.id },
        theme: { color: '#d6432b' },
        modal: {
          ondismiss: () => {
            setNotice('Payment window closed. Your seat is still held until the countdown ends.');
          },
        },
        handler: (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          void verifyPayment(booking.id, response);
        },
      });
      rzp.on('payment.failed', (resp: any) => {
        setPayError(
          resp?.error?.description || 'The payment failed. No money was taken — try again before the hold expires.',
        );
      });
      rzp.open();
    } catch (err) {
      setPayError(errorMessage(err));
    }
  };

  const pay = async (booking: Booking) => {
    setBusy(true);
    setPayError(null);
    setNotice(null);
    try {
      let order = orders[booking.id];
      if (!order) {
        const res = await api<{ order: Order }>(`/bookings/${booking.id}/reorder`, { method: 'POST' });
        order = res.order;
        setOrders((prev) => ({ ...prev, [booking.id]: order! }));
      }
      if (order.demo) {
        setDemoModal({ booking, order });
      } else {
        await openRazorpay(booking, order);
      }
    } catch (err) {
      setPayError(errorMessage(err));
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const demoPay = async (bookingId: string, result: 'success' | 'failure') => {
    setBusy(true);
    setPayError(null);
    try {
      if (result === 'failure') {
        await api(`/bookings/${bookingId}/demo-pay`, { method: 'POST', body: { result: 'failure' } });
        setDemoModal(null);
        setPayError('Payment failed at the gateway (simulated). No money was taken — you can try again while the hold lasts.');
        return;
      }
      const res = await api<{ booking: Booking; outcome: string }>(`/bookings/${bookingId}/demo-pay`, {
        method: 'POST',
        body: { result: 'success' },
      });
      setDemoModal(null);
      setPaidBooking(res.booking);
      await reload();
    } catch (err) {
      setDemoModal(null);
      if (err instanceof ApiError && err.code === 'paid_no_seat' && err.data?.booking) {
        setPaidBooking(err.data.booking);
      } else {
        setPayError(errorMessage(err));
      }
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const cancelHold = async (bookingId: string) => {
    setBusy(true);
    setPayError(null);
    try {
      await api(`/bookings/${bookingId}/cancel`, { method: 'POST' });
      setNotice('Hold cancelled. Those seats are back in the pool.');
      await reload();
    } catch (err) {
      setPayError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExpire = useCallback(() => {
    setNotice('Your 5-minute hold expired. The seats were released automatically.');
    void reload();
  }, [reload]);

  if (!authReady) {
    return (
      <div className="page narrow">
        <Spinner label="Checking your session…" />
      </div>
    );
  }
  if (!user) return null;
  if (user.role === 'organizer') {
    return (
      <div className="page narrow">
        <Notice kind="warn">Organizer accounts cannot book seats. Sign in with an attendee account to book.</Notice>
        <button className="btn btn-ink" onClick={() => navigate('/organizer')}>
          Go to organizer desk
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <div className="page narrow">
        <Spinner label="Loading seat availability…" />
      </div>
    );
  }

  if (paidBooking) {
    const refundDue = paidBooking.status === 'paid_no_seat';
    return (
      <div className="page narrow">
        <div className={`outcome-card ${refundDue ? 'outcome-warn' : 'outcome-ok'}`}>
          <span className="outcome-tag">{refundDue ? 'Payment captured · no seat' : 'Payment confirmed'}</span>
          <h1 className="display-lg">{refundDue ? 'The hall filled up.' : 'You’re in.'}</h1>
          {refundDue ? (
            <>
              <p className="lede">
                Your payment of {inr(paidBooking.amountPaise)} arrived after every seat was taken or held. You will
                not lose money: the booking is marked <strong>refund due</strong> and the organizer issues a full
                refund.
              </p>
              <p className="booking-meta">
                Booking <strong className="mono">{paidBooking.id.slice(0, 8)}</strong> · payment{' '}
                <strong className="mono">{paidBooking.razorpayPaymentId ?? '—'}</strong> · refund:{' '}
                <strong>{paidBooking.refundStatus === 'refunded' ? 'done' : 'queued'}</strong>
              </p>
              <button className="btn btn-ink" onClick={() => navigate('/tickets')}>
                Check refund status
              </button>
            </>
          ) : (
            <>
              <p className="lede">
                {paidBooking.quantity} seat{paidBooking.quantity === 1 ? '' : 's'} · {inr(paidBooking.amountPaise)} paid.
                Your QR pass is ready. Show it at the gate — it works once.
              </p>
              <p className="booking-meta">
                Pass code <strong className="mono">{paidBooking.ticketCode}</strong>
              </p>
              <div className="outcome-actions">
                <button className="btn btn-red" onClick={() => navigate(`/tickets/${paidBooking.id}`)}>
                  Open QR ticket
                </button>
                <button className="btn btn-ghost" onClick={() => navigate('/tickets')}>
                  My tickets
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const closed = event ? Date.now() > event.startsAt : false;
  const remaining = avail?.remaining ?? 0;
  const confirmedPct = avail && event ? (avail.confirmedSeats / event.capacity) * 100 : 0;
  const heldPct = avail && event ? (avail.heldSeats / event.capacity) * 100 : 0;
  const maxQty = event?.maxPerBooking ?? 4;
  const price = event?.pricePaise ?? 19900;
  const total = price * qty;
  const canReserve = !closed && !busy && !activeHold && remaining >= qty;

  return (
    <div className="page">
      <div className="container">
        <div className="page-head">
          <div>
            <Eyebrow>Booking · Encore ’27</Eyebrow>
            <h1 className="display-lg">Reserve your seat</h1>
            <p className="lede">
              {event ? `${event.name} · ${fmtDateTime(event.startsAt)} · ${event.venue}` : ''}
            </p>
          </div>
        </div>

        <div className="book-grid">
          <div className="book-main">
            {notice && <Notice kind="warn">{notice}</Notice>}
            {error && <Notice kind="error">{error}</Notice>}
            {payError && <Notice kind="error">{payError}</Notice>}

            {activeHold ? (
              <section className="pay-card" aria-label="Active reservation">
                <div className="pay-card-top">
                  <div>
                    <p className="pay-eyebrow">Seats held for you</p>
                    <p className="pay-qty">
                      {activeHold.quantity} seat{activeHold.quantity === 1 ? '' : 's'} · {inr(activeHold.amountPaise)}
                    </p>
                  </div>
                  <div className="pay-timer">
                    <span className="pay-timer-label">Time left to pay</span>
                    <HoldCountdown expiresAt={activeHold.expiresAt} offset={offset} onExpire={handleExpire} />
                  </div>
                </div>
                <div className="pay-meter">
                  <span style={{ width: `${Math.max(0, Math.min(100, ((activeHold.expiresAt - Date.now() - offset) / (event?.holdSeconds ?? 300) / 1000) * 100))}%` }} />
                </div>
                <p className="pay-note">
                  Reserved {fmtDateTime(activeHold.createdAt)}. If payment is not completed by{' '}
                  {fmtDateTime(activeHold.expiresAt)}, the seats return to the pool automatically and you are not
                  charged. Payment is checked on the server before the ticket is issued.
                </p>
                <div className="pay-actions">
                  <button className="btn btn-red btn-lg" disabled={busy} onClick={() => pay(activeHold)}>
                    {busy ? 'Working…' : `Pay ${inr(activeHold.amountPaise)} now`}
                  </button>
                  <button className="btn btn-ghost" disabled={busy} onClick={() => cancelHold(activeHold.id)}>
                    Cancel hold
                  </button>
                </div>
                <p className="hint">
                  {event ? '' : ''}Card, UPI and netbanking are offered by Razorpay Checkout. Your seat stays locked
                  while you pay.
                </p>
              </section>
            ) : (
              <section className="card reserve-card">
                <h2 className="display-md">Pick your seats</h2>
                <p className="lede">
                  General admission, no seat numbers. One account can hold up to {maxQty} seats per booking and{' '}
                  {event?.maxActiveHolds ?? 2} unpaid bookings at once.
                </p>

                {closed && <Notice kind="warn">Booking is closed — the event has already started.</Notice>}
                {!closed && remaining === 0 && (
                  <Notice kind="warn">
                    All 100 seats are booked or on hold right now. Holds that are not paid expire within 5 minutes,
                    so check back shortly — this page refreshes itself.
                  </Notice>
                )}
                {!closed && remaining > 0 && remaining < maxQty && (
                  <Notice kind="warn">Only {remaining} seat{remaining === 1 ? '' : 's'} left. Pick a smaller quantity if your first choice fails.</Notice>
                )}

                <div className="qty-row">
                  <span className="qty-label">Seats</span>
                  <div className="stepper" role="group" aria-label="Number of seats">
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() => setQty((q) => Math.max(1, q - 1))}
                      disabled={qty <= 1}
                      aria-label="One seat less"
                    >
                      −
                    </button>
                    <span className="stepper-value" aria-live="polite">
                      {qty}
                    </span>
                    <button
                      type="button"
                      className="stepper-btn"
                      onClick={() => setQty((q) => Math.min(maxQty, q + 1))}
                      disabled={qty >= maxQty}
                      aria-label="One seat more"
                    >
                      +
                    </button>
                  </div>
                  <span className="qty-total">
                    Total <strong>{inr(total)}</strong>
                  </span>
                </div>

                <button className="btn btn-red btn-lg btn-block" disabled={!canReserve} onClick={reserve}>
                  {busy
                    ? 'Locking seats…'
                    : closed
                      ? 'Booking closed'
                      : remaining < qty
                        ? `Only ${remaining} left — choose fewer seats`
                        : `Reserve ${qty} seat${qty === 1 ? '' : 's'} · hold for 5 minutes`}
                </button>
                <p className="fineprint">
                  Nothing is charged at this step. Clicking reserve locks the seats against the 100-seat limit and
                  starts a 5:00 payment window.
                </p>
              </section>
            )}
          </div>

          <aside className="book-side">
            <div className="ticket-card ticket-card-compact">
              <div className="ticket-card-top">
                <span>Hall status</span>
                <span>Live</span>
              </div>
              <div className="ticket-perf" aria-hidden="true" />
              <div className="ticket-card-body">
                <p className="avail-label">Seats free right now</p>
                <p className="avail-big">
                  {remaining}
                  <span className="avail-of">/ {event?.capacity ?? 100}</span>
                </p>
                <div className="seat-bar">
                  <span className="seat-bar-confirmed" style={{ width: `${confirmedPct}%` }} />
                  <span className="seat-bar-held" style={{ width: `${heldPct}%` }} />
                </div>
                <ul className="seat-legend">
                  <li>
                    <span className="dot dot-confirmed" aria-hidden="true" /> Booked <strong>{avail?.confirmedSeats ?? 0}</strong>
                  </li>
                  <li>
                    <span className="dot dot-held" aria-hidden="true" /> On hold <strong>{avail?.heldSeats ?? 0}</strong>
                  </li>
                  <li>
                    <span className="dot dot-free" aria-hidden="true" /> Free <strong>{remaining}</strong>
                  </li>
                </ul>
                <ul className="side-list">
                  <li>
                    <span>Price</span>
                    <strong>{inr(price)} per seat</strong>
                  </li>
                  <li>
                    <span>Hold window</span>
                    <strong>5 minutes</strong>
                  </li>
                  <li>
                    <span>Entry</span>
                    <strong>Single-use QR</strong>
                  </li>
                  <li>
                    <span>Capacity</span>
                    <strong>{event?.capacity ?? 100} seats</strong>
                  </li>
                </ul>
                <p className="ticket-note">
                  <span className="stamp">Fair play</span>
                  <span>
                    Seats are counted in the database at the moment of reservation, so two people cannot buy the
                    same last seat.
                  </span>
                </p>
              </div>
            </div>
            {bookings && bookings.some((b) => b.status === 'pending_payment') && (
              <p className="hint">
                Unpaid reservations:{' '}
                {bookings.filter((b) => b.status === 'pending_payment').length} of {event?.maxActiveHolds ?? 2}.
              </p>
            )}
          </aside>
        </div>
      </div>

      {demoModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Razorpay test payment">
          <div className="modal">
            <div className="modal-top">
              <span className="rzp-mark">Razorpay</span>
              <span>Test Mode · built-in simulator</span>
            </div>
            <div className="modal-body">
              <p className="modal-merchant">BookMySeat</p>
              <p className="modal-amount">{inr(demoModal.order.amount)}</p>
              <p className="modal-meta">
                Encore ’27 · {demoModal.booking.quantity} seat{demoModal.booking.quantity === 1 ? '' : 's'}
              </p>
              <div className="modal-row">
                <span>Order</span>
                <span className="mono">{demoModal.order.id}</span>
              </div>
              <div className="modal-row">
                <span>Card</span>
                <span className="mono">TEST •••• 4242</span>
              </div>
              <p className="hint">
                This server has no Razorpay keys, so this simulator stands in for Razorpay Checkout Test Mode. Add
                RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Sites → Secrets to switch to the real test checkout. The
                server confirmation path is identical.
              </p>
              <button
                className="btn btn-red btn-block"
                disabled={busy}
                onClick={() => demoPay(demoModal.booking.id, 'success')}
              >
                {busy ? 'Processing…' : `Pay ${inr(demoModal.order.amount)}`}
              </button>
              <button
                className="btn btn-ghost btn-block"
                disabled={busy}
                onClick={() => demoPay(demoModal.booking.id, 'failure')}
              >
                Simulate failed payment
              </button>
              <button className="btn btn-text btn-block" disabled={busy} onClick={() => setDemoModal(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function bookingStatusText(b: Booking) {
  return statusLabel(b.status);
}
