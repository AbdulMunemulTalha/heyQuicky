import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { go, usePath } from './router.jsx';
import Shell from './Shell.jsx';
import { Skeleton, Toasts } from './ui.jsx';
import Login from './pages/Login.jsx';
import Invite from './pages/Invite.jsx';
import Staff from './pages/Staff.jsx';
import Audit from './pages/Audit.jsx';
import Billing from './pages/Billing.jsx';
import Flags from './pages/Flags.jsx';
import Leads from './pages/Leads.jsx';
import Shops from './pages/Shops.jsx';
import Home from './pages/Home.jsx';
import AiCost from './pages/AiCost.jsx';
import Health from './pages/Health.jsx';
import Alerts from './pages/Alerts.jsx';
import AiQuality from './pages/AiQuality.jsx';
import Funnel from './pages/Funnel.jsx';
import Commerce from './pages/Commerce.jsx';
import Revenue from './pages/Revenue.jsx';
import Abuse from './pages/Abuse.jsx';
import Support from './pages/Support.jsx';
import Settings from './pages/Settings.jsx';
import Adoption from './pages/Adoption.jsx';

const PAGES = { '/staff': Staff, '/audit': Audit, '/billing': Billing, '/flags': Flags, '/leads': Leads, '/shops': Shops, '/': Home, '/ai-cost': AiCost, '/health': Health, '/alerts': Alerts, '/ai-quality': AiQuality, '/abuse': Abuse, '/funnel': Funnel, '/commerce': Commerce, '/revenue': Revenue, '/support': Support, '/settings': Settings, '/adoption': Adoption };

export default function App() {
  const path = usePath();
  const [me, setMe] = useState(undefined);
  const [counts, setCounts] = useState({});

  const loadMe = useCallback(() => api('/auth/me').then((r) => setMe(r.staff)).catch(() => setMe(null)), []);
  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => {
    const out = () => setMe(null);
    window.addEventListener('admin:signed-out', out);
    return () => window.removeEventListener('admin:signed-out', out);
  }, []);

  // Live badge counts for the screens that exist so far.
  const loadCounts = useCallback(async () => {
    try {
      const [failed, plans, alerts, support] = await Promise.all([api('/billing/failed'), api('/billing/plan-requests'), api('/alerts/count'), api('/support/tickets?view=mine').catch(() => null)]);
      setCounts({ billing: failed.topups.length + plans.requests.length, alerts: alerts.open, support: support?.kpis.open ?? 0 });
    } catch { /* badges are a nicety */ }
  }, []);
  useEffect(() => {
    if (!me) return undefined;
    loadCounts();
    window.addEventListener('admin:changed', loadCounts);
    const t = setInterval(loadCounts, 60_000);
    return () => { window.removeEventListener('admin:changed', loadCounts); clearInterval(t); };
  }, [me, loadCounts]);

  useEffect(() => {
    if (me && path === '/login') go('/', { replace: true });
  }, [me, path]);

  let page;
  if (path.startsWith('/invite')) page = <Invite onDone={(staff) => { setMe(staff); go('/', { replace: true }); }} />;
  else if (me === undefined) page = <div className="hq-login"><Skeleton rows={3} /></div>;
  else if (!me) page = <Login onDone={(staff) => setMe(staff)} />;
  else {
    const Page = PAGES[`/${path.split('/')[1]}`];
    const logout = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); setMe(null); go('/login', { replace: true }); };
    page = (
      <Shell me={me} path={path} counts={counts} onLogout={logout}>
        {Page ? <Page key={Page === Shops ? path : undefined} me={me} /> : <div className="hq-state"><h3>Not built yet</h3><p>This screen arrives in a later phase.</p></div>}
      </Shell>
    );
  }
  return <div className="hq-admin">{page}<Toasts /></div>;
}
