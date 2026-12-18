/* eslint-disable @typescript-eslint/no-require-imports -- Standalone read-only SQLite inventory. */
/* Read-only storage inventory for Gate U1.6. Never opens the production DB writable. */
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const file = process.argv[2];
if (!file) throw new Error('Usage: node scripts/u16-storage-report.js <sqlite-file>');
const resolved = path.resolve(file);
const db = new Database(resolved, { readonly: true, fileMustExist: true });
db.defaultSafeIntegers(true);
const names = db.prepare("select name,type from sqlite_master where type in ('table','index') and name not like 'sqlite_%' order by type,name").all();
const result = {
  file: resolved,
  fileBytes: fs.statSync(resolved).size,
  pageSize: Number(db.pragma('page_size', { simple: true })),
  pageCount: Number(db.pragma('page_count', { simple: true })),
  freelistPages: Number(db.pragma('freelist_count', { simple: true })),
  journalMode: db.pragma('journal_mode', { simple: true }),
  quickCheck: db.pragma('quick_check', { simple: true }),
  tables: [],
  indexes: [],
};
for (const item of names) {
  if (item.type === 'table') {
    const count = db.prepare(`select count(*) n from "${item.name}"`).get().n;
    result.tables.push({ name: item.name, count: count.toString() });
  } else {
    result.indexes.push({ name: item.name });
  }
}
try {
  result.dbstat = db.prepare("select name, sum(pgsize) bytes, sum(payload) payload, count(*) pages from dbstat group by name order by bytes desc").all()
    .map((row) => ({ name: row.name, bytes: row.bytes.toString(), payload: row.payload.toString(), pages: row.pages.toString() }));
} catch (error) {
  result.dbstatError = error instanceof Error ? error.message : String(error);
}
console.log(JSON.stringify(result, null, 2));
db.close();
