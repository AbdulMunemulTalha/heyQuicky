import { Router } from 'express';
import { zip } from './extension.js';
import { csv } from './util.js';

// AB-06: a copy of a shop's data (every brand in its group) as a ZIP of CSV files, behind an unguessable link
// that expires. Built when it's downloaded, so it's always current.
export const EXPORT_LINK_DAYS = 7;
const iso = (d) => (d ? new Date(d).toISOString() : '');

export async function buildExport(db, shopId) {
  const brands = await db.workspaces.find({ $or: [{ _id: shopId }, { brand_group: shopId }] }, { name: 1 }).lean();
  const ids = brands.map((b) => b._id);
  const brandName = new Map(brands.map((b) => [b._id, b.name]));
  const [orders, customers, products, convs] = await Promise.all([
    db.orders.find({ workspace_id: { $in: ids }, draft: { $ne: true } }).sort({ created_at: 1 }).lean(),
    db.customers.find({ workspace_id: { $in: ids } }).sort({ created_at: 1 }).lean(),
    db.products.find({ workspace_id: { $in: ids } }).sort({ created_at: 1 }).lean(),
    db.conversations.find({ workspace_id: { $in: ids } }, { _id: 1, workspace_id: 1, contact_id: 1 }).lean(),
  ]);
  const messages = await db.messages.find({ workspace_id: { $in: ids } }, { conversation_id: 1, direction: 1, sender: 1, channel: 1, text: 1, created_at: 1 }).sort({ created_at: 1 }).lean();
  const convWs = new Map(convs.map((c) => [c._id, c.workspace_id]));
  const items = (o) => (o.items ?? []).map((i) => `${i.quantity ?? i.qty ?? 1} x ${i.name ?? i.title ?? ''}`).join('; ');
  const files = [
    ['orders.csv', [['Brand', 'Order', 'Date', 'Status', 'Customer', 'Phone', 'Address', 'District', 'Items', 'Subtotal', 'Delivery', 'Discount', 'Payment', 'Courier', 'Source'],
      ...orders.map((o) => [brandName.get(o.workspace_id), o.number ?? o._id, iso(o.created_at), o.status, o.customer_name ?? o.name ?? '', o.phone ?? '', o.address ?? '', o.district ?? '',
        items(o), o.subtotal ?? 0, o.delivery_charge ?? 0, o.discount ?? 0, o.payment_method ?? '', o.courier ?? '', o.source ?? ''])]],
    ['customers.csv', [['Brand', 'Name', 'Phones', 'Area', 'Address', 'Tags', 'Orders', 'Delivered', 'Returned', 'Spent', 'First seen'],
      ...customers.map((c) => [brandName.get(c.workspace_id), c.name, (c.phones ?? []).join(' '), c.area ?? '', c.address ?? '', (c.tags ?? []).join(' '), c.stats?.orders ?? 0,
        c.stats?.delivered ?? 0, c.stats?.returned ?? 0, c.stats?.spent ?? 0, iso(c.created_at)])]],
    ['products.csv', [['Brand', 'Name', 'Price', 'Stock', 'Description', 'Added'],
      ...products.map((p) => [brandName.get(p.workspace_id), p.name, p.price ?? '', p.stock ?? (p.in_stock === false ? 'Out of stock' : 'In stock'), p.description ?? '', iso(p.created_at)])]],
    ['messages.csv', [['Brand', 'Conversation', 'Date', 'Channel', 'From', 'Text'],
      ...messages.map((m) => [brandName.get(convWs.get(m.conversation_id)) ?? '', m.conversation_id, iso(m.created_at), m.channel ?? '',
        m.direction === 'in' ? 'customer' : m.sender ?? 'shop', m.text ?? ''])]],
  ];
  const readme = `HeyQuicky data export for ${brands.find((b) => b._id === shopId)?.name ?? `shop ${shopId}`}\nMade ${new Date().toISOString()}\nTimes are UTC. Files: orders, customers, products, messages.\n`;
  return { buffer: zip([{ name: 'README.txt', data: Buffer.from(readme) }, ...files.map(([name, rows]) => ({ name, data: Buffer.from(`﻿${csv(rows)}`) }))]),
    counts: { orders: orders.length, customers: customers.length, products: products.length, messages: messages.length } };
}

export function dataExportRoutes(db) {
  const router = Router();
  router.get('/x/:token', async (req, res) => {
    const token = String(req.params.token ?? '');
    const row = token.length >= 32 ? await db.dataExports.findOne({ token, status: { $in: ['ready', 'downloaded'] } }).lean() : null;
    if (!row) return res.status(404).type('text/plain').send('This link is not valid.');
    if (row.expires_at < new Date()) return res.status(410).type('text/plain').send('This link has expired. Ask HeyQuicky for a new one.');
    const { buffer } = await buildExport(db, row.shop_id);
    await db.dataExports.updateOne({ _id: row._id }, { $set: { status: 'downloaded' }, $inc: { downloads: 1 }, $push: { timeline: { at: new Date(), what: 'Downloaded' } } });
    res.type('application/zip').set('Content-Disposition', `attachment; filename="heyquicky-data-${row.shop_id}.zip"`).set('Cache-Control', 'no-store').send(buffer);
  });
  return router;
}
