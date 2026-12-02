const TZ = 'Asia/Dhaka';

export const taka = (n) => `৳${Math.round(Number(n ?? 0)).toLocaleString('en-IN')}`;

// "Today, 14:20" / "Yesterday, 09:05" / "3 Dec, 18:40" in Dhaka time.
export function when(d) {
  if (!d) return 'Never';
  const date = new Date(d);
  const now = new Date();
  const day = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const time = date.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  if (day(date) === day(now)) return `Today, ${time}`;
  if (day(date) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' })}, ${time}`;
}

export function ago(d) {
  if (!d) return '';
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
