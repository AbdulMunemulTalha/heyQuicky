// CSV with spreadsheet-formula protection.
export function csv(rows) {
  const cell = (v) => {
    const s = v instanceof Date ? v.toISOString() : String(v ?? '');
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\n');
}

// Times are stored in UTC and shown in Asia/Dhaka.
export function dhakaTime(d) {
  if (!d) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
}

export async function shopNames(db, ids) {
  const list = [...new Set(ids.filter((id) => id != null))];
  if (!list.length) return new Map();
  return new Map((await db.workspaces.find({ _id: { $in: list } }, { name: 1 }).lean()).map((w) => [w._id, w.name]));
}
