// Database migrations: `npm test` (node --test, no dependencies).
//
// - a new database from db/schema.sql
// - old schemas in test/fixtures (versions 0, 2, 3, 8–11, some with made-up rows) migrated to the current version
// - real old databases, when there are any on this machine: data/backups/*.db, data/*.db, *.db in the repo root, or the
//   files / folders in MIGRATION_DBS (separated by ':' — ';' on Windows). They are copied first, never changed.
//
// After every migration: same tables / indexes / views (sqlite_master SQL) as a new database, integrity_check ok, no
// broken foreign keys, and a second migrate() changes nothing.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const TMP = mkdtempSync(path.join(tmpdir(), 'predstavitve-test-'));
// before src/config.js is loaded: backups and new files go to the temporary folder, never to data/
process.env.DB_PATH = path.join(TMP, 'predstavitve.db');
const { SCHEMA_SQL, SCHEMA_VERSION, createEmpty, migrate, openDatabase, prepareImport } = await import('../src/db.js');
const { MIGRATIONS, checkMigrations } = await import('../src/migrations.js');
after(() => rmSync(TMP, { recursive: true, force: true }));

let n = 0;
const tmpFile = name => path.join(TMP, `${++n}-${name}`);
const version = db => db.prepare('PRAGMA user_version').get().user_version;
const schemaOf = db => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all().map(r => ({ ...r }));
const tables = db => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
const dump = db => Object.fromEntries(tables(db).map(t => [t, db.prepare(`SELECT * FROM "${t}"`).all().map(r => ({ ...r }))]));
const rows = (db, sql, ...args) => db.prepare(sql).all(...args).map(r => ({ ...r }));

// A database file at an old version from a fixture: schema-vN.sql (+ data-vN.sql)
function fixtureDb(v, withData = true) {
  const file = tmpFile(`v${v}.db`);
  const db = new DatabaseSync(file);
  db.exec(readFileSync(path.join(FIXTURES, `schema-v${v}.sql`), 'utf8'));
  const data = path.join(FIXTURES, `data-v${v}.sql`);
  if (withData && existsSync(data)) db.exec(readFileSync(data, 'utf8'));
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}

let reference;   // schema of a new database
before(() => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  reference = schemaOf(db);
  db.close();
});

// Everything a migrated database must satisfy
function assertCurrent(db, label) {
  assert.equal(version(db), SCHEMA_VERSION, `${label}: version`);
  assert.deepEqual(schemaOf(db), reference, `${label}: schema differs from db/schema.sql`);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', `${label}: integrity_check`);
  assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), [], `${label}: broken foreign keys`);
  for (const v of db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all()) {
    db.prepare(`SELECT * FROM "${v.name}" LIMIT 1`).all();   // every view still runs
  }
  const before = dump(db);
  assert.deepEqual(migrate(db), [], `${label}: second migrate() should do nothing`);
  assert.deepEqual(dump(db), before, `${label}: second migrate() changed data`);
}

describe('migration list', () => {
  test('is 1 … SCHEMA_VERSION without gaps', () => {
    assert.doesNotThrow(() => checkMigrations(SCHEMA_VERSION));
    assert.deepEqual(MIGRATIONS.map(m => m.version), Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
    for (const m of MIGRATIONS) assert.ok(m.name, `version ${m.version} has a name`);
  });
  test('checkMigrations catches a gap and a forgotten entry', () => {
    assert.throws(() => checkMigrations(SCHEMA_VERSION, MIGRATIONS.filter(m => m.version !== 5)), /expected 5/);
    assert.throws(() => checkMigrations(SCHEMA_VERSION + 1), /ends at version/);
  });
});

describe('new database', () => {
  test('createEmpty: current schema, default settings and period times', () => {
    const db = createEmpty(tmpFile('empty.db'));
    assertCurrent(db, 'createEmpty');
    assert.ok(db.prepare('SELECT count(*) AS n FROM period_time').get().n > 0);
    assert.equal(db.prepare("SELECT value FROM setting WHERE key = 'max_periods'").get().value, '14');
    db.close();
  });
  test('openDatabase on a missing file creates it with stanja', () => {
    const db = openDatabase(tmpFile('new.db'));
    assertCurrent(db, 'openDatabase (new)');
    assert.ok(db.prepare('SELECT count(*) AS n FROM stanje').get().n > 0);
    db.close();
  });
});

describe('old schemas (test/fixtures)', () => {
  const versions = readdirSync(FIXTURES).map(f => f.match(/^schema-v(\d+)\.sql$/)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
  for (const v of versions) {
    test(`v${v} → v${SCHEMA_VERSION}, empty`, () => {
      const { db } = fixtureDb(v, false);
      assert.deepEqual(migrate(db), MIGRATIONS.filter(m => m.version > v).map(m => m.version));
      assertCurrent(db, `fixture v${v} (empty)`);
      db.close();
    });
  }

  test('v0 with data: Jaka / Opravičilo, groups, stanja, dates', () => {
    const { db } = fixtureDb(0);
    migrate(db);
    assertCurrent(db, 'fixture v0');
    // v2: Jaka / Opravičilo moved to the student's hour of the chosen slot (G1A: SREDA 3., G2B option 1: ČETRTEK 2.)
    const lesson = (d, p) => db.prepare('SELECT * FROM student_lesson WHERE student_name = ? AND day_id = ? AND period = ?').get('Dijak Ena', d, p);
    assert.equal(lesson(1, 3).jaka, 1); assert.equal(lesson(1, 3).opravicilo, 0); assert.equal(lesson(1, 3).subject, 'FIZ');
    assert.equal(lesson(2, 2).jaka, 0); assert.equal(lesson(2, 2).opravicilo, 1);
    // v3: a group with a teacher counts as set by hand, one without does not
    assert.equal(lesson(2, 2).manual, 1);
    assert.equal(db.prepare("SELECT manual FROM student_lesson WHERE student_name = 'Dijak Dva'").get().manual, 1);
    // v4 / v5: colours, potrjeno, opravljeno
    const st = Object.fromEntries(rows(db, 'SELECT * FROM stanje').map(s => [s.label, s]));
    assert.equal(st['dobil dovoljenje'].color, '#b7e1cd'); assert.equal(st['dobil dovoljenje'].confirmed, 1);
    assert.equal(st['opravili predstavitev'].done, 1); assert.equal(st['nismo pisal prof.'].confirmed, 0);
    // v10: dates from the labels, the period, generated labels (one week → weekday only)
    const days = rows(db, 'SELECT id, label, date FROM day ORDER BY id');
    assert.match(days[0].date, /^\d{4}-12-02$/); assert.match(days[1].date, /^\d{4}-12-03$/);
    assert.deepEqual(days.map(d => d.label), ['SREDA', 'ČETRTEK']);
    assert.equal(db.prepare("SELECT value FROM setting WHERE key = 'start_date'").get().value, days[0].date);
    // kept: everything else
    assert.equal(db.prepare('SELECT count(*) AS n FROM presenter').get().n, 4);
    assert.deepEqual(rows(db, 'SELECT code, stanje, chosen_option FROM class ORDER BY code'), [
      { code: 'G1A', stanje: 'dobil dovoljenje', chosen_option: 0 },
      { code: 'G2B', stanje: null, chosen_option: 1 },
      { code: 'G3C', stanje: 'opravili predstavitev', chosen_option: null },
    ]);
    db.close();
  });

  test('v2 with data: "vse ure opravičene" → excused presentation hours, own settings kept', () => {
    const { db } = fixtureDb(2);
    migrate(db);
    assertCurrent(db, 'fixture v2');
    assert.deepEqual(rows(db, "SELECT day_id, period, subject, jaka, opravicilo FROM student_lesson WHERE student_name = 'Dijak Ena' ORDER BY period"), [
      { day_id: 1, period: 3, subject: 'FIZ', jaka: 1, opravicilo: 1 },
      { day_id: 1, period: 5, subject: null, jaka: null, opravicilo: 1 },
    ]);
    assert.equal(db.prepare("SELECT opravicilo FROM student_lesson WHERE student_name = 'Dijak Dva'").get().opravicilo, 0);
    assert.equal(db.prepare("SELECT value FROM setting WHERE key = 'max_periods'").get().value, '9');
    db.close();
  });

  test('v11 with data: the NULL teacher is dropped, the rest is kept', () => {
    const { db } = fixtureDb(11);
    const before = dump(db);
    assert.deepEqual(migrate(db), [12]);
    assertCurrent(db, 'fixture v11');
    assert.deepEqual(rows(db, 'SELECT name, email FROM teacher ORDER BY name'), [{ name: 'Prof A', email: 'a@example.com' }, { name: 'Prof B', email: null }]);
    const after = dump(db);
    for (const t of Object.keys(before)) if (t !== 'teacher') assert.deepEqual(after[t], before[t], `table ${t} changed`);
    db.close();
  });

  test('a failing step rolls everything back', () => {
    const { file, db } = fixtureDb(0);
    const before = { schema: schemaOf(db), data: dump(db) };
    const broken = MIGRATIONS.map(m => (m.version === 7 ? { ...m, data: () => { throw new Error('boom'); } } : m));
    assert.throws(() => migrate(db, broken), /boom/);
    assert.equal(version(db), 0);
    assert.deepEqual(schemaOf(db), before.schema);
    assert.deepEqual(dump(db), before.data);
    db.close();
    const again = new DatabaseSync(file);   // and the file on disk too
    assert.equal(version(again), 0);
    assert.deepEqual(dump(again), before.data);
    again.close();
  });

  test('openDatabase saves a backup before migrating', () => {
    const { file, db } = fixtureDb(3);
    const before = dump(db);
    db.close();
    const backups = path.join(TMP, 'backups');
    const had = existsSync(backups) ? readdirSync(backups) : [];
    const conn = openDatabase(file);
    assertCurrent(conn, 'openDatabase (v3)');
    conn.close();
    const added = readdirSync(backups).filter(f => !had.includes(f));
    assert.equal(added.length, 1);
    assert.match(added[0], /-pred-migracijo-.*\.db$/);
    const copy = new DatabaseSync(path.join(backups, added[0]), { readOnly: true });
    assert.equal(version(copy), 3);
    assert.deepEqual(dump(copy), before);
    copy.close();
  });

  test('prepareImport migrates an old upload and keeps the row counts', () => {
    const { file, db } = fixtureDb(0);
    db.close();
    const { counts } = prepareImport(file);
    assert.equal(counts.presenter, 4);
    assert.equal(counts.class, 3);
    const conn = new DatabaseSync(file);
    assertCurrent(conn, 'prepareImport (v0)');
    conn.close();
  });
});

// Real databases on this machine (not in git: they hold the school's data)
function realDatabases() {
  const list = process.env.MIGRATION_DBS
    ? process.env.MIGRATION_DBS.split(path.delimiter).filter(Boolean)
    : [path.join(ROOT, 'data', 'backups'), path.join(ROOT, 'data'), ROOT];
  const files = [];
  for (const p of list) {
    if (!existsSync(p)) continue;
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p)) if (f.endsWith('.db') && statSync(path.join(p, f)).isFile()) files.push(path.join(p, f));
    } else files.push(p);
  }
  return [...new Set(files.map(f => path.resolve(f)))].sort();
}

describe('real databases (data/, MIGRATION_DBS)', () => {
  const files = realDatabases();
  if (!files.length) test('none found on this machine', { skip: 'no .db files in data/ or MIGRATION_DBS' }, () => {});
  for (const src of files) {
    test(path.relative(ROOT, src) || src, () => {
      // a consistent copy, also of a database in WAL mode that the dev server has open
      const copy = tmpFile(path.basename(src));
      const orig = new DatabaseSync(src, { readOnly: true });
      const from = version(orig);
      const counts = Object.fromEntries(tables(orig).map(t => [t, orig.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n]));
      orig.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
      orig.close();
      const db = new DatabaseSync(copy);
      db.exec('PRAGMA foreign_keys = ON');
      assert.deepEqual(migrate(db), MIGRATIONS.filter(m => m.version > from).map(m => m.version));
      assertCurrent(db, src);
      // the core tables keep their rows (presenters, classes, students, options never disappear)
      for (const t of ['day', 'stanje', 'class', 'slot_option', 'student', 'presenter']) {
        if (t in counts) assert.equal(db.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n, counts[t], `${t} rows`);
      }
      db.close();
    });
  }
});
