import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAction } from '../ui.jsx';
import { CodeStep, LoginFrame } from './Login.jsx';

// An invite link (/invite#token): choose a password, then set up 2-step login.
export default function Invite({ onDone }) {
  const [token] = useState(() => window.location.hash.slice(1));
  const [invite, setInvite] = useState(undefined);
  const [setup, setSetup] = useState(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const act = useAction();

  useEffect(() => {
    // Keep the token out of the address bar and history once it's read.
    window.history.replaceState({}, '', '/invite');
    if (!token) { setInvite(null); return; }
    api(`/auth/invite/${encodeURIComponent(token)}`).then((r) => { setInvite(r); setName(r.name ?? ''); }).catch(() => setInvite(null));
  }, [token]);

  if (setup) return <LoginFrame><CodeStep setup={setup} onDone={onDone} /></LoginFrame>;

  const submit = (e) => {
    e.preventDefault();
    if (password !== again) { act.setError("The two passwords don't match"); return; }
    act.run(async () => setSetup(await api('/auth/invite', { method: 'POST', body: { token, password, name } })));
  };

  return (
    <LoginFrame>
      {invite === undefined ? <div className="hq-login-card"><p>Checking your invite...</p></div> : invite === null ? (
        <div className="hq-login-card">
          <h1>This link doesn't work</h1>
          <p>It has expired or was already used. Ask a Founder to send you a new invite.</p>
        </div>
      ) : (
        <form className="hq-login-card" onSubmit={submit}>
          <h1>Join the admin console</h1>
          <p>You're invited as <strong>{invite.role}</strong> with {invite.email}. Choose a password, then set up 2-step login.</p>
          {act.error && <div className="hq-error" role="alert">{act.error}</div>}
          <label className="hq-field"><span>Your name</span>
            <input className="hq-input" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
          <label className="hq-field"><span>Password (at least 12 characters)</span>
            <input className="hq-input" type="password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </label>
          <label className="hq-field"><span>Type it again</span>
            <input className="hq-input" type="password" minLength={12} required value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
          </label>
          <input type="hidden" autoComplete="username" value={invite.email} readOnly />
          <button className="hq-btn dark block" disabled={act.busy}>{act.busy ? 'Saving...' : 'Continue'}</button>
        </form>
      )}
    </LoginFrame>
  );
}
