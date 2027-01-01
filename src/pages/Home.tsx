import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { EventResponse } from '../types';
import { fmtDateTime, fmtTime, inr } from '../format';
import { Eyebrow, Notice, useApp } from '../ui';
import SeatMap from '../components/SeatMap';
import { CalendarIcon, CardIcon, ClockIcon, PinIcon, QrIcon, ScanIcon, TicketIcon } from '../components/Icons';

export default function HomePage() {
  const { user, navigate } = useApp();
  const [data, setData] = useState<EventResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => {
      api<EventResponse>('/event')
        .then((res) => {
          if (!alive) return;
          setData(res);
          setError(null);
        })
        .catch((err) => {
          if (alive) setError(errorMessage(err));
        });
    };
    load();
    const timer = window.setInterval(load, 8000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const event = data?.event;
  const avail = data?.availability;
  const capacity = event?.capacity ?? 100;
  const remaining = avail?.remaining ?? 0;
  const closed = event ? Date.now() > event.startsAt : false;
  const soldOut = !closed && remaining === 0;

  const goBook = () => {
    if (!user) navigate('/login?next=/book');
    else if (user.role === 'organizer') navigate('/organizer');
    else navigate('/book');
  };

  return (
    <div className="home">
      <section className="hero">
        <div className="container hero-grid">
          <div className="hero-copy">
            <Eyebrow>CSI Chapter presents · Annual fest headline event</Eyebrow>
            <h1 className="poster-title">
              ENCORE
              <span className="poster-year">’27</span>
            </h1>
            <p className="poster-script">Headline Night</p>
            <p className="hero-lede">
              The closing night of the fest. Live music, stand-up sets and the awards — on one stage, with
              exactly <strong>100 seats</strong> in the hall.
            </p>
            <ul className="hero-facts">
              <li>
                <span className="fact-label">
                  <CalendarIcon size={13} /> Date
                </span>
                <span className="fact-value">{event ? fmtDateTime(event.startsAt) : '20 Feb 2027'}</span>
              </li>
              <li>
                <span className="fact-label">
                  <ClockIcon size={13} /> Doors
                </span>
                <span className="fact-value">{event ? fmtTime(event.startsAt) : '6:30 PM IST'}</span>
              </li>
              <li>
                <span className="fact-label">
                  <PinIcon size={13} /> Venue
                </span>
                <span className="fact-value">{event?.venue ?? 'Main Auditorium, CSI Campus'}</span>
              </li>
            </ul>
            <div className="hero-cta">
              <button className="btn btn-red btn-lg" onClick={goBook} disabled={closed}>
                {closed ? 'Booking closed' : soldOut ? 'Sold out right now' : `Reserve a seat · ${inr(event?.pricePaise ?? 19900)}`}
              </button>
              {user && user.role === 'attendee' && (
                <button className="btn btn-ghost" onClick={() => navigate('/tickets')}>
                  View my tickets
                </button>
              )}
            </div>
            <p className="fineprint">
              No seat numbers. General admission. Each account can hold up to {event?.maxPerBooking ?? 4} seats per
              booking and {event?.maxActiveHolds ?? 2} unpaid reservations at a time.
            </p>
          </div>

          <div className="hero-aside">
            <figure className="hero-photo">
              <img
                src="/img/hero-night.jpg"
                alt="Crowd with raised hands facing the blue-lit Encore stage"
                width={1200}
                height={800}
              />
              <figcaption className="hero-photo-tag">
                <span className="live-dot" aria-hidden="true" />
                Encore ’27 · Main Auditorium
              </figcaption>
            </figure>
            <aside className="ticket-card" aria-label="Seat availability">
            <div className="ticket-card-top">
              <span>Admit one · General admission</span>
              <span>No. 001–100</span>
            </div>
            <div className="ticket-perf" aria-hidden="true" />
            <div className="ticket-card-body">
              <div className="price-row">
                <span className="price">{inr(event?.pricePaise ?? 19900)}</span>
                <span className="price-unit">per seat · incl. all fees</span>
              </div>

              <div className="avail-head">
                <div>
                  <p className="avail-label">Seats free right now</p>
                  <p className="avail-big" aria-live="polite">
                    {avail ? remaining : '—'}
                    <span className="avail-of">/ {capacity}</span>
                  </p>
                </div>
                <span className={`live-tag ${soldOut ? 'live-tag-red' : ''}`}>
                  <span className="live-dot" aria-hidden="true" />
                  {soldOut ? 'Full' : 'Live'}
                </span>
              </div>

              <div className="seat-map-head">
                <span>Hall map</span>
                <span>20 seats per row</span>
              </div>
              <SeatMap
                confirmedSeats={avail?.confirmedSeats ?? 0}
                heldSeats={avail?.heldSeats ?? 0}
                capacity={capacity}
              />
              <ul className="seat-legend">
                <li>
                  <span className="dot dot-confirmed" aria-hidden="true" /> Booked{' '}
                  <strong>{avail?.confirmedSeats ?? 0}</strong>
                </li>
                <li>
                  <span className="dot dot-held" aria-hidden="true" /> On hold{' '}
                  <strong>{avail?.heldSeats ?? 0}</strong>
                </li>
                <li>
                  <span className="dot dot-free" aria-hidden="true" /> Free <strong>{remaining}</strong>
                </li>
              </ul>

              <div className="ticket-note">
                <span className="stamp">5-min hold</span>
                <p>
                  Reserve now, pay within <strong>5:00</strong>. Unpaid seats go back to the pool automatically,
                  so nobody can hoard them.
                </p>
              </div>

              <button className="btn btn-ink btn-block" onClick={goBook} disabled={closed}>
                {closed ? 'Booking closed' : soldOut ? 'See live availability' : 'Reserve my seat'}
              </button>
              {error && <Notice kind="error">{error}</Notice>}
            </div>
            </aside>
          </div>
        </div>
      </section>

      <div className="marquee" aria-hidden="true">
        <div className="marquee-track">
          <span>
            100 seats only <i>✳</i> ₹199 per seat <i>✳</i> 5-minute hold <i>✳</i> one QR, one entry <i>✳</i>{' '}
            Razorpay secured checkout <i>✳</i> no overbooking, ever <i>✳</i>{' '}
          </span>
          <span>
            100 seats only <i>✳</i> ₹199 per seat <i>✳</i> 5-minute hold <i>✳</i> one QR, one entry <i>✳</i>{' '}
            Razorpay secured checkout <i>✳</i> no overbooking, ever <i>✳</i>{' '}
          </span>
        </div>
      </div>

      <section className="section" id="how">
        <div className="container">
          <Eyebrow>How booking works</Eyebrow>
          <h2 className="section-title">
            Four steps from <em>seat</em> to <em>stage.</em>
          </h2>
          <ol className="steps">
            <li className="step">
              <div className="step-head">
                <span className="step-icon"><TicketIcon size={20} /></span>
                <span className="step-num">01</span>
              </div>
              <h3>Reserve a seat</h3>
              <p>
                Sign in, pick 1 to {event?.maxPerBooking ?? 4} seats and lock them for 5 minutes. The seat is
                counted against the hall the moment you click.
              </p>
            </li>
            <li className="step">
              <div className="step-head">
                <span className="step-icon"><CardIcon size={20} /></span>
                <span className="step-num">02</span>
              </div>
              <h3>Pay ₹199 each</h3>
              <p>
                Pay through Razorpay. The server checks the payment signature before it confirms anything, so a
                fake “success” screen cannot mint a ticket.
              </p>
            </li>
            <li className="step">
              <div className="step-head">
                <span className="step-icon"><QrIcon size={20} /></span>
                <span className="step-num">03</span>
              </div>
              <h3>Get your QR pass</h3>
              <p>
                Your ticket appears under “My tickets” with a unique QR code. Screenshot it or keep the page
                open at the gate.
              </p>
            </li>
            <li className="step">
              <div className="step-head">
                <span className="step-icon"><ScanIcon size={20} /></span>
                <span className="step-num">04</span>
              </div>
              <h3>Scan in at the gate</h3>
              <p>
                The organizer scans the QR once. The same code is refused on a second scan, so a shared
                screenshot cannot let two people in.
              </p>
            </li>
          </ol>
        </div>
      </section>

      <section className="section section-dark" id="about">
        <div className="container about-grid">
          <div>
            <Eyebrow>About the night</Eyebrow>
            <h2 className="section-title light">
              The last night of <em>fest</em> is the <em>biggest.</em>
            </h2>
            <p className="about-text">
              {event?.description ??
                'Encore ’27 closes the annual CSI fest with a headline night of live music, stand-up sets and the fest awards.'}
            </p>
            <p className="about-text">
              Last year, registrations ran on a spreadsheet and a payment screenshot group. The hall was
              overbooked, payments did not match the sheet, and the gate queue became a debate. BookMySeat
              replaces that with one flow: reserve, pay, scan.
            </p>
            <div className="rules">
              <div className="rule">
                <span className="rule-k">Seats</span>
                <p>100 total. General admission, no seat numbers. Up to 4 per booking.</p>
              </div>
              <div className="rule">
                <span className="rule-k">Price</span>
                <p>₹199 per seat, flat. No convenience fee at the counter.</p>
              </div>
              <div className="rule">
                <span className="rule-k">Hold</span>
                <p>Unpaid reservations expire after exactly 5 minutes and release the seats.</p>
              </div>
              <div className="rule">
                <span className="rule-k">Entry</span>
                <p>One QR pass, one scan. Already-used or altered codes are refused at the gate.</p>
              </div>
            </div>
          </div>

          <div className="running-order card-light">
            <div className="ro-photo">
              <img
                src="/img/stage-night.jpg"
                alt="Campus band playing on the Encore stage under blue lights"
                width={1000}
                height={743}
                loading="lazy"
              />
              <span className="ro-photo-tag">Live on the main stage</span>
            </div>
            <p className="ro-title">Running order</p>
            <ul>
              <li>
                <span className="ro-time">6:30 PM</span>
                <span className="ro-what">Doors open · QR scan at the gate</span>
              </li>
              <li>
                <span className="ro-time">7:00 PM</span>
                <span className="ro-what">Opening set · campus bands</span>
              </li>
              <li>
                <span className="ro-time">8:15 PM</span>
                <span className="ro-what">Stand-up showcase</span>
              </li>
              <li>
                <span className="ro-time">9:15 PM</span>
                <span className="ro-what">Headline set</span>
              </li>
              <li>
                <span className="ro-time">10:30 PM</span>
                <span className="ro-what">Fest awards &amp; close</span>
              </li>
            </ul>
            <div className="ro-foot">
              <span className="stamp stamp-gold">Encore ’27</span>
              <p>Bring your college ID along with the QR pass.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container faq-grid">
          <div>
            <Eyebrow>Good to know</Eyebrow>
            <h2 className="section-title">
              Questions, <em>answered.</em>
            </h2>
          </div>
          <div className="faq-list">
            <details open>
              <summary>What happens if I don’t pay in 5 minutes?</summary>
              <p>
                The hold expires by itself and the seats return to the pool. You are not charged. Start a new
                reservation from the booking page.
              </p>
            </details>
            <details>
              <summary>I paid but the timer ran out. Did I lose my money?</summary>
              <p>
                No. The server first tries to give you a seat if any is free. If the hall is truly full, the
                booking is marked “refund due” and the organizer issues a full refund. You can see this status on
                your tickets page.
              </p>
            </details>
            <details>
              <summary>Can I send my QR to a friend?</summary>
              <p>
                The QR is a single-use pass. The first scan lets one entry through; the next scan shows
                “already used” with the time of first entry and is refused.
              </p>
            </details>
            <details>
              <summary>Can two people book the last seat together?</summary>
              <p>
                No. Seat checks and writes happen in one database statement, so only one reservation can win
                the last seat. The other person sees an honest “only N seats left” message.
              </p>
            </details>
          </div>
        </div>
      </section>
    </div>
  );
}
