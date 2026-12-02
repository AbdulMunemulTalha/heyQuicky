import { useEffect, useState } from 'react';
import { Link, go } from './router.jsx';
import { Brand, Icon } from './icons.jsx';
import { initials } from './format.js';

// The AdminSidebar frame's navigation. Items whose screen isn't built yet are shown but not clickable.
export const NAV = [
  ['Overview', [['home', 'Home', '/', 'home']]],
  ['Growth', [['leads', 'Leads', '/leads', 'leads'], ['shops', 'Shops', '/shops', 'shops'], ['funnel', 'Activation funnel', '/funnel', null]]],
  ['Money', [['billing', 'Billing & credits', '/billing', 'billing'], ['revenue', 'Revenue', '/revenue', null]]],
  ['AI & platform', [['dollar', 'AI cost & margin', '/ai-cost', 'ai-cost'], ['spark', 'AI quality', '/ai-quality', 'ai-quality'], ['pulse', 'Connection health', '/health', 'health']]],
  ['Insights', [['cart', 'Commerce & messaging', '/commerce', null], ['layers', 'Feature adoption', '/adoption', null]]],
  ['Trust', [['shield', 'Abuse & compliance', '/abuse', 'abuse'], ['help', 'Support', '/support', null]]],
  ['System', [['flag', 'Announcements & flags', '/flags', 'flags'], ['gear', 'Platform settings', '/settings', null], ['users', 'Staff & roles', '/staff', 'staff'], ['file', 'Admin audit log', '/audit', 'audit']]],
];

export default function Shell({ me, path, counts = {}, onLogout, children }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [path]);
  const section = `/${path.split('/')[1] ?? ''}`;
  return (
    <div className={`hq-shell${open ? ' open' : ''}`}>
      <aside className="hq-side" aria-label="Admin navigation">
        <Brand />
        <div className="hq-env"><span><span className="dot" />Production</span><span className="ok">All systems OK</span></div>
        <nav className="hq-nav">
          {NAV.map(([group, items]) => (
            <div key={group}>
              <h4>{group}</h4>
              {items.map(([icon, label, to, key]) => (key ? (
                <Link key={to} to={to} aria-current={section === to ? 'page' : undefined}>
                  <Icon name={icon} />{label}
                  {counts[key] > 0 && <span className={`count${key === 'leads' ? ' hot' : ''}`}>{counts[key]}</span>}
                </Link>
              ) : (
                <span key={to} className="off" aria-disabled="true" aria-label={`${label} (coming in a later phase)`} title="Coming in a later phase"><Icon name={icon} />{label}</span>
              )))}
            </div>
          ))}
        </nav>
        <div className="hq-me">
          <span className="hq-avatar y">{initials(me.name)}</span>
          <div className="who"><strong>{me.name}</strong><span>{me.roleLabel} · 2FA {me.totp ? 'on' : 'off'}</span></div>
          <button type="button" onClick={onLogout} aria-label="Log out" title="Log out"><Icon name="logout" /></button>
        </div>
      </aside>
      <div className="hq-main">
        <header className="hq-top">
          <button type="button" className="hq-menu-btn" onClick={() => setOpen(true)} aria-label="Open menu"><Icon name="menu" size={18} /></button>
          <form className="hq-search" role="search" onSubmit={(e) => { e.preventDefault(); const v = e.currentTarget.q.value.trim(); go(`/shops${v ? `?q=${encodeURIComponent(v)}` : ''}`); }}>
            <Icon name="search" />
            <span className="sr">Search</span>
            <input name="q" type="search" aria-label="Search shops" placeholder="Search shops, owner name or phone, Facebook page..." />
            <kbd>⌘K</kbd>
          </form>
          <span className="tz">Asia/Dhaka</span>
          <Link to="/alerts" className="hq-bell" title="Alerts" aria-label={counts.alerts ? `Alerts, ${counts.alerts} new` : 'Alerts'}><Icon name="bell" size={18} />{counts.alerts > 0 && <span className="n">{counts.alerts}</span>}</Link>
        </header>
        <main className="hq-content">{children}</main>
      </div>
    </div>
  );
}
