import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, errorMessage } from '../api';
import type { Booking } from '../types';
import { fmtDateTime, inr, statusLabel } from '../format';
import { Notice, Spinner, useApp } from '../ui';

export default function TicketPage({ id }: { id: string }) {
  const { user, authReady, navigate } = useApp();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      navigate(`/login?next=/tickets/${encodeURIComponent(id)}`);
      return;
    }
    let alive = true;
    setLoading(true);
    api<{ booking: Booking }>(`/bookings/${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!alive) return;
        setBooking(res.booking);
        if (res.booking.status === 'confirmed' && res.booking.qrPayload) {
          const url = await QRCode.toDataURL(res.booking.qrPayload, {
            width: 520,
            margin: 1,
            errorCorrectionLevel: 'M',
            color: { dark: '#181510', light: '#ffffff' },
          });
          if (alive) setQrDataUrl(url);
        }
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, user, id]);

  if (loading || !authReady) {
    return (
      <div className="page narrow">
        <Spinner label="Opening your ticket…" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="page narrow">
        <Notice kind="error">{error}</Notice>
        <button className="btn btn-ghost" onClick={() => navigate('/tickets')}>
          Back to my tickets
        </button>
      </div>
    );
  }
  if (!booking) return null;

  if (booking.status !== 'confirmed') {
    return (
      <div className="page narrow">
        <h1 className="display-lg">No ticket yet</h1>
        <p className="lede">
          This booking is <strong>{statusLabel(booking.status)}</strong>. A QR pass is issued only after the
          payment is confirmed.
        </p>
        <button className="btn btn-red" onClick={() => navigate('/book')}>
          Go to booking
        </button>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="container narrow-container">
        <div className="ticket-toolbar">
          <button className="btn btn-ghost btn-sm" onClick={() => navigate('/tickets')}>
            ← My tickets
          </button>
          {qrDataUrl && (
            <a className="btn btn-ghost btn-sm" href={qrDataUrl} download={`bookmyseat-${booking.ticketCode}.png`}>
              Save QR image
            </a>
          )}
        </div>

        <article className={`ticket-stub ${booking.checkedInAt ? 'ticket-used' : ''}`}>
          <div className="stub-cover">
            <img
              src="/img/hero-night.jpg"
              alt=""
              width={1200}
              height={800}
              loading="lazy"
            />
          </div>
          <div className="stub-left">
            <p className="stub-eyebrow">BookMySeat e-pass · Encore ’27</p>
            <h1 className="stub-title">
              ENCORE <span>’27</span>
            </h1>
            <p className="stub-sub">Headline Night · Main Auditorium, CSI Campus</p>
            <dl className="stub-grid">
              <div>
                <dt>Attendee</dt>
                <dd>{booking.user?.name ?? user?.name ?? '—'}</dd>
              </div>
              <div>
                <dt>Seats</dt>
                <dd>
                  {booking.quantity} · General admission
                </dd>
              </div>
              <div>
                <dt>Paid</dt>
                <dd>{inr(booking.amountPaise)}</dd>
              </div>
              <div>
                <dt>Booking</dt>
                <dd>{fmtDateTime(booking.confirmedAt ?? booking.createdAt)}</dd>
              </div>
            </dl>
            <div className="stub-code">
              <span className="stub-code-label">Pass code</span>
              <span className="mono-code">{booking.ticketCode}</span>
            </div>
            <p className="stub-fine">
              Single-use pass. The gate scans this QR once. If it has already been used, entry is refused — the
              scan desk sees the first entry time. Do not share this image.
            </p>
          </div>

          <div className="stub-right">
            {qrDataUrl ? (
              <img className="qr-img" src={qrDataUrl} alt={`QR pass ${booking.ticketCode}`} width={248} height={248} />
            ) : (
              <div className="qr-placeholder">QR unavailable</div>
            )}
            <p className="qr-caption">Scan at the gate</p>
            {booking.checkedInAt ? (
              <div className="used-stamp">
                <span>Checked in</span>
                <small>{fmtDateTime(booking.checkedInAt)}</small>
              </div>
            ) : (
              <span className="valid-stamp">Valid pass</span>
            )}
          </div>
        </article>

        <p className="hint center">
          Keep brightness up at the gate. No screenshot? The organizer can also type your pass code manually.
        </p>
      </div>
    </div>
  );
}
