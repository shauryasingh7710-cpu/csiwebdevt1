import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Booking } from '../types';
import { fmtDateTime, inr, statusLabel, statusTone } from '../format';
import { Eyebrow, HoldCountdown, Notice, Spinner, StatusBadge, useApp } from '../ui';

export default function TicketsPage() {
  const { user, authReady, navigate } = useApp();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api<{ bookings: Booking[]; serverTime: number }>('/bookings/mine')
      .then((res) => {
        setBookings(res.bookings);
        setOffset(res.serverTime - Date.now());
        setError(null);
      })
      .catch((err) => setError(errorMessage(err)));
  };

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      navigate('/login?next=/tickets');
      return;
    }
    load();
    const timer = window.setInterval(load, 8000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, user]);

  if (!authReady) {
    return (
      <div className="page narrow">
        <Spinner label="Checking your session…" />
      </div>
    );
  }
  if (!user) return null;

  return (
    <div className="page">
      <div className="container">
        <div className="page-head">
          <div>
            <Eyebrow>Your bookings</Eyebrow>
            <h1 className="display-lg">My tickets</h1>
          </div>
          <button className="btn btn-ghost" onClick={() => navigate(user.role === 'organizer' ? '/organizer' : '/book')}>
            {user.role === 'organizer' ? 'Back to organizer desk' : 'Book another seat'}
          </button>
        </div>

        {error && <Notice kind="error">{error}</Notice>}
        {!bookings && !error && <Spinner label="Loading your bookings…" />}
        {bookings && bookings.length === 0 && (
          <div className="card empty-card">
            <h2 className="display-md">No bookings yet.</h2>
            <p className="lede">Reserve a seat for Encore ’27 — it takes about a minute.</p>
            <button className="btn btn-red" onClick={() => navigate('/book')}>
              Reserve a seat · ₹199
            </button>
          </div>
        )}

        <div className="booking-list">
          {bookings?.map((b) => {
            const activeHold = b.status === 'pending_payment' && b.expiresAt + offset > Date.now();
            return (
              <article className="booking-row card" key={b.id}>
                <div className="booking-main">
                  <div className="booking-title-row">
                    <h2>Encore ’27 — Headline Night</h2>
                    <StatusBadge tone={statusTone(b.status)}>{statusLabel(b.status)}</StatusBadge>
                  </div>
                  <p className="booking-meta">
                    {b.quantity} seat{b.quantity === 1 ? '' : 's'} · {inr(b.amountPaise)} · booked {fmtDateTime(b.createdAt)}
                  </p>
                  {activeHold && (
                    <p className="booking-meta hold-line">
                      Held for you · <HoldCountdown expiresAt={b.expiresAt} offset={offset} onExpire={load} /> left
                      to pay
                    </p>
                  )}
                  {b.status === 'confirmed' && b.ticketCode && (
                    <p className="booking-meta">
                      Pass <strong className="mono">{b.ticketCode}</strong>
                      {b.checkedInAt ? ` · checked in ${fmtDateTime(b.checkedInAt)}` : ' · not scanned yet'}
                    </p>
                  )}
                  {b.status === 'expired' && <p className="booking-meta">The 5-minute hold ran out. No payment was taken.</p>}
                  {b.status === 'cancelled' && <p className="booking-meta">You cancelled this hold. The seats went back to the pool.</p>}
                  {b.status === 'paid_no_seat' && (
                    <p className="booking-meta warn-text">
                      Payment was received after the hall filled. Refund:{' '}
                      <strong>{b.refundStatus === 'refunded' ? `done (${b.refundId})` : 'queued with the organizer'}</strong>
                      {b.refundedAt ? ` on ${fmtDateTime(b.refundedAt)}` : ''}.
                    </p>
                  )}
                </div>
                <div className="booking-actions">
                  {b.status === 'confirmed' && (
                    <button className="btn btn-ink" onClick={() => navigate(`/tickets/${b.id}`)}>
                      Open QR ticket
                    </button>
                  )}
                  {activeHold && (
                    <button className="btn btn-red" onClick={() => navigate('/book')}>
                      Complete payment
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
