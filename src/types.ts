export type Role = 'attendee' | 'organizer';

export type User = { id: string; name: string; email: string; role: Role };

export type Availability = {
  confirmedSeats: number;
  heldSeats: number;
  activeHolds: number;
  remaining: number;
};

export type EventInfo = {
  id: string;
  name: string;
  tagline: string;
  description: string;
  venue: string;
  startsAt: number;
  pricePaise: number;
  capacity: number;
  holdSeconds: number;
  maxPerBooking: number;
  maxActiveHolds: number;
};

export type EventResponse = { event: EventInfo; availability: Availability; serverTime: number };

export type Order = { id: string; amount: number; currency: string; keyId: string | null; demo: boolean };

export type Booking = {
  id: string;
  quantity: number;
  amountPaise: number;
  status: string;
  createdAt: number;
  expiresAt: number;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  ticketCode: string | null;
  confirmedAt: number | null;
  checkedInAt: number | null;
  refundStatus: string | null;
  refundId: string | null;
  refundedAt: number | null;
  failureReason: string | null;
  qrPayload?: string | null;
  user?: { name: string; email: string };
};

export type ActivityEntry = {
  id: number;
  actor: string | null;
  action: string;
  bookingId: string | null;
  detail: string;
  createdAt: number;
};

export type OrganizerSummary = {
  event: { id: string; name: string; venue: string; startsAt: number; pricePaise: number; capacity: number };
  availability: Availability;
  stats: {
    revenuePaise: number;
    checkedIn: number;
    confirmedSeats: number;
    expiredHolds: number;
    cancelledHolds: number;
    refundsPending: number;
    refundsDone: number;
    totalBookings: number;
  };
  serverTime: number;
};
