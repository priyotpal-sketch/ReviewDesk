export function storeDB(db) {
  const list = async (owner) =>
    (
      await db
        .prepare(
          'SELECT id, title, created FROM reviews WHERE owner=? ORDER BY created DESC, id DESC LIMIT 40',
        )
        .bind(owner)
        .all()
    ).results;
  return {
    list,
    async get(owner, id) {
      const row = await db
        .prepare('SELECT body FROM reviews WHERE owner=? AND id=?')
        .bind(owner, id)
        .first();
      return row ? JSON.parse(row.body) : null;
    },
    async put(owner, d) {
      await db.batch([
        db
          .prepare('INSERT INTO reviews(id,owner,created,title,body) VALUES(?,?,?,?,?)')
          .bind(d.id, owner, d.created, d.title, JSON.stringify(d)),
        db
          .prepare(
            'DELETE FROM reviews WHERE owner=? AND id NOT IN (SELECT id FROM reviews WHERE owner=? ORDER BY created DESC,id DESC LIMIT 40)',
          )
          .bind(owner, owner),
      ]);
    },
    async update(owner, d) {
      await db
        .prepare('UPDATE reviews SET body=? WHERE id=? AND owner=?')
        .bind(JSON.stringify(d), d.id, owner)
        .run();
    },
    async remove(owner, id) {
      await db.prepare('DELETE FROM reviews WHERE id=? AND owner=?').bind(id, owner).run();
    },
  };
}
