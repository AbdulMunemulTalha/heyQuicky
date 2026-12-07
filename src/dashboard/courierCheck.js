import { decryptSecret } from '../secrets.js';
import { FRAUD_COURIERS, shopCourierCheck } from '../adapters/courierFraud.js';

// CRM-02 · "Before you ship": where a phone's courier record comes from.
//   1. A paid fraud-check service, when the server has one (FRAUDCHECK_API_URL).
//   2. The shop's own connected Steadfast and Pathao accounts.
//   3. Sample data (marked as such on screen) when the shop has neither, or in DRY_RUN.
export async function courierRecord(db, config, adapters, workspaceId, phone, fetchImpl = fetch) {
  if (adapters.fraud.mode === 'real') return adapters.fraud.check(phone);
  if (!config?.dryRun) {
    const accounts = (await db.courierAccounts.find({ workspace_id: workspaceId, connected: true, courier: { $in: FRAUD_COURIERS } }).lean())
      .map((a) => {
        try { return { courier: a.courier, creds: JSON.parse(decryptSecret(a.credentials, config.tokenKey)) }; } catch { return null; }
      }).filter(Boolean);
    if (accounts.length) return shopCourierCheck(accounts, phone, fetchImpl);
  }
  return adapters.fraud.check(phone);
}
