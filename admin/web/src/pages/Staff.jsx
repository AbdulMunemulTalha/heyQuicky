import { useState } from 'react';
import { api } from '../api.js';
import { initials, when } from '../format.js';
import { CopyField, Dialog, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const ROLE_TONE = { founder: 'dark', billing: 'blue', support: 'green', analyst: '' };
const AVATAR = ['y', '', 'g', 'o', 'n'];
const MARK = { true: ['yes', '✓', 'Allowed'], false: ['no', '–', 'Not allowed'], limit: ['limit', 'Limit', 'Up to the limit'], read: ['read', 'Read', 'Read-only'] };

// ACC-02 / ACC-03: staff list, invites, roles and the permission matrix.
export default function Staff({ me }) {
  const q = useApi('/staff');
  const [dialog, setDialog] = useState(null);
  const canManage = me.permissions.staff === true;
  const close = () => setDialog(null);
  const changed = () => { close(); q.reload(); };

  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Staff & roles</h1>
          <p>HeyQuicky team members who can use this console. Two-factor login is required for everyone.</p>
        </div>
        {canManage && <div className="actions"><button type="button" className="hq-btn dark" onClick={() => setDialog({ kind: 'invite' })}>Invite staff</button></div>}
      </div>
      <Loaded q={q} rows={6}>
        {(data) => (
          <>
            <section className="hq-card">
              <div className="hq-scroll">
                <div className="hq-table" style={{ '--cols': 'minmax(220px, 2.2fr) 1fr 1fr 1.3fr 1fr minmax(170px, 1.2fr)', '--min': '900px' }}>
                  <div className="hq-tr th" role="row"><span>Person</span><span>Role</span><span>2FA</span><span>Last login</span><span>Actions · 30d</span><span /></div>
                  {data.staff.map((s, i) => (
                    <div className="hq-tr" role="row" key={s.id}>
                      <span className="hq-person">
                        <span className={`hq-avatar ${AVATAR[i % AVATAR.length]}`}>{initials(s.name)}</span>
                        <span><strong>{s.name}</strong><span className="sub">{s.email}</span></span>
                      </span>
                      <span><Pill tone={ROLE_TONE[s.role]}>{s.roleLabel}</Pill></span>
                      <span>{s.status === 'invited' || !s.totp ? <span className="hq-warn">Pending setup</span> : <span className="hq-ok">On</span>}</span>
                      <span className="muted">{s.status === 'invited' ? `Invited ${when(s.invitedAt)}` : when(s.lastLoginAt)}</span>
                      <span className="num">{s.actions30d}</span>
                      <span className="cell-actions">
                        {canManage && <button type="button" className="hq-btn sm" onClick={() => setDialog({ kind: 'edit', person: s })}>Edit</button>}
                        {canManage && s.id !== me.id && <button type="button" className="hq-btn sm danger" onClick={() => setDialog({ kind: 'remove', person: s })}>Remove</button>}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <section className="hq-card">
              <div className="hq-card-head"><div className="t">
                <h2>What each role can do</h2>
                <p>Checked on the server for every screen and action, not just hidden in the menu.</p>
              </div></div>
              <div className="hq-scroll">
                <div className="hq-table" style={{ '--cols': 'minmax(240px, 2fr) repeat(4, minmax(90px, 1fr))', '--min': '720px' }}>
                  <div className="hq-tr th" role="row"><span>Permission</span>{data.roles.map((r) => <span key={r.key} style={{ textAlign: 'center' }}>{r.label}</span>)}</div>
                  {data.matrix.map((p) => (
                    <div className="hq-tr" role="row" key={p.key} style={{ minHeight: 44 }}>
                      <span>{p.label}</span>
                      {data.roles.map((r) => {
                        const [cls, text, label] = MARK[String(p[r.key])];
                        return <span key={r.key} className="hq-matrix-cell"><span className={`hq-mark ${cls}`} aria-label={label} title={label}>{text}</span></span>;
                      })}
                    </div>
                  ))}
                </div>
              </div>
              <div className="hq-foot">✓ allowed · – not allowed · Limit = up to ৳1,000 without a second approval · Read = read-only</div>
            </section>

            {dialog?.kind === 'invite' && <InviteDialog roles={data.roles} onClose={close} onDone={() => q.reload()} />}
            {dialog?.kind === 'edit' && <EditDialog person={dialog.person} roles={data.roles} onClose={close} onDone={changed} onReset={() => q.reload()} />}
            {dialog?.kind === 'remove' && <RemoveDialog person={dialog.person} onClose={close} onDone={changed} />}
          </>
        )}
      </Loaded>
    </>
  );
}

function InviteDialog({ roles, onClose, onDone }) {
  const [form, setForm] = useState({ email: '', name: '', role: 'support' });
  const [link, setLink] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api('/staff', { method: 'POST', body: form });
      setLink(r.link);
      onDone();
    });
  };
  if (link) {
    return (
      <Dialog title="Invite sent" intro={`We emailed ${form.email} a link. It works once and expires in 7 days. You can also send it yourself:`} onClose={onClose}>
        <CopyField value={link} label="Invite link" />
        <div className="row"><button type="button" className="hq-btn dark" onClick={onClose}>Done</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Invite staff" intro="They choose a password and set up 2-step login from the link." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Work email</span><input className="hq-input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoFocus /></label>
        <label className="hq-field"><span>Name</span><input className="hq-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="hq-field"><span>Role</span>
          <select className="hq-select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy}>{act.busy ? 'Sending...' : 'Send invite'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function EditDialog({ person, roles, onClose, onDone, onReset }) {
  const [form, setForm] = useState({ name: person.name, role: person.role });
  const [link, setLink] = useState('');
  const act = useAction();
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/staff/${person.id}`, { method: 'PATCH', body: form });
      toast('Saved');
      onDone();
    });
  };
  const reset = () => act.run(async () => {
    const r = await api(`/staff/${person.id}/reset`, { method: 'POST', body: { reason: 'Reset from Staff & roles' } });
    setLink(r.link);
    onReset();
  });
  if (link) {
    return (
      <Dialog title="Login reset" intro={`${person.name} is signed out everywhere. We emailed them a new link to choose a password and set up 2-step login again:`} onClose={onClose}>
        <CopyField value={link} label="Reset link" />
        <div className="row"><button type="button" className="hq-btn dark" onClick={onClose}>Done</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Edit ${person.name}`} intro={person.email} onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Name</span><input className="hq-input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="hq-field"><span>Role</span>
          <select className="hq-select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </label>
        <div className="hq-note">Lost their phone or password? Reset signs them out and sends a new setup link.</div>
        <div className="row">
          <button type="button" className="hq-btn danger" onClick={reset} disabled={act.busy} style={{ marginRight: 'auto' }}>Reset login</button>
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveDialog({ person, onClose, onDone }) {
  const act = useAction();
  const remove = () => act.run(async () => {
    await api(`/staff/${person.id}`, { method: 'DELETE' });
    toast(`${person.name} removed`);
    onDone();
  });
  return (
    <Dialog title={`Remove ${person.name}?`} intro="They are signed out at once and can't log in again. Their past actions stay in the audit log." onClose={onClose}>
      {act.error && <div className="hq-error" role="alert">{act.error}</div>}
      <div className="row">
        <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="hq-btn dark" onClick={remove} disabled={act.busy}>Remove</button>
      </div>
    </Dialog>
  );
}
