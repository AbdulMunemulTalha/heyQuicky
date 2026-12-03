import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Icon } from './icons.jsx';
import { go } from './router.jsx';

// HOME-08: the top-bar search. Opens with ⌘K / Ctrl+K, groups results by type (5 each), arrow keys move, Enter opens.
export default function Search() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef(null);
  const box = useRef(null);

  useEffect(() => {
    const key = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select(); setOpen(true); }
    };
    const click = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', key);
    document.addEventListener('mousedown', click);
    return () => { window.removeEventListener('keydown', key); document.removeEventListener('mousedown', click); };
  }, []);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setRes(null); return undefined; }
    let live = true;
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const r = await api(`/search?q=${encodeURIComponent(text)}`);
        if (live) { setRes(r); setAt(0); }
      } catch { if (live) setRes({ groups: [], failed: true }); } finally { if (live) setBusy(false); }
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const items = (res?.groups ?? []).flatMap((g) => g.items);
  const pick = (item) => { setOpen(false); setQ(''); setRes(null); input.current?.blur(); go(item.to); };
  const onKey = (e) => {
    if (e.key === 'Escape') { setOpen(false); input.current?.blur(); return; }
    if (!items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((at + 1) % items.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setAt((at - 1 + items.length) % items.length); }
    if (e.key === 'Enter') { e.preventDefault(); pick(items[at]); }
  };
  let n = -1;
  const show = open && q.trim().length >= 2;
  return (
    <div className="hq-search-wrap" ref={box}>
      <form className="hq-search" role="search" onSubmit={(e) => e.preventDefault()}>
        <Icon name="search" />
        <input ref={input} name="q" type="search" autoComplete="off" aria-label="Search everything" aria-expanded={show} aria-controls="hq-search-results"
          aria-activedescendant={show && items.length ? `hq-sr-${at}` : undefined}
          placeholder="Search shops, owner phone, Facebook page, order ID, TrxID..." value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
        <kbd>⌘K</kbd>
      </form>
      {show && (
        <div className="hq-search-pop" id="hq-search-results" role="listbox" aria-label="Search results">
          {busy && !res && <p className="hq-search-empty">Searching...</p>}
          {res?.failed && <p className="hq-search-empty">Search failed. Try again.</p>}
          {res && !res.failed && res.groups.length === 0 && <p className="hq-search-empty">Nothing found for "{q.trim()}"</p>}
          {res?.groups.map((g) => (
            <div key={g.key} className="hq-search-group">
              <h5>{g.label}</h5>
              {g.items.map((item) => {
                n += 1;
                const i = n;
                return (
                  <button key={i} id={`hq-sr-${i}`} type="button" role="option" aria-selected={i === at} className="hq-search-item"
                    onMouseEnter={() => setAt(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(item)}>
                    <strong>{item.title}</strong><span>{item.sub}</span>
                  </button>
                );
              })}
            </div>
          ))}
          <p className="hq-search-foot">↑ ↓ to move · Enter to open · Esc to close</p>
        </div>
      )}
    </div>
  );
}
