// INB-04: when a snoozed chat's time comes, it is back in the lists (the tab filters do that), and the person who
// snoozed it (or, if they are gone, whoever the chat is assigned to) gets a reminder with their note. Once per snooze;
// snoozing again starts a new one. Chats the customer reopened by writing in have no snooze left, so no reminder.
export async function remindSnoozed(db, notify, { now = new Date() } = {}) {
  const due = await db.conversations.find({
    status: 'open', spam: { $ne: true },
    snooze_until: { $ne: null, $lte: now, $gte: new Date(now.getTime() - 24 * 3_600_000) },
    snooze_reminded_at: null,
  }).limit(200).lean();
  let sent = 0;
  for (const c of due) {
    // Claim it first, so two servers or a slow run never remind twice.
    const claimed = await db.conversations.updateOne({ _id: c._id, snooze_reminded_at: null }, { $set: { snooze_reminded_at: now } });
    if (!claimed.modifiedCount) continue;
    const who = c.snoozed_by ?? c.assigned_user_id ?? null;
    const contact = await db.contacts.findById(c.contact_id, { name: 1 }).lean();
    const name = contact?.name || 'A customer';
    await notify({
      workspaceId: c.workspace_id, event: 'handoff',
      title: `Back from snooze: ${name}`,
      body: c.snooze_note || 'The time you picked has come',
      link: `/inbox/${c._id}`, ref: `snooze:${c._id}:${new Date(c.snooze_until).getTime()}`,
      ...(who ? { userIds: [who] } : {}),
    }).catch((err) => console.warn(`snooze reminder for chat ${c._id}: ${err.message}`));
    sent += 1;
  }
  return sent;
}
