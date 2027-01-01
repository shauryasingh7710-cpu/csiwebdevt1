export function inr(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: rupees % 1 === 0 ? 0 : 2 })}`;
}

export function fmtDateTime(ts: number): string {
  return `${new Date(ts).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })} IST`;
}

export function fmtTime(ts: number): string {
  return `${new Date(ts).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })} IST`;
}

export function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'pending_payment':
      return 'Awaiting payment';
    case 'confirmed':
      return 'Confirmed';
    case 'expired':
      return 'Hold expired';
    case 'cancelled':
      return 'Cancelled';
    case 'paid_no_seat':
      return 'Paid · refund due';
    default:
      return status;
  }
}

export function statusTone(status: string): string {
  switch (status) {
    case 'confirmed':
      return 'badge-green';
    case 'pending_payment':
      return 'badge-gold';
    case 'paid_no_seat':
      return 'badge-red';
    default:
      return 'badge-muted';
  }
}

export function mmss(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}
