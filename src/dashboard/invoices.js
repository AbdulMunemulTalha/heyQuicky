import { randomBytes } from 'node:crypto';
import { Router } from 'express';

// BC-08: an invoice for every paid HeyQuicky payment (plan or AI credit top-up). The invoice is a
// public page behind an unguessable link (/i/:token), English and Bangla, that prints to PDF from
// the browser. The owner gets it by email (Resend); staff can resend it or send the link on WhatsApp.

const HOUR = 3_600_000;
// Payments paid longer ago than this get an invoice but no email (so turning invoices on doesn't
// email every shop about old payments).
const EMAIL_WINDOW = 48 * HOUR;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const bnNum = (s) => String(s).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
const day = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d));
const GATEWAY = { bkash: 'bKash', nagad: 'Nagad', card: 'Card', sslcommerz: 'Card (SSLCommerz)', manual: 'Bank or manual' };
const PLAN = { starter: 'Starter', growth: 'Growth', pro: 'Pro', business: 'Business' };

export const invoiceNumber = (id, paidAt) => `HQ-${new Date(new Date(paidAt).getTime() + 6 * HOUR).getUTCFullYear()}-${String(id).padStart(6, '0')}`;
export const invoiceUrl = (config, token) => `${config?.publicUrl || ''}/i/${token}`;
export const itemOf = (payment, plan) => (payment.purpose === 'plan'
  ? { en: `HeyQuicky ${PLAN[plan] ?? plan ?? ''} plan`.replace(/\s+/g, ' ').trim(), bn: `HeyQuicky ${PLAN[plan] ?? plan ?? ''} প্ল্যান`.replace(/\s+/g, ' ').trim() }
  : { en: 'AI credit top-up', bn: 'এআই ক্রেডিট টপ-আপ' });

async function ownerOf(db, shopId) {
  return (await db.users.findOne({ workspace_id: shopId, role: 'owner' }, { name: 1, email: 1, phone: 1 }).lean())
    ?? db.users.findOne({ workspace_id: shopId }, { name: 1, email: 1, phone: 1 }).sort({ _id: 1 }).lean();
}

function emailText(inv, config) {
  const url = invoiceUrl(config, inv.token);
  return [
    `Hi ${inv.owner_name || 'there'},`,
    '',
    `Thank you for your payment of BDT ${money(inv.amount_bdt)} for ${inv.item}.`,
    `Invoice ${inv.number}: ${url}`,
    'Open the link to see or print it (Print, then Save as PDF).',
    '',
    `আপনার ${bnNum(money(inv.amount_bdt))} টাকার পেমেন্টের জন্য ধন্যবাদ। চালান ${inv.number}: ${url}`,
    '',
    `${config?.legal?.entity ?? 'PixHeads'}, ${config?.legal?.address ?? ''}`,
  ].join('\n');
}

// Emails one invoice and writes the result on it. by: staff name or 'auto'.
export async function emailInvoice(db, inv, { email, config, by = 'auto' }) {
  const at = new Date();
  if (!inv.owner_email) {
    await db.invoices.updateOne({ _id: inv._id }, { $set: { email_status: 'no_email', email_error: '' }, $push: { sends: { at, via: 'email', by, ok: false } } });
    return 'no_email';
  }
  try {
    await email.send({ to: inv.owner_email, subject: `HeyQuicky invoice ${inv.number}`, text: emailText(inv, config) });
    await db.invoices.updateOne({ _id: inv._id }, { $set: { email_status: 'emailed', email_error: '' }, $push: { sends: { at, via: 'email', by, ok: true } } });
    return 'emailed';
  } catch (err) {
    await db.invoices.updateOne({ _id: inv._id }, { $set: { email_status: 'failed', email_error: String(err.message).slice(0, 200) }, $push: { sends: { at, via: 'email', by, ok: false } } });
    return 'failed';
  }
}

// Creates the missing invoices (and emails the new ones). Runs every minute from the admin job.
export async function issueInvoices(db, { email = null, config = {}, now = new Date(), limit = 50 } = {}) {
  const todo = await db.platformPayments.aggregate([
    { $match: { status: { $in: ['paid', 'refunded'] } } },
    { $lookup: { from: 'invoices', localField: '_id', foreignField: 'payment_id', as: 'inv' } },
    { $match: { inv: { $size: 0 } } },
    { $sort: { _id: 1 } },
    { $limit: limit },
  ]);
  let made = 0;
  for (const p of todo) {
    const [shop, owner] = await Promise.all([db.workspaces.findById(p.shop_id, { name: 1, plan: 1 }).lean(), ownerOf(db, p.shop_id)]);
    const paidAt = p.updated_at ?? p.created_at;
    const id = await db.nextId('invoices');
    const item = itemOf(p, shop?.plan);
    let inv;
    try {
      inv = (await db.invoices.create({
        _id: id, number: invoiceNumber(id, paidAt), payment_id: p._id, shop_id: p.shop_id, shop_name: shop?.name ?? '',
        owner_name: owner?.name ?? '', owner_email: owner?.email ?? '', owner_phone: owner?.phone ?? '',
        item: item.en, amount_bdt: p.amount_bdt, gateway: p.gateway, trx_id: p.trx_id, paid_at: paidAt,
        token: randomBytes(18).toString('base64url'),
      })).toObject();
    } catch (err) {
      if (err?.code === 11000) continue; // another server made it
      throw err;
    }
    made++;
    if (email && now - new Date(paidAt) <= EMAIL_WINDOW) await emailInvoice(db, inv, { email, config });
  }
  return made;
}

// The invoice page, both languages on one page so it works for the owner and their accountant.
export function invoiceHtml(inv, config = {}, { refunded = false, plan = null } = {}) {
  const legal = config.legal ?? {};
  const bnItem = itemOf({ purpose: inv.item === 'AI credit top-up' ? 'topup' : 'plan' }, plan).bn;
  const row = (en, bn, value) => `<tr><th>${esc(en)}<span class="bn">${esc(bn)}</span></th><td>${value}</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Invoice ${esc(inv.number)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f4f2;font:15px/1.5 system-ui,-apple-system,"Segoe UI","Noto Sans Bengali",sans-serif;color:#1b1b1b}
.page{max-width:720px;margin:24px auto;background:#fff;border:1px solid #e3e3df;border-radius:12px;padding:32px}
header{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;border-bottom:1px solid #e3e3df;padding-bottom:20px}
h1{margin:0;font-size:22px}.muted{color:#6b6b66;font-size:13px}.bn{display:block;color:#6b6b66;font-size:13px;font-weight:400}
table{width:100%;border-collapse:collapse;margin-top:20px}th,td{text-align:left;padding:10px 0;border-bottom:1px solid #efefeb;vertical-align:top}
th{width:42%;font-weight:600}.total td,.total th{font-size:18px;border-bottom:0}.stamp{display:inline-block;margin-top:8px;padding:2px 10px;border-radius:99px;font-size:12px;font-weight:600;background:#e6f4ea;color:#1e6b34}
.stamp.refunded{background:#fdecea;color:#a3261b}footer{margin-top:28px;font-size:12px;color:#6b6b66}
.print{margin:0 auto 24px;display:block;padding:10px 18px;border-radius:8px;border:1px solid #1b1b1b;background:#1b1b1b;color:#fff;font:inherit;cursor:pointer}
@media print{body{background:#fff}.page{border:0;margin:0;padding:0}.print{display:none}}
@media (max-width:560px){.page{margin:0;border-radius:0;padding:20px}header{flex-direction:column}}
</style></head><body>
<main class="page">
<header>
  <div><h1>Invoice <span class="bn" style="display:inline">· চালান</span></h1><div class="muted">${esc(inv.number)}</div>
  <span class="stamp${refunded ? ' refunded' : ''}">${refunded ? 'Refunded · ফেরত দেওয়া হয়েছে' : 'Paid · পরিশোধিত'}</span></div>
  <div style="text-align:right"><strong>HeyQuicky</strong><div class="muted">${esc(legal.entity ?? 'PixHeads')}</div><div class="muted">${esc(legal.address ?? '')}</div><div class="muted">${esc(legal.supportEmail ?? '')}</div></div>
</header>
<table>
${row('Billed to', 'যার নামে', `<strong>${esc(inv.shop_name)}</strong>${inv.owner_name ? `<div class="muted">${esc(inv.owner_name)}</div>` : ''}${inv.owner_email ? `<div class="muted">${esc(inv.owner_email)}</div>` : ''}`)}
${row('Date paid', 'পরিশোধের তারিখ', esc(day(inv.paid_at)))}
${row('Item', 'বিবরণ', `${esc(inv.item)}<span class="bn">${esc(bnItem)}</span>`)}
${row('Payment method', 'পেমেন্টের মাধ্যম', esc(GATEWAY[inv.gateway] ?? inv.gateway))}
${row('Transaction ID', 'ট্রানজেকশন আইডি', esc(inv.trx_id || '-'))}
<tr class="total"><th>Total<span class="bn">মোট</span></th><td><strong>BDT ${money(inv.amount_bdt)}</strong><span class="bn">${bnNum(money(inv.amount_bdt))} টাকা</span></td></tr>
</table>
<footer>Issued by ${esc(legal.entity ?? 'PixHeads')}, operator of HeyQuicky. Questions about this invoice: ${esc(legal.supportEmail ?? '')}.<span class="bn">এই চালান সম্পর্কে প্রশ্ন থাকলে আমাদের ইমেইল করুন।</span></footer>
</main>
<button class="print" type="button" onclick="window.print()">Print or save as PDF</button>
</body></html>`;
}

export async function renderInvoice(db, config, inv) {
  const [pay, shop] = await Promise.all([db.platformPayments.findById(inv.payment_id, { status: 1 }).lean(), db.workspaces.findById(inv.shop_id, { plan: 1 }).lean()]);
  return invoiceHtml(inv, config, { refunded: pay?.status === 'refunded', plan: shop?.plan });
}

// The public page on the seller host.
export function invoiceRoutes(db, config) {
  const router = Router();
  router.get('/i/:token', async (req, res) => {
    const token = String(req.params.token);
    const inv = /^[\w-]{20,40}$/.test(token) ? await db.invoices.findOne({ token }).lean() : null;
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
    if (!inv) return res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><title>Not found</title><p style="font-family:system-ui;padding:24px">This invoice wasn\'t found. এই চালানটি পাওয়া যায়নি।</p>');
    res.type('html').send(await renderInvoice(db, config, inv));
  });
  return router;
}
