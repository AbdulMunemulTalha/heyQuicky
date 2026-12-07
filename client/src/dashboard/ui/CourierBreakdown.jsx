// CRM-02 · What each courier said about a phone, under "Before you ship":
// "Steadfast: 92% delivered · Pathao: excellent customer · 2 fraud reports".
export function courierParts(t, by = []) {
  return by.map((r) => {
    const bits = [];
    if (r.rate !== null && r.rate !== undefined) bits.push(t('courier.delivered', { pct: t.pct(r.rate * 100) }));
    if (r.rating) bits.push(t(`courier.rating.${r.rating}`));
    if (r.reports > 0) bits.push(t('courier.reports', { n: t.digits(r.reports) }));
    return bits.length ? `${r.courier}: ${bits.join(', ')}` : null;
  }).filter(Boolean);
}

export function CourierBreakdown({ t, check }) {
  const parts = courierParts(t, check?.by);
  return parts.length ? <small className="courier-breakdown">{parts.join(' · ')}</small> : null;
}

// True when at least one courier gave a delivery rate (a rating-only answer has none).
export const hasRate = (check) => check?.rate !== null && check?.rate !== undefined;
