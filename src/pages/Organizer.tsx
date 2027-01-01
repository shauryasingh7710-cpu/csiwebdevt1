import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../api';
import type { ActivityEntry, Booking, OrganizerSummary } from '../types';
import { fmtClock, fmtDateTime, inr, statusLabel, statusTone } from '../format';
import { Eyebrow, Notice, Spinner, StatusBadge, useApp } from '../ui';
import Scanner from '../components/Scanner';

type Tab = 'bookings' | 'checkin' | 'issues' | 'activity';
type CheckinResult = { result: string; message: string; booking?: Booking };

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'pending_payment', label: 'Awaiting payment' },
  { value: 'expired', label: 'Hold expired' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'paid_no_seat', label: 'Paid · refund due' },
];

function actionTone(action: string): string {
  if (
    ['booking_confirmed', 'booking_recovered', 'checkin_ok', 'refund_issued', 'hold_created', 'hold_cancelled'].includes(
      action,
    )
  )
    return 'badge-green';
  if (
    [
      'paid_no_seat',
      'payment_rejected',
      'payment_failed',
      'webhook_amount_mismatch',
      'webhook_unknown_order',
      'duplicate_payment',
      'checkin_forged',
      'checkin_duplicate',
      'refund_failed',
    ].includes(action)
  )
    return 'badge-red';
  return 'badge-gold';
}

export default function OrganizerPage() {
  const { user, authReady, navigate } = useApp();
  const [summary, setSummary] = useState<OrganizerSummary | null>(null);
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [tab, setTab] = useState<Tab>('bookings');
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [codeInput, setCodeInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [checkinBusy, setCheckinBusy] = useState(false);
  const [result, setResult] = useState<CheckinResult | null>(null);
  const [refundingId, setRefundingId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [sum, bk, act] = await Promise.all([
        api<OrganizerSummary>('/organizer/summary'),
        api<{ bookings: Booking[] }>(
          `/organizer/bookings?status=${encodeURIComponent(status)}&q=${encodeURIComponent(query)}`,
        ),
        api<{ activity: ActivityEntry[] }>('/organizer/activity'),
      ]);
      setSummary(sum);
      setBookings(bk.bookings);
      setActivity(act.activity);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [status, query]);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      navigate('/login?next=/organizer');
      return;
    }
    if (user.role !== 'organizer') return;
    void loadAll();
    const timer = window.setInterval(() => void loadAll(), 5000);
    return () => window.clearInterval(timer);
  }, [authReady, user, navigate, loadAll]);

  const runCheckin = async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code || checkinBusy) return;
    setCheckinBusy(true);
    setResult(null);
    setError(null);
    try {
      const res = await api<CheckinResult>('/organizer/checkin', { method: 'POST', body: { code } });
      setResult(res);
      if (res.result === 'ok' || res.result === 'duplicate') {
        setCodeInput('');
        setScannerOpen(false);
        void loadAll();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCheckinBusy(false);
    }
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    void runCheckin(codeInput);
  };

  const issueRefund = async (bookingId: string) => {
    setRefundingId(bookingId);
    setError(null);
    try {
      await api(`/organizer/refund/${bookingId}`, { method: 'POST' });
      await loadAll();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRefundingId(null);
    }
  };

  if (!authReady) {
    return (
      <div className="page narrow">
        <Spinner label="Checking your session…" />
      </div>
    );
  }
  if (!user) return null;
  if (user.role !== 'organizer') {
    return (
      <div className="page narrow">
        <div className="card">
          <h1 className="display-md">Organizer access only</h1>
          <p className="lede">
            This desk is for the event organizing team. Sign in with the organizer account to view transactions and
            scan tickets.
          </p>
          <button className="btn btn-ink" onClick={() => navigate('/')}>
            Back to the event
          </button>
        </div>
      </div>
    );
  }

  const s = summary?.stats;
  const a = summary?.availability;
  const checkedInBookings = (bookings ?? []).filter((b) => b.checkedInAt);
  const issues = (bookings ?? []).filter((b) => b.status === 'paid_no_seat');
  const totalSeats = summary?.event.capacity ?? 100;

  return (
    <div className="page organizer-page">
      <div className="container">
        <div className="page-head">
          <div>
            <Eyebrow>Organizer desk · live</Eyebrow>
            <h1 className="display-lg">Gate &amp; box office</h1>
            <p className="lede">
              {summary ? `${summary.event.name} · ${summary.event.venue} · ${fmtDateTime(summary.event.startsAt)}` : 'Loading event…'}
            </p>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => void loadAll()}>
            Refresh now
          </button>
        </div>

        {error && <Notice kind="error">{error}</Notice>}

        <div className="stat-grid">
          <div className="stat">
            <span className="stat-label">Seats booked</span>
            <span className="stat-value">
              {s?.confirmedSeats ?? 0}
              <small>/{totalSeats}</small>
            </span>
            <span className="stat-foot">{a?.heldSeats ?? 0} on hold</span>
          </div>
          <div className="stat">
            <span className="stat-label">Revenue</span>
            <span className="stat-value">{inr(s?.revenuePaise ?? 0)}</span>
            <span className="stat-foot">{s?.checkedIn ?? 0} of {(s?.confirmedSeats ?? 0) + (a?.heldSeats ?? 0)} seats at the gate</span>
          </div>
          <div className="stat">
            <span className="stat-label">Checked in</span>
            <span className="stat-value">{s?.checkedIn ?? 0}</span>
            <span className="stat-foot">entered the hall</span>
          </div>
          <div className="stat">
            <span className="stat-label">Active holds</span>
            <span className="stat-value">{a?.activeHolds ?? 0}</span>
            <span className="stat-foot">{s?.expiredHolds ?? 0} expired · {s?.cancelledHolds ?? 0} cancelled</span>
          </div>
          <div className={`stat ${(s?.refundsPending ?? 0) > 0 ? 'stat-alert' : ''}`}>
            <span className="stat-label">Refunds pending</span>
            <span className="stat-value">{s?.refundsPending ?? 0}</span>
            <span className="stat-foot">{s?.refundsDone ?? 0} refunded</span>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="Organizer views">
          {(
            [
              ['bookings', `Bookings & payments${bookings ? ` (${bookings.length})` : ''}`],
              ['checkin', 'Check-in station'],
              ['issues', `Refund issues${issues.length ? ` (${issues.length})` : ''}`],
              ['activity', 'Activity log'],
            ] as [Tab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              className={`tab ${tab === key ? 'tab-active' : ''}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'bookings' && (
          <section className="panel">
            <div className="toolbar">
              <div className="field inline">
                <label htmlFor="status-filter">Status</label>
                <select id="status-filter" value={status} onChange={(e) => setStatus(e.target.value)}>
                  {STATUS_FILTERS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field inline grow">
                <label htmlFor="search">Search</label>
                <input
                  id="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Name, email, pass code or booking id"
                />
              </div>
            </div>
            {!bookings && <Spinner label="Loading bookings…" />}
            {bookings && bookings.length === 0 && <p className="hint">No bookings match this filter.</p>}
            {bookings && bookings.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Attendee</th>
                      <th>Seats</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Booked at</th>
                      <th>Hold / paid</th>
                      <th>Payment</th>
                      <th>Pass</th>
                      <th>Entry</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <strong>{b.user?.name ?? '—'}</strong>
                          <br />
                          <span className="td-sub">{b.user?.email}</span>
                        </td>
                        <td>{b.quantity}</td>
                        <td>{inr(b.amountPaise)}</td>
                        <td>
                          <StatusBadge tone={statusTone(b.status)}>{statusLabel(b.status)}</StatusBadge>
                        </td>
                        <td className="mono-sm">{fmtDateTime(b.createdAt)}</td>
                        <td className="mono-sm">
                          {b.status === 'confirmed' && b.confirmedAt
                            ? fmtDateTime(b.confirmedAt)
                            : b.status === 'pending_payment'
                              ? `expires ${fmtDateTime(b.expiresAt)}`
                              : '—'}
                        </td>
                        <td className="mono-sm" title={b.razorpayPaymentId ?? ''}>
                          {b.razorpayPaymentId ? b.razorpayPaymentId.slice(0, 18) : '—'}
                        </td>
                        <td className="mono-sm">{b.ticketCode ?? '—'}</td>
                        <td className="mono-sm">{b.checkedInAt ? fmtDateTime(b.checkedInAt) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === 'checkin' && (
          <section className="panel checkin-grid">
            <div>
              <h2 className="display-md">Scan a ticket</h2>
              <p className="lede">
                Scan the attendee’s QR, or type the pass code printed under it. Each pass is accepted once. A second
                scan shows the first entry time and is refused.
              </p>
              <form className="checkin-form" onSubmit={submitCode}>
                <div className="field grow">
                  <label htmlFor="ticket-code">Ticket code or QR payload</label>
                  <input
                    id="ticket-code"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value)}
                    placeholder="BMS-XXXX-XXXX-XXXX"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <button className="btn btn-ink" type="submit" disabled={checkinBusy || !codeInput.trim()}>
                  {checkinBusy ? 'Checking…' : 'Validate ticket'}
                </button>
                <button
                  type="button"
                  className={`btn ${scannerOpen ? 'btn-ghost' : 'btn-red'}`}
                  onClick={() => {
                    setScannerOpen((v) => !v);
                    setResult(null);
                  }}
                >
                  {scannerOpen ? 'Stop camera' : 'Scan with camera'}
                </button>
              </form>

              {scannerOpen && <Scanner onDetect={(text) => void runCheckin(text)} />}

              {result && (
                <div className={`checkin-result result-${result.result}`} role="status">
                  <p className="result-word">
                    {result.result === 'ok'
                      ? 'ENTRY ALLOWED'
                      : result.result === 'duplicate'
                        ? 'ALREADY USED'
                        : 'ENTRY DENIED'}
                  </p>
                  <p className="result-msg">{result.message}</p>
                  {result.booking && (
                    <dl className="result-meta">
                      <div>
                        <dt>Attendee</dt>
                        <dd>{result.booking.user?.name}</dd>
                      </div>
                      <div>
                        <dt>Seats</dt>
                        <dd>{result.booking.quantity}</dd>
                      </div>
                      <div>
                        <dt>Pass</dt>
                        <dd className="mono">{result.booking.ticketCode}</dd>
                      </div>
                      <div>
                        <dt>Booking</dt>
                        <dd>{statusLabel(result.booking.status)}</dd>
                      </div>
                    </dl>
                  )}
                </div>
              )}
            </div>

            <div>
              <h2 className="display-md">Recent entries</h2>
              {checkedInBookings.length === 0 ? (
                <p className="hint">No one has been scanned in yet.</p>
              ) : (
                <ul className="entry-list">
                  {checkedInBookings.slice(0, 10).map((b) => (
                    <li key={b.id}>
                      <span className="entry-time">{fmtClock(b.checkedInAt!)}</span>
                      <span className="entry-name">
                        {b.user?.name} · {b.quantity} seat{b.quantity === 1 ? '' : 's'}
                      </span>
                      <span className="mono-sm">{b.ticketCode}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="hint">
                Tip: turn the camera on only when needed. Entry checks keep working offline from the camera — they
                only need the network to validate.
              </p>
            </div>
          </section>
        )}

        {tab === 'issues' && (
          <section className="panel">
            <h2 className="display-md">Payments without a seat</h2>
            <p className="lede">
              These payments were captured after the hall filled. Issue a full refund here; the attendee sees the
              refund status on their tickets page.
            </p>
            {issues.length === 0 ? (
              <p className="hint">Nothing pending. Every captured payment has a seat or a completed refund.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Attendee</th>
                      <th>Amount</th>
                      <th>Payment id</th>
                      <th>Flagged at</th>
                      <th>Refund</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {issues.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <strong>{b.user?.name}</strong>
                          <br />
                          <span className="td-sub">{b.user?.email}</span>
                        </td>
                        <td>{inr(b.amountPaise)}</td>
                        <td className="mono-sm">{b.razorpayPaymentId ?? '—'}</td>
                        <td className="mono-sm">{fmtDateTime(b.createdAt)}</td>
                        <td>
                          <StatusBadge tone={b.refundStatus === 'refunded' ? 'badge-green' : 'badge-red'}>
                            {b.refundStatus === 'refunded' ? 'Refunded' : 'Pending'}
                          </StatusBadge>
                        </td>
                        <td>
                          {b.refundStatus !== 'refunded' && (
                            <button
                              className="btn btn-red btn-sm"
                              disabled={refundingId === b.id}
                              onClick={() => issueRefund(b.id)}
                            >
                              {refundingId === b.id ? 'Refunding…' : 'Issue full refund'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === 'activity' && (
          <section className="panel">
            <h2 className="display-md">Activity log</h2>
            <p className="lede">Holds, payments, rejected signatures, webhooks, check-ins and refunds, newest first.</p>
            {activity.length === 0 ? (
              <p className="hint">No activity yet.</p>
            ) : (
              <ul className="activity-list">
                {activity.map((entry) => (
                  <li key={entry.id}>
                    <span className="activity-time">{fmtDateTime(entry.createdAt)}</span>
                    <StatusBadge tone={actionTone(entry.action)}>{entry.action.replace(/_/g, ' ')}</StatusBadge>
                    <span className="activity-detail">{entry.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
