import { useEffect, useState } from 'react';
import { api, download } from '../api.js';
import { ago, when } from '../format.js';
import { go } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import { LeadWork, Nudges, Report, Segments } from './LeadsExtras.jsx';
import { LeadAlerts, WinBack } from './LeadsGrowth.jsx';

export const STAGE = { captured: 'Captured', signed_up: 'Signed up', page_connected: 'Page connected', onboarding_complete: 'Onboarded', first_ai_order: 'First AI order',
  paid: 'Paid', repeat_paid: 'Paid again', churned: 'Churned', lost: 'Lost' };
const STAGE_TONE = { captured: undefined, signed_up: 'blue', page_connected: 'blue', onboarding_complete: 'yellow', first_ai_order: 'orange', paid: 'green', repeat_paid: 'green', churned: 'red', lost: 'red' };
const TABS = [['all', 'All leads'], ['captured', 'Captured'], ['signed_up', 'Signed up'], ['page_connected', 'Page connected'], ['onboarding_complete', 'Onboarded'],
  ['first_ai_order', 'First AI order'], ['paid', 'Paid'], ['churned', 'Churned / lost']];
const SOURCE = { meta_ad: 'Meta ad', social: 'Facebook / Instagram', referral: 'Referral', search: 'Organic search', other: 'Other site', direct: 'Direct' };
const STEPS = ['Account', 'Connect page', 'Business type', 'Shop details', 'AI assistant', 'Products', 'Payments', 'Team', 'Test chat', 'Go live', 'Done'];
const ACTIVITY = { connect_failed: ['Failed', 'red'], payment_abandoned: ['Left', 'yellow'], opted_out: ['Opted out', 'red'], merged: ['Merged', undefined], field_captured: ['Typed', undefined],
  nudge_sent: ['Nudged', 'blue'], note: ['Note', undefined], call: ['Call', 'blue'] };
const FIELD = { name: 'Name', phone: 'Phone', email: 'Email', shop_name: 'Shop name' };
const PLATFORM = { messenger: 'Facebook', facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp' };

function activityText(a) {
  const m = a.meta ?? {};
  if (a.type === 'connect_failed') return `${PLATFORM[m.channel] ?? 'Page'} connect failed${m.error_code ? ` (error ${m.error_code})` : ''}`;
  if (a.type === 'payment_abandoned') return `Started a ${m.gateway ?? ''} payment of ৳${m.amount ?? '?'} and didn't finish`;
  if (a.type === 'opted_out') return `Asked not to be contacted${m.via ? ` (${m.via === 'staff' ? 'marked by staff' : `by ${m.via}`})` : ''}`;
  if (a.type === 'field_captured') return `Typed ${FIELD[m.field] ?? m.field ?? 'a field'}`;
  return a.type.replace(/_/g, ' ');
}

const VIEWS = [['leads', 'Leads'], ['segments', 'Segments'], ['nudges', 'Nudges'], ['report', 'Report']];

// Leads: stage tabs, list and detail (LD-03 to LD-14), win-back on the churned tab (LD-19), segments (LD-15, LD-16),
// nudges (LD-17) with new lead alerts (LD-20) and the report (LD-18).
export default function Leads({ me }) {
  const [view, setView] = useState('leads');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Leads</h1>
          <p>Everyone who typed their details in onboarding, from first keystroke to paying.</p>
        </div>
        {view === 'leads' && me.permissions.export_leads === true && <div className="actions"><button type="button" className="hq-btn" onClick={() => download('/leads.csv')}>Export CSV</button></div>}
      </div>
      <div className="hq-seg inline hq-view-tabs" role="tablist" aria-label="Leads view">
        {VIEWS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}>{label}</button>)}
      </div>
      {view === 'leads' && <LeadList me={me} />}
      {view === 'segments' && <Segments me={me} />}
      {view === 'nudges' && <><LeadAlerts me={me} /><Nudges me={me} /></>}
      {view === 'report' && <Report me={me} />}
    </>
  );
}

function LeadList({ me }) {
  const [f, setF] = useState({ stage: 'all', q: '', source: '', step: '', stuck: '', tag: '', owner: '', callbacks: '', page: 1 });
  // Search (HOME-08) opens a lead as /leads?lead=<id>.
  const [pick, setPick] = useState(() => new URLSearchParams(window.location.search).get('lead'));
  const [q, setQ] = useState('');
  useEffect(() => {
    const on = () => { const id = new URLSearchParams(window.location.search).get('lead'); if (id) setPick(id); };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  useEffect(() => { const t = setTimeout(() => setF((x) => (x.q === q ? x : { ...x, q, page: 1 })), 300); return () => clearTimeout(t); }, [q]);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v !== 'all')).toString();
  const list = useApi(`/leads?${qs}`);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v, page: 1 }));
  const tags = useApi('/lead-tags');
  return (
    <>
      <Loaded q={list} rows={8}>{(d) => (
        <>
          <div className="hq-stage-tabs" role="tablist" aria-label="Lead stage">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={f.stage === k} onClick={() => set('stage', k)}>
                <strong className="num">{(d.tabs[k] ?? 0).toLocaleString('en-IN')}</strong><span>{label}</span>
              </button>
            ))}
          </div>
          {f.stage === 'churned' && <WinBack me={me} />}
          <div className="hq-leads">
            <section className="hq-card hq-leads-list">
              <div className="hq-filters">
                <input className="hq-input sm" type="search" aria-label="Search leads" placeholder="Name, phone, email, shop" value={q} onChange={(e) => setQ(e.target.value)} />
                <select className="hq-select sm" aria-label="Source" value={f.source} onChange={(e) => set('source', e.target.value)}>
                  <option value="">Source: All</option>{['meta_ad', 'referral', 'search', 'direct'].map((k) => <option key={k} value={k}>{SOURCE[k]}</option>)}
                </select>
                <select className="hq-select sm" aria-label="Stopped at" value={f.step} onChange={(e) => set('step', e.target.value)}>
                  <option value="">Stopped at: Any step</option>{STEPS.map((s, i) => <option key={s} value={i + 1}>Step {i + 1} · {s}</option>)}
                </select>
                <select className="hq-select sm" aria-label="Stuck" value={f.stuck} onChange={(e) => set('stuck', e.target.value)}>
                  <option value="">Stuck: Any</option><option value="1d">Quiet 1 day+</option><option value="3d">Quiet 3 days+</option><option value="7d">Quiet 7 days+</option>
                </select>
                <select className="hq-select sm" aria-label="Owner" value={f.owner} onChange={(e) => set('owner', e.target.value)}>
                  <option value="">Owner: Anyone</option><option value="me">Mine</option><option value="none">Nobody</option>
                </select>
                {(tags.data?.tags ?? []).length > 0 && (
                  <select className="hq-select sm" aria-label="Tag" value={f.tag} onChange={(e) => set('tag', e.target.value)}>
                    <option value="">Tag: Any</option>{tags.data.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}
                  </select>
                )}
                <button type="button" className={`hq-btn sm${f.callbacks ? ' dark' : ''}`} aria-pressed={Boolean(f.callbacks)} onClick={() => set('callbacks', f.callbacks ? '' : 'due')}>Call backs due{d.callbacksDue ? ` · ${d.callbacksDue}` : ''}</button>
              </div>
              {d.leads.length === 0 ? <Empty title="No leads here">Try another stage or clear the filters.</Empty> : (
                <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.4fr) 110px 120px minmax(120px, 1fr) minmax(110px, 1fr) minmax(110px, 1fr) 80px', '--min': '900px' }}>
                  <div className="hq-tr th" role="row"><span>Lead</span><span>Phone</span><span>Stage</span><span>Stopped at</span><span>Source</span><span>Owner · last call</span><span>Last seen</span></div>
                  {d.leads.map((l) => (
                    <button type="button" className="hq-tr hq-tr-btn" role="row" key={l.id} aria-current={pick === l.id ? 'true' : undefined} onClick={() => setPick(l.id)}>
                      <span><strong>{l.name || 'No name yet'}</strong><span className="muted sub">{l.business || '-'}</span></span>
                      <span className="num">{l.phone || '-'}</span>
                      <span><Pill tone={STAGE_TONE[l.stage]}>{STAGE[l.stage] ?? l.stage}</Pill></span>
                      <span className="muted">{l.step ? `Step ${l.step.n} · ${l.step.label}` : '-'}</span>
                      <span className="muted">{SOURCE[l.source]}{l.campaign ? ` · ${l.campaign}` : ''}</span>
                      <span className="muted">{l.owner?.name ?? '-'}{l.lastCall && <span className="sub">{l.lastCall.label}</span>}{l.nextCallback && <span className="sub" style={{ color: new Date(l.nextCallback) <= new Date() ? 'var(--red)' : undefined }}>Call back {when(l.nextCallback)}</span>}</span>
                      <span className="muted">{ago(l.lastSeen)}</span>
                    </button>
                  ))}
                </div></div>
              )}
              <div className="hq-pager">
                <span className="muted">Showing {d.leads.length} of {d.total.toLocaleString('en-IN')}{d.optedOut ? ` · ${d.optedOut} opted-out leads hidden` : ''}</span>
                <span>
                  <button type="button" className="hq-btn sm" disabled={f.page <= 1} onClick={() => setF((x) => ({ ...x, page: x.page - 1 }))}>Previous</button>
                  <button type="button" className="hq-btn sm" disabled={f.page >= d.pages} onClick={() => setF((x) => ({ ...x, page: x.page + 1 }))}>Next</button>
                </span>
              </div>
            </section>
            {pick ? <LeadDetail key={pick} id={pick} me={me} onChanged={list.reload} /> : (
              <section className="hq-card hq-lead-detail"><Empty title="Pick a lead">Their journey, where they got stuck and what they fixed shows here.</Empty></section>
            )}
          </div>
        </>
      )}</Loaded>
    </>
  );
}

function LeadDetail({ id, me, onChanged }) {
  const q = useApi(`/leads/${id}`);
  const [dnc, setDnc] = useState(false);
  return (
    <section className="hq-card hq-lead-detail" aria-label="Lead detail">
      <Loaded q={q} rows={6}>{(l) => {
        const tel = l.phone ? l.phone.replace(/[^\d+]/g, '') : '';
        const wa = tel ? `https://wa.me/${tel.startsWith('+') ? tel.slice(1) : tel.startsWith('0') ? `88${tel}` : tel}` : '';
        return (
          <div className="hq-card-body" style={{ paddingTop: 16 }}>
            <div className="hq-lead-head">
              <span className="hq-avatar">{(l.name || '?').slice(0, 2).toUpperCase()}</span>
              <div className="t"><h2>{l.name || 'No name yet'}</h2><p className="muted">{l.business || 'No shop name yet'}</p></div>
              <Pill tone={STAGE_TONE[l.stage]}>{STAGE[l.stage]}</Pill>
            </div>
            {l.dnc && <div className="hq-banner red">Do not contact. {l.optedOutAt ? `Since ${when(l.optedOutAt)}.` : ''} Leave them out of calls, nudges and audiences.</div>}
            {l.duplicates.length > 0 && me.permissions.view !== true && <div className="hq-banner">Possible duplicate: {l.duplicates.map((x) => `"${x.name || 'No name'}" (${STAGE[x.stage] ?? x.stage}, ${when(x.at)})`).join(', ')} has the same phone or email.</div>}
            <div className="hq-kv two">
              <div><span>Phone</span><b>{l.phone || '-'}</b></div>
              <div><span>Email</span><b>{l.email || '-'}</b></div>
              <div><span>Source</span><b>{SOURCE[l.source]}{l.firstAttribution?.utm_campaign ? ` · ${l.firstAttribution.utm_campaign}` : ''}</b></div>
              <div><span>Landing</span><b>{[l.firstAttribution?.lang === 'bn' ? 'Bangla' : l.firstAttribution?.lang === 'en' ? 'English' : '', l.firstAttribution?.device].filter(Boolean).join(' · ') || '-'}</b></div>
              <div><span>Marketing consent</span><b style={{ color: l.consent.marketing && !l.dnc ? 'var(--green)' : 'var(--red)' }}>{l.consent.marketing && !l.dnc ? `Yes${l.consent.version ? ` · ${l.consent.version}` : ''}` : 'No'}</b>{l.consent.at && <em className="muted">Shown {when(l.consent.at)}</em>}</div>
              <div><span>Stopped at</span><b>{l.step ? `Step ${l.step.n} · ${l.step.label}` : '-'}</b></div>
            </div>
            {!l.dnc && tel && (
              <div className="hq-actions-row" style={{ marginTop: 12 }}>
                <a className="hq-btn sm dark" href={`tel:${tel}`}>Call</a>
                <a className="hq-btn sm" href={wa} target="_blank" rel="noreferrer">WhatsApp</a>
              </div>
            )}

            <LeadWork l={l} me={me} reload={() => { q.reload(); onChanged(); }} />

            <h3 className="hq-sub">Journey</h3>
            <ol className="hq-journey">
              {l.journey.map((j) => <li key={j.stage} className={j.at ? 'on' : ''}><b>{STAGE[j.stage]}</b><span className="muted">{j.at ? when(j.at) : 'Not yet'}</span></li>)}
            </ol>

            {l.fixes.length > 0 && (
              <div className="hq-note">
                <span className="muted">Fixed by the lead</span>
                {l.fixes.map((x, i) => <div key={i}>{FIELD[x.field] ?? x.field} <s className="muted">{x.from}</s> → <b>{x.to}</b><span className="muted sub">{x.source.replace(/_/g, ' ')}{x.afterMin != null ? ` · ${x.afterMin} min after first entry` : ''}</span></div>)}
              </div>
            )}

            <h3 className="hq-sub">Tries and drop-offs</h3>
            {l.activities.filter((a) => a.type !== 'field_captured').length === 0 && l.payments.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>Nothing failed or abandoned.</p> : (
              <ul className="hq-tries">
                {l.activities.filter((a) => a.type !== 'field_captured').map((a, i) => { const [label, tone] = ACTIVITY[a.type] ?? [a.type, undefined]; return <li key={i}><Pill tone={tone}>{label}</Pill><span>{activityText(a)}<span className="muted sub">{when(a.at)}</span></span></li>; })}
                {l.payments.map((p, i) => <li key={`p${i}`}><Pill tone={p.status === 'paid' ? 'green' : p.status === 'pending' ? 'yellow' : 'red'}>{p.status === 'paid' ? 'Paid' : p.status === 'pending' ? 'Pending' : 'Failed'}</Pill><span>৳{p.amount} {p.purpose === 'plan' ? 'plan' : 'top-up'} via {p.gateway}<span className="muted sub">{when(p.at)}</span></span></li>)}
              </ul>
            )}

            {l.shop && (
              <div className="hq-linked">
                <span><span className="muted sub">Linked shop</span><b>{l.shop.name}</b> · shop ID {l.shop.id}</span>
                <button type="button" className="hq-btn sm" onClick={() => go(`/shops/${l.shop.id}`)}>Open shop</button>
              </div>
            )}

            {!l.dnc && me.permissions.view === true && <button type="button" className="hq-btn sm danger block" style={{ marginTop: 16 }} onClick={() => setDnc(true)}>Do not contact</button>}
            {dnc && <DncDialog lead={l} onClose={() => setDnc(false)} onDone={() => { setDnc(false); q.reload(); onChanged(); }} />}
          </div>
        );
      }}</Loaded>
    </section>
  );
}

function DncDialog({ lead, onClose, onDone }) {
  const act = useAction();
  const [reason, setReason] = useState('');
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/leads/${lead.id}/dnc`, { method: 'POST', body: { reason } });
      toast(`${lead.name || 'This lead'} won't be contacted again`);
      onDone();
    });
  };
  return (
    <Dialog title="Do not contact" intro="They drop out of calls, nudges, exports and Meta audiences for good. This can't be undone here." onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <label className="hq-field"><span>Why (optional)</span><input className="hq-input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Asked on the phone not to call again" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button type="submit" className="hq-btn danger" disabled={act.busy}>Do not contact</button></div>
      </form>
    </Dialog>
  );
}
