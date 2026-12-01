// Test-only adapter: executes the Worker's actual SQL against SQLite.
// Production uses Cloudflare's DB binding; this adapter is never deployed.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export class TestD1 {
  constructor(schemaURL = new URL('../backend/schema.sql', import.meta.url)) {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys=ON');
    this.sqlite.exec(readFileSync(schemaURL, 'utf8'));
  }
  prepare(sql) { return new Statement(this, sql); }
  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(statement => statement.execute());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
  }
  async exec(sql) { this.sqlite.exec(sql); return { count: 1, duration: 0 }; }
  withSession() { return this; }
  close() { this.sqlite.close(); }
}
class Statement {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params) { return new Statement(this.db, this.sql, params); }
  execute() {
    const statement = this.db.sqlite.prepare(this.sql);
    let results = [];
    if (statement.columns().length) results = statement.all(...this.params).map(row => ({ ...row }));
    else statement.run(...this.params);
    const meta = this.db.sqlite.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
    return { success: true, results, meta: { ...meta, rows_read: results.length, rows_written: meta.changes, duration: 0, changed_db: meta.changes > 0 } };
  }
  async all() { return this.execute(); }
  async run() { return this.execute(); }
  async first(column) { const row = this.execute().results[0] ?? null; return column ? row?.[column] ?? null : row; }
  async raw(options = {}) {
    const statement = this.db.sqlite.prepare(this.sql);
    const rows = statement.all(...this.params).map(row => Object.values(row));
    if (options.columnNames) rows.unshift(statement.columns().map(column => column.name));
    return rows;
  }
}
