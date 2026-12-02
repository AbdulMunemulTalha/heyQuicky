import { download } from '../api.js';
import { NoAccess } from '../ui.jsx';

// Until the Leads screen (Phase 1c): the sign-up leads spreadsheet. Founder only, and every export is logged.
export default function Leads({ me }) {
  const can = me.permissions.export_leads === true;
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Leads</h1>
          <p>Everyone who started signing up, with what they told us in the sign-up survey.</p>
        </div>
        {can && <div className="actions"><button type="button" className="hq-btn dark" onClick={() => download('/leads.csv')}>Export CSV</button></div>}
      </div>
      <section className="hq-card">
        {can ? (
          <div className="hq-state">
            <h3>The full Leads screen comes next</h3>
            <p>Stages, follow-ups and segments arrive in the next phase. For now, Export CSV downloads every lead. The export is saved in the audit log.</p>
          </div>
        ) : <NoAccess />}
      </section>
    </>
  );
}
