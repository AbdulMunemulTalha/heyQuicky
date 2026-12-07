import { Suspense, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { SocketContext } from '../components/common.jsx';
import { dash, setUnauthorizedHandler } from './lib/api.js';
import { I18n, makeT } from './lib/i18n.js';
import { Dash } from './lib/context.js';
import { match, navigate, useLocation } from './lib/router.jsx';
import { Sidebar, Topbar, MobileTabs } from './Shell.jsx';
import { SystemBanners } from './SystemBanners.jsx';
import { startPwa } from './lib/pwa.js';
import { installErrorCapture } from './lib/errors.js';
import { ErrorBoundary } from './ui/ErrorBoundary.jsx';
import { Drawer, Empty, ErrorState, Skeleton, Toasts, toast } from './ui/kit.jsx';
import './dashboard.css';
import { ModuleOff } from './screens/Modules.jsx';

// Screens load on demand so the first paint stays small. Paths are under /app.
const screens = {
  overview: lazy(() => import('./screens/Overview.jsx')),
  inbox: lazy(() => import('./screens/Inbox.jsx')),
  comments: lazy(() => import('./screens/Comments.jsx')),
  orders: lazy(() => import('./screens/Orders.jsx')),
  orderDetail: lazy(() => import('./screens/OrderDetail.jsx')),
  orderForm: lazy(() => import('./screens/OrderForm.jsx')),
  customers: lazy(() => import('./screens/Customers.jsx')),
  growth: lazy(() => import('./screens/Growth.jsx')),
  saved: lazy(() => import('./screens/SavedReplies.jsx')),
  agent: lazy(() => import('./screens/Agent.jsx')),
  training: lazy(() => import('./screens/Training.jsx')),
  tickets: lazy(() => import('./screens/Tickets.jsx')),
  posts: lazy(() => import('./screens/Posts.jsx')),
  sizeCharts: lazy(() => import('./screens/SizeCharts.jsx')),
  coupons: lazy(() => import('./screens/Coupons.jsx')),
  payments: lazy(() => import('./screens/Payments.jsx')),
  segments: lazy(() => import('./screens/Segments.jsx')),
  team: lazy(() => import('./screens/Team.jsx')),
  catalog: lazy(() => import('./screens/Catalog.jsx')),
  product: lazy(() => import('./screens/ProductForm.jsx')),
  analytics: lazy(() => import('./screens/Analytics.jsx')),
  settings: lazy(() => import('./screens/Settings.jsx')),
  money: lazy(() => import('./screens/Money.jsx')),
  profile: lazy(() => import('./screens/Profile.jsx')),
  modules: lazy(() => import('./screens/Modules.jsx')),
  integrations: lazy(() => import('./screens/Integrations.jsx')),
  waTemplates: lazy(() => import('./screens/WaTemplates.jsx')),
  bookings: lazy(() => import('./screens/Bookings.jsx')),
  leads: lazy(() => import('./screens/Leads.jsx')),
  content: lazy(() => import('./screens/Content.jsx')),
  plan: lazy(() => import('./screens/Plan.jsx')),
  deliveryUpdates: lazy(() => import('./screens/DeliveryUpdates.jsx')),
  notifySettings: lazy(() => import('./screens/NotificationSettings.jsx')),
  placeholder: lazy(() => import('./screens/Placeholder.jsx')),
};
const overlays = {
  testChat: lazy(() => import('./screens/TestChat.jsx')),
  search: lazy(() => import('./screens/Search.jsx')),
  products: lazy(() => import('./screens/SendProducts.jsx')),
  notifications: lazy(() => import('./screens/Notifications.jsx')),
  teach: lazy(() => import('./screens/Teach.jsx')),
  why: lazy(() => import('./screens/Why.jsx')),
  newTicket: lazy(() => import('./screens/Tickets.jsx').then((m) => ({ default: m.NewTicket }))),
  brands: lazy(() => import('./screens/Brands.jsx')),
  help: lazy(() => import('./screens/Help.jsx')),
};

const G_KEYS = { H: '/', I: '/inbox', O: '/orders', C: '/customers', F: '/growth', S: '/saved-replies', A: '/agent', P: '/catalog', R: '/analytics', T: '/settings' };

const ROUTES = [
  ['/', 'overview'],
  ['/inbox', 'inbox', { flush: true }],
  ['/inbox/:id', 'inbox', { flush: true }],
  ['/comments', 'comments', { flush: true }],
  ['/comments/:postId', 'comments', { flush: true }],
  ['/orders', 'orders'],
  ['/orders/new', 'orderForm'],
  ['/orders/money', 'money'],
  ['/orders/chase', 'money'],
  ['/orders/:n/edit', 'orderForm'],
  ['/orders/:n', 'orderDetail'],
  ['/customers', 'customers'],
  ['/customers/segments', 'segments'],
  ['/customers/:id', 'customers'],
  ['/growth', 'growth'],
  ['/growth/leads', 'leads'],
  ['/growth/not-ordered', 'leads'],
  ['/content', 'content'],
  ['/coupons', 'coupons'],
  ['/payments', 'payments'],
  ['/saved-replies', 'saved'],
  ['/agent', 'agent'],
  ['/agent/training', 'training'],
  ['/tickets', 'tickets'],
  ['/tickets/:n', 'tickets'],
  ['/catalog', 'catalog'],
  ['/catalog/posts', 'posts'],
  ['/catalog/size-charts', 'sizeCharts'],
  ['/catalog/new', 'product'],
  ['/catalog/:id', 'product'],
  ['/analytics', 'analytics'],
  ['/profile', 'profile'],
  ['/settings', 'settings'],
  ['/settings/channels', 'settings'],
  ['/settings/courier', 'settings'],
  ['/settings/delivery-updates', 'deliveryUpdates'],
  ['/settings/payments', 'settings'],
  ['/settings/team', 'team'],
  ['/settings/audit', 'team'],
  ['/settings/notifications', 'notifySettings'],
  ['/settings/modules', 'modules'],
  ['/settings/integrations', 'integrations'],
  ['/settings/whatsapp-templates', 'waTemplates'],
  ['/bookings', 'bookings'],
  ['/settings/plan', 'plan'],
];

function pick(path) {
  for (const [pattern, key, opts] of ROUTES) {
    const params = match(pattern, path);
    if (params) return { key, params, flush: Boolean(opts?.flush) };
  }
  return { key: 'placeholder', params: {} };
}

const LANG_KEY = 'quicky:lang';
const THEME_KEY = 'quicky:theme';

function useDeviceDark() {
  const query = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null;
  const [dark, setDark] = useState(Boolean(query?.matches));
  useEffect(() => {
    if (!query) return undefined;
    const on = (e) => setDark(e.matches);
    query.addEventListener?.('change', on);
    return () => query.removeEventListener?.('change', on);
  }, [query]);
  return dark;
} // UX-02: remembered so the loading screen doesn't flash light
// Which module each page belongs to (UX-07).
const SCREEN_MODULE = { tickets: 'tickets', growth: 'growth', leads: 'growth', content: 'content', coupons: 'coupons', payments: 'payments', catalog: 'catalog', posts: 'catalog', sizeCharts: 'catalog', product: 'catalog', deliveryUpdates: 'courier' };

export function Dashboard({ onSignOut }) {
  const socket = useContext(SocketContext);
  const { path, query } = useLocation();
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);
  const [lang, setLang] = useState(() => localStorage.getItem(LANG_KEY) || 'en');
  const [overlay, setOverlay] = useState(null); // { name, props }
  const [menuOpen, setMenuOpen] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);

  const load = useCallback(async () => {
    try {
      const data = await dash('/me');
      setMe(data);
      setError(null);
      if (!localStorage.getItem(LANG_KEY)) setLang(data.user.language);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => { startPwa(); installErrorCapture(); }, []);

  useEffect(() => {
    setUnauthorizedHandler(onSignOut);
    load();
    dash('/auth/ping', { method: 'POST' }).catch(() => {});
  }, [load, onSignOut]);

  const refreshBadges = useCallback(() => {
    dash('/badges').then((badges) => setMe((m) => (m ? { ...m, badges } : m))).catch(() => {});
  }, []);

  // Live updates: badge counts follow new chats, orders and notifications without a refresh.
  useEffect(() => {
    if (!socket) return undefined;
    const events = ['conversation', 'order', 'notification', 'unanswered', 'ticket', 'payment'];
    events.forEach((e) => socket.on(e, refreshBadges));
    const onWorkspace = (patch) => setMe((m) => (m ? { ...m, workspace: { ...m.workspace, ...patch } } : m));
    socket.on('workspace', onWorkspace);
    socket.on('modules', load);
    const onNotification = (n) => { if (n.userId === meId.current) toast(n.title, 'dark'); };
    socket.on('notification', onNotification);
    return () => { events.forEach((e) => socket.off(e, refreshBadges)); socket.off('workspace', onWorkspace); socket.off('modules', load); socket.off('notification', onNotification); };
  }, [socket, refreshBadges, load]);
  const meId = useRef(null);
  meId.current = me?.user?.id ?? null;

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // ⌘K / Ctrl+K and "/" open universal search (INB-05, UX-06); "G then a letter" jumps to a page
  // (the same letters the search panel shows under "Go to", see GO_TO in screens/Search.jsx).
  useEffect(() => {
    let gAt = 0;
    const onKey = (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setOverlay({ name: 'search', props: {} });
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toUpperCase();
      if (key === 'G') { gAt = Date.now(); return; }
      if (gAt && Date.now() - gAt < 1200 && G_KEYS[key]) { e.preventDefault(); gAt = 0; setOverlay(null); navigate(G_KEYS[key]); }
      gAt = 0;
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const t = useMemo(() => makeT(lang), [lang]);

  const setLanguage = useCallback((next) => {
    setLang(next);
    localStorage.setItem(LANG_KEY, next);
    dash('/prefs', { method: 'PATCH', body: { language: next } }).catch(() => {});
  }, []);

  // UX-02: light / dark / match my device, "match" follows the device as it changes (e.g. at sunset).
  const deviceDark = useDeviceDark();
  const choice = me?.user.theme ?? localStorage.getItem(THEME_KEY) ?? 'light';
  const theme = choice === 'system' ? (deviceDark ? 'dark' : 'light') : choice === 'dark' ? 'dark' : 'light';
  useEffect(() => { if (me?.user.theme) localStorage.setItem(THEME_KEY, me.user.theme); }, [me?.user.theme]);
  const setTheme = useCallback((next) => {
    setMe((m) => (m ? { ...m, user: { ...m.user, theme: next } } : m));
    localStorage.setItem(THEME_KEY, next);
    dash('/prefs', { method: 'PATCH', body: { theme: next } }).catch(() => {});
  }, []);

  const ctx = useMemo(() => me && ({
    me, setMe, t, socket, query, reload: load, refreshBadges,
    badges: me.badges,
    can: (action) => me.can.includes(action),
    openOverlay: (name, props = {}) => setOverlay({ name, props }),
    closeOverlay: () => setOverlay(null),
    setLanguage,
    theme, setTheme,
    signOut: onSignOut,
  }), [me, t, socket, query, load, refreshBadges, setLanguage, onSignOut, theme, setTheme]);

  if (!me) {
    return (
      <div id="dash" lang={lang} data-theme={theme}>
        {error ? <div style={{ paddingTop: 80 }}><I18n.Provider value={t}><ErrorState thing="The dashboard" error={error} onRetry={load} /></I18n.Provider></div>
          : <div className="shell"><div className="sidebar" /><div className="content" style={{ paddingTop: 80 }}><Skeleton w="40%" h={28} /><br /><Skeleton h={120} r={12} /></div></div>}
      </div>
    );
  }

  const { key, params, flush } = pick(path);
  // A page whose module is switched off (Settings → Modules) shows a short note instead.
  const offModule = SCREEN_MODULE[key] && me.workspace.modules[SCREEN_MODULE[key]] === false ? SCREEN_MODULE[key] : null;
  const Screen = offModule ? () => <ModuleOff module={offModule} /> : screens[key];
  const Overlay = overlay && overlays[overlay.name];

  // On phones, a chat, an order or a form opens full screen (frames 19c, 19e).
  const focusScreen = (key === 'inbox' && Boolean(params.id)) || ['orderDetail', 'orderForm', 'product'].includes(key);
  return (
    <I18n.Provider value={t}>
      <Dash.Provider value={ctx}>
        <div id="dash" lang={lang} data-theme={theme} className={focusScreen ? 'focus' : undefined}>
          <a href="#main" className="skip">{t('shell.skip')}</a>
          {offline && <div className="offline-bar" role="status"><span className="dot yellow" />{t('state.offline.bar')} <span className="offline-sub">{t('state.offline.title')}</span>
            <button type="button" onClick={() => window.location.reload()}>{t('state.offline.retry')}</button></div>}
          <div className="shell">
            <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} />
            <div className="main">
              <Topbar onMenu={() => setMenuOpen(true)} />
              <main id="main" className={`content${flush ? ' flush' : ''}`} tabIndex={-1}>
                <SystemBanners />
                <ErrorBoundary resetKey={path}>
                  <Suspense fallback={<div><Skeleton w="30%" h={28} /><br /><Skeleton h={160} r={12} /></div>}>
                    <Screen params={params} query={query} path={path} />
                  </Suspense>
                </ErrorBoundary>
              </main>
            </div>
          </div>
          <MobileTabs onMore={() => setMenuOpen(true)} />
          {menuOpen && <div className="drawer-backdrop" style={{ zIndex: 65 }} onClick={() => setMenuOpen(false)} />}
          {overlay && (Overlay
            ? <ErrorBoundary resetKey={overlay.name}><Suspense fallback={null}><Overlay {...overlay.props} onClose={() => setOverlay(null)} /></Suspense></ErrorBoundary>
            : <Drawer title={t(`overlay.${overlay.name}`)} onClose={() => setOverlay(null)}><Empty icon="sparkle" title={t('state.comingSoon')} /></Drawer>)}
          <Toasts />
        </div>
      </Dash.Provider>
    </I18n.Provider>
  );
}

export { screens, overlays, ROUTES };
