// ACC-03: the permission matrix from the "Staff & roles" frame, enforced on every admin route.
// true = allowed, 'limit' = allowed up to the credit approval limit, 'read' = read-only, false = not allowed.
export const ROLES = ['founder', 'billing', 'support', 'analyst'];

export const ROLE_LABELS = { founder: 'Founder', billing: 'Billing', support: 'Support', analyst: 'Analyst' };

export const PERMISSIONS = [
  { key: 'view', label: 'See every screen', founder: true, billing: true, support: true, analyst: 'read' },
  { key: 'impersonate', label: 'View as shop (read-only)', founder: true, billing: false, support: true, analyst: false },
  { key: 'impersonate_write', label: 'View as shop with changes', founder: true, billing: false, support: false, analyst: false },
  { key: 'open_chats', label: 'Open customer chats', founder: true, billing: false, support: true, analyst: false },
  { key: 'credit', label: 'Grant or remove credit', founder: true, billing: 'limit', support: 'limit', analyst: false },
  { key: 'refund', label: 'Refund payments', founder: true, billing: true, support: false, analyst: false },
  { key: 'plan', label: 'Change plan or extend trial', founder: true, billing: true, support: false, analyst: false },
  { key: 'pause', label: 'Pause AI or broadcasts', founder: true, billing: false, support: true, analyst: false },
  { key: 'suspend', label: 'Suspend a shop', founder: true, billing: false, support: false, analyst: false },
  { key: 'deletion', label: 'Run data deletion', founder: true, billing: false, support: false, analyst: false },
  { key: 'flags', label: 'Feature flags & announcements', founder: true, billing: false, support: false, analyst: false },
  { key: 'settings', label: 'Platform settings & pricing', founder: true, billing: false, support: false, analyst: false },
  { key: 'export_leads', label: 'Export lead lists & Meta audiences', founder: true, billing: false, support: false, analyst: 'read' },
  { key: 'staff', label: 'Manage staff', founder: true, billing: false, support: false, analyst: false },
];

const BY_KEY = new Map(PERMISSIONS.map((p) => [p.key, p]));

// The value a role has for a permission (true, 'limit', 'read' or false).
export function level(role, key) {
  const p = BY_KEY.get(key);
  if (!p) throw new Error(`Unknown permission ${key}`);
  return ROLES.includes(role) ? p[role] : false;
}

// Seeing data: true, 'limit' and 'read' all allow it.
export const canSee = (role, key) => Boolean(level(role, key));

// Doing something: 'read' is read-only, so only true and 'limit' allow it.
export const canDo = (role, key) => {
  const v = level(role, key);
  return v === true || v === 'limit';
};

// Express guard. mode 'see' for GET screens, 'do' for actions.
export function need(key, mode = 'do') {
  const check = mode === 'see' ? canSee : canDo;
  return (req, res, next) => {
    if (!req.staff) return res.status(401).json({ error: 'Not signed in' });
    if (!check(req.staff.role, key)) return res.status(403).json({ error: "You don't have access to this" });
    next();
  };
}

// What the front end needs to hide buttons. The server still checks every call.
export function permissionsFor(role) {
  return Object.fromEntries(PERMISSIONS.map((p) => [p.key, level(role, p.key)]));
}
