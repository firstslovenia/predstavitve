// Teachers with name NULL (an import bug added one for every v.sync.si lesson without a teacher): addMissingTeachers
// never adds one, the v12 migration drops old ones, and an imported database (Uvozi bazo) is cleaned the same way.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { ADMIN, ROOT, startServer } from './helpers.js';

// Uvozi bazo is admin only
const asAdmin = { Authorization: 'Basic ' + Buffer.from(`${ADMIN}:x`).toString('base64') };

// The modules read DB_PATH when they are imported: point it at a temporary folder first
const dir = mkdtempSync(path.join(os.tmpdir(), 'predstavitve-unit-'));
process.env.DB_PATH = path.join(dir, 'predstavitve.db');
const { openRounds, closeRounds, inRound } = await import('../src/rounds.js');
const { addMissingTeachers, q } = await import('../src/store.js');
const { openDatabase, SCHEMA_VERSION } = await import('../src/db.js');

// A database as version 11 wrote it (test/fixtures/schema-v11.sql: teacher.name could still be NULL), with NULL teachers
function oldDatabase(file) {
  const conn = new DatabaseSync(file);
  conn.exec(readFileSync(path.join(ROOT, 'test', 'fixtures', 'schema-v11.sql'), 'utf8'));
  conn.exec(`INSERT INTO teacher(name) VALUES (NULL), (NULL), (NULL), ('Ana Novak'), ('Borut Kranjc');
    INSERT INTO class(code, sort_order) VALUES ('R1A', 1);
    INSERT INTO day(label, date) VALUES ('SREDA', '2026-12-09');
    INSERT INTO slot_option(class_code, option_no, day_id, period, teacher) VALUES ('R1A', 0, 1, 3, 'Ana Novak');
    INSERT INTO student(name, student_class, razrednik) VALUES ('Dijak Ena', 'G1A', 'Borut Kranjc');`);
  assert.equal(conn.prepare('SELECT count(*) AS n FROM teacher WHERE name IS NULL').get().n, 3);
  conn.close();
}

describe('NULL teachers', () => {
  before(() => openRounds());
  after(() => { closeRounds(); rmSync(dir, { recursive: true, force: true }); });

  test('addMissingTeachers skips lessons without a teacher and reuses the stored spelling', () => inRound(1, () => {
    q("INSERT INTO teacher(name) VALUES ('Ana Novak')");
    const options = [
      { apiTeacher: null }, { apiTeacher: undefined }, {}, { apiTeacher: '   ' }, { apiTeacher: '12' },
      { apiTeacher: 'ana novak' },                       // exists in another letter case
      { apiTeacher: '  Novi P. ' },                      // unknown: added, trimmed
      { apiTeacher: 'Novi P.' },                         // the same again: not added twice
      { apiTeacher: 'Čšž Ž.' },                          // šumniki count as letters
      { apiTeacher: 'Drugi', teacher: 'Borut Kranjc' },  // already matched: left alone
    ];
    const added = addMissingTeachers(options);
    assert.deepEqual(added, ['Novi P.', 'Čšž Ž.']);
    assert.equal(options[5].teacher, 'Ana Novak');
    assert.equal(options[6].teacher, 'Novi P.');
    assert.equal(options[0].teacher, undefined);
    assert.equal(options[9].teacher, 'Borut Kranjc');
    assert.deepEqual(q('SELECT name FROM teacher ORDER BY name').map(r => r.name), ['Ana Novak', 'Novi P.', 'Čšž Ž.']);
  }));

  test('the schema refuses a NULL or blank teacher', () => inRound(1, () => {
    assert.throws(() => q('INSERT INTO teacher(name) VALUES (NULL)'), /NOT NULL/);
    assert.throws(() => q("INSERT INTO teacher(name) VALUES ('  ')"), /CHECK/);
  }));

  test('migrating a v11 database drops NULL teachers, keeps the rest and backs it up first', () => {
    const file = path.join(dir, 'old.db');
    oldDatabase(file);
    const conn = openDatabase(file);
    try {
      assert.equal(conn.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.deepEqual(conn.prepare('SELECT name FROM teacher ORDER BY name').all().map(r => r.name), ['Ana Novak', 'Borut Kranjc']);
      assert.equal(conn.prepare("SELECT teacher FROM slot_option WHERE class_code = 'R1A'").get().teacher, 'Ana Novak');
      assert.equal(conn.prepare("SELECT razrednik FROM student WHERE name = 'Dijak Ena'").get().razrednik, 'Borut Kranjc');
      assert.deepEqual(conn.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { conn.close(); }
    assert.ok(readdirSync(path.join(dir, 'backups')).some(f => f.startsWith('old-pred-migracijo-')));
  });
});

describe('Uvozi bazo with NULL teachers', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(() => srv?.stop());

  test('the imported file is migrated and cleaned; an unknown round needs a confirmation', async () => {
    const file = path.join(srv.dir, 'upload.db');
    oldDatabase(file);
    const body = readFileSync(file);
    const send = qs => fetch(`${srv.url}/api/db/import${qs}`, { method: 'POST', body, headers: asAdmin }).then(async r => ({ status: r.status, body: await r.json() }));

    const ask = await send('');
    assert.equal(ask.status, 409);
    assert.equal(ask.body.confirm, true);
    const done = await send('?confirm=1');
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.counts.teacher, 2);
    assert.match(done.body.backup, /pred-uvozom/);

    const meta = await srv.api.ok('GET', '/api/meta');
    assert.deepEqual(meta.teachers, ['Ana Novak', 'Borut Kranjc']);
    const classes = await srv.api.ok('GET', '/api/classes');
    assert.equal(classes[0].options[0].teacher, 'Ana Novak');
  });

  test('a file that is not a database of this app is refused', async () => {
    const r = await fetch(`${srv.url}/api/db/import`, { method: 'POST', body: Buffer.alloc(200, 1), headers: asAdmin });
    assert.equal(r.status, 400);
  });
});
