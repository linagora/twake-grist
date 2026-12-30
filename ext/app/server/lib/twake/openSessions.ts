/**
 * Gives the open sessions of `previous` the new e-mail: Grist finds the user of a session by the e-mail kept in it.
 * Grist lists no session, so this reads the store behind its `Sessions`, SQLite or Redis, keeping the expiry of each.
 * test/image checks it against the grist-core of the image.
 */
export async function renameInSessions(sessions: { clearCacheIfNeeded(): void }, previous: string, current: string) {
  const store = (sessions as any)._sessionStore;
  if (!store?.db && !(store?.allAsync && store?.setAsync)) {
    throw new Error("twake: grist-core no longer exposes the session store as Sessions._sessionStore");
  }
  const rename = (session: any) => {
    const users = (session.users ?? []).filter((u: any) => u?.profile?.email?.toLowerCase() === previous);
    users.forEach((u: any) => { u.profile.email = current; });
    return users.length > 0;
  };
  // shortcut: reads every session at each change of e-mail, rare; index them by e-mail if the store gets large
  if (store.db) {
    // Not set() of the SQLite store: it would cut the life of the session to a day
    const rows = await new Promise<{ sid: string, sess: string }[]>((resolve, reject) => store.db.all(
      `SELECT sid, sess FROM ${store.table}`, (err: Error | null, all: any) => err ? reject(err) : resolve(all)));
    for (const row of rows) {
      const session = JSON.parse(row.sess);
      if (!rename(session)) { continue; }
      await new Promise<void>((resolve, reject) => store.db.run(
        `UPDATE ${store.table} SET sess = ? WHERE sid = ?`, [JSON.stringify(session), row.sid],
        (err: Error | null) => err ? reject(err) : resolve()));
    }
  } else {
    for (const { id, ...session } of await store.allAsync()) {
      if (rename(session)) { await store.setAsync(id, session); }
    }
  }
  sessions.clearCacheIfNeeded();
}
