import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

// Load data from the admin API with loading / error / reload.
export function useApi(path) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await api(path);
      if (n === seq.current) setState({ loading: false, data, error: null });
    } catch (error) {
      if (n === seq.current) setState({ loading: false, data: null, error });
    }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load };
}

export function Skeleton({ rows = 5 }) {
  return <div className="hq-skel" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;
}

export function Empty({ title, children }) {
  return <div className="hq-state"><h3>{title}</h3>{children && <p>{children}</p>}</div>;
}

export function Failed({ error, onRetry }) {
  if (error?.status === 403) return <NoAccess />;
  return (
    <div className="hq-state" role="alert">
      <h3>This didn't load</h3>
      <p>{error?.message ?? 'Something went wrong.'}</p>
      {onRetry && <button type="button" className="hq-btn" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function NoAccess() {
  return (
    <div className="hq-state">
      <h3>You don't have access</h3>
      <p>Your role can't open this. Ask a Founder if you need it.</p>
    </div>
  );
}

// Shows loading, error or the children for one useApi() result.
export function Loaded({ q, rows, children }) {
  if (q.loading && !q.data) return <Skeleton rows={rows} />;
  if (q.error) return <Failed error={q.error} onRetry={q.reload} />;
  return children(q.data);
}

export function Pill({ tone, children }) {
  return <span className={`hq-pill ${tone ?? ''}`}>{children}</span>;
}

export function Dialog({ title, intro, onClose, children, wide = false }) {
  useEffect(() => {
    const on = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="hq-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`hq-dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {intro && <p>{intro}</p>}
        {children}
      </div>
    </div>
  );
}

// Copy a link: a read-only field and a Copy button.
export function CopyField({ value, label = 'Link' }) {
  const [done, setDone] = useState(false);
  return (
    <div className="hq-copy">
      <input className="hq-input" readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
      <button type="button" className="hq-btn" onClick={async () => { await navigator.clipboard?.writeText(value); setDone(true); }}>{done ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

let toastTimer;
export function toast(text) {
  window.dispatchEvent(new CustomEvent('admin:toast', { detail: text }));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => window.dispatchEvent(new CustomEvent('admin:toast', { detail: '' })), 3200);
}

export function Toasts() {
  const [text, setText] = useState('');
  useEffect(() => {
    const on = (e) => setText(e.detail);
    window.addEventListener('admin:toast', on);
    return () => window.removeEventListener('admin:toast', on);
  }, []);
  return text ? <div className="hq-toast" role="status">{text}</div> : null;
}

// Runs an async action with a busy flag and an error message.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (fn) => {
    setBusy(true);
    setError('');
    try { return await fn(); } catch (err) { setError(err.message); return undefined; } finally { setBusy(false); }
  }, []);
  return { busy, error, setError, run };
}
