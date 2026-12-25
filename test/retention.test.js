// Conservación del contenido de Google, con datos y un Google de mentira y el reloj adelantado a mano.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, beforeEach, mock, test } from 'node:test';
import { addReview, fakeFetch, google, LOCS } from './fake-google.mjs';

const DAY = 24 * 3600 * 1000;
const START = Date.parse('2026-12-28T09:00:00Z');
const [TABLAS, VALLADOLID, , CHAMBERI, GOYA] = LOCS;

// ---- Base de datos como la que hay hoy en la nube, antes del cambio ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenas-test-'));
const file = path.join(dir, 'test.db');
const old = new DatabaseSync(file);
old.exec(`
  CREATE TABLE locations (id TEXT PRIMARY KEY, short TEXT NOT NULL, title TEXT, average REAL, total INTEGER, last_sync TEXT, review_url TEXT, read_only INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE reviews (id TEXT PRIMARY KEY, name TEXT NOT NULL, location_id TEXT NOT NULL, reviewer TEXT, stars INTEGER NOT NULL, comment TEXT,
    create_time TEXT NOT NULL, update_time TEXT NOT NULL, reply TEXT, reply_time TEXT, draft TEXT, draft_source TEXT, published_by_panel INTEGER DEFAULT 0, published_by TEXT);
  CREATE TABLE topic_reports (id INTEGER PRIMARY KEY, location_id TEXT NOT NULL, days INTEGER NOT NULL, analyzed INTEGER NOT NULL, available INTEGER NOT NULL, created_at TEXT NOT NULL, report TEXT NOT NULL);
`);
for (const [id, short] of [[VALLADOLID, 'Valladolid'], [CHAMBERI, 'Chamberí']]) {
  old.prepare("INSERT INTO locations VALUES (?, ?, 'Título', 4.1, 9, '2026-12-27T11:00:00.000Z', 'https://g.page/x', 0)").run(id, short);
}
const oldReview = old.prepare(`INSERT INTO reviews VALUES (?, ?, ?, 'Ana', 2, ?, '2023-01-01T10:00:00Z', '2023-01-01T10:00:00Z', ?, NULL, ?, ?, ?, ?)`);
oldReview.run('v1', 'n/v1', VALLADOLID, 'Texto de v1', null, 'Borrador de Valladolid', 'manual', 0, null);
oldReview.run('v2', 'n/v2', VALLADOLID, 'Texto de v2', 'Gracias', null, null, 1, 'claude');
oldReview.run('v3', 'n/v3', VALLADOLID, 'BORRADA-EN-GOOGLE', null, 'Borrador huérfano', 'manual', 0, null);
old.prepare("INSERT INTO topic_reports VALUES (1, ?, 90, 1, 1, '2026-12-23', ?)").run(
  VALLADOLID,
  JSON.stringify({ resumen: 'R', temas: [{ nombre: 'Esperas', cuenta: 1, ejemplos: [{ id: 'v1', estrellas: 2, fecha: '2023-01-01', texto: 'Texto de v1' }] }] }),
);
old.close();

Object.assign(process.env, {
  DB_PATH: file, HOST: '0.0.0.0', SYNC_EVERY_HOURS: '24', RESENAS_CREDENTIALS_DIR: dir,
  GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', GOOGLE_REFRESH_TOKEN: 'x',
});
mock.timers.enable({ apis: ['Date'], now: START });
mock.method(console, 'log', () => {});
mock.method(console, 'error', () => {});
globalThis.fetch = fakeFetch;

const { db, reviewKey } = await import('../src/db.js');
const { purgeExpired, storageStatus } = await import('../src/retention.js');
const { syncAll } = await import('../src/sync.js');
const { withQuotes } = await import('../src/reports.js');

const go = (days) => mock.timers.setTime(START + days * DAY);
const ids = (loc) => db.prepare('SELECT id FROM reviews WHERE location_id = ? ORDER BY id').all(loc).map((r) => r.id);
const own = (id) => db.prepare('SELECT * FROM review_own WHERE review_key = ?').get(reviewKey(id));
const oldestAge = () => (Date.now() - Date.parse(db.prepare('SELECT MIN(downloaded_at) AS d FROM reviews').get().d)) / DAY;
const onDisk = (text) => [file, `${file}-wal`].some((f) => fs.existsSync(f) && fs.readFileSync(f).includes(text));

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true });
});
beforeEach(() => Object.assign(google, { revoked: false, brokenLoc: null, failAfterPages: Infinity, pages: 0, total: {} }));

// Las pruebas van en orden: cada una sigue donde lo dejó la anterior.
test('la migración conserva lo nuestro y fecha las copias por lo más antiguo posible', () => {
  assert.deepEqual(ids(VALLADOLID), ['v1', 'v2', 'v3']);
  assert.equal(own('v1').draft, 'Borrador de Valladolid');
  assert.equal(own('v2').published_by, 'claude');
  assert.equal(db.prepare("SELECT downloaded_at FROM reviews WHERE id = 'v1'").get().downloaded_at, '2026-12-22T13:41:00.000Z');
  const saved = db.prepare('SELECT report FROM topic_reports').get().report;
  assert.ok(!saved.includes('Texto de v1'), 'el análisis ya no guarda el texto de la cita');
  assert.equal(withQuotes(JSON.parse(saved)).temas[0].ejemplos[0].texto, 'Texto de v1');
});

test('la primera actualización lo renueva todo, también lo antiguo, y borra lo que ya no está en Google', async () => {
  addReview(VALLADOLID, 'v1', { stars: 2 });
  addReview(VALLADOLID, 'v2', { reply: 'Gracias' });
  for (let i = 0; i < 130; i++) addReview(CHAMBERI, `c${i}`, { date: new Date(Date.parse('2018-01-01') + i * 10 * DAY).toISOString() });
  addReview(GOYA, 'g1');
  await syncAll();
  assert.deepEqual(ids(VALLADOLID), ['v1', 'v2']);
  assert.equal(ids(CHAMBERI).length, 130);
  assert.equal(own('v1').draft, 'Borrador de Valladolid');
  assert.equal(own('v3').draft, 'Borrador huérfano', 'lo nuestro se queda aunque la reseña ya no exista');
  assert.ok(!onDisk('BORRADA-EN-GOOGLE'), 'no quedan restos en el disco');
  assert.equal(storageStatus().level, 'ok');
});

test('con Google funcionando, en 60 días ninguna copia pasa de 8 y no se pierde ninguna reseña', async () => {
  for (let day = 1; day <= 60; day++) {
    go(day);
    google.pages = 0;
    await syncAll();
    assert.ok(oldestAge() <= 8, `día ${day}: ${oldestAge()} días`);
    assert.equal(ids(CHAMBERI).length, 130);
    assert.equal(storageStatus().level, 'ok');
  }
});

test('si la renovación se corta a medias o Google devuelve una lista incompleta, no se borra nada', async () => {
  go(70);
  google.failAfterPages = 4;
  await assert.rejects(syncAll({ full: true }), /503/);
  assert.equal(ids(CHAMBERI).length, 130);
  Object.assign(google, { failAfterPages: Infinity });
  google.total[CHAMBERI] = 500;
  await syncAll({ full: true });
  assert.equal(ids(CHAMBERI).length, 130);
  assert.match(db.prepare('SELECT sync_error FROM locations WHERE id = ?').get(CHAMBERI).sync_error, /130 reseñas de 500/);
  google.total = {};
  await syncAll({ full: true });
  assert.equal(storageStatus().level, 'ok');
});

test('si falla un local, los demás se renuevan', async () => {
  go(71);
  google.brokenLoc = TABLAS;
  await assert.rejects(syncAll({ full: true }), /403/);
  assert.equal(db.prepare('SELECT full_sync FROM locations WHERE id = ?').get(CHAMBERI).full_sync, new Date().toISOString());
  google.brokenLoc = null;
  await syncAll({ full: true });
});

test('si caduca el acceso avisa con tiempo, borra al llegar el plazo y al volver recupera todo', async () => {
  google.revoked = true;
  const seen = {};
  for (let day = 72; day <= 101; day++) {
    go(day);
    await assert.rejects(syncAll(), /no renovó la sesión/);
    purgeExpired();
    const s = storageStatus();
    seen[s.level] ??= day - 71;
    if (s.level !== 'ok') assert.equal(s.reconnect, true);
    if (ids(CHAMBERI).length) assert.ok(oldestAge() < 29);
  }
  assert.deepEqual(seen, { ok: 1, warning: 2, urgent: 22, expired: 29 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  const chamberi = db.prepare('SELECT title, average, total, review_url FROM locations WHERE id = ?').get(CHAMBERI);
  assert.deepEqual({ ...chamberi }, { title: null, average: null, total: null, review_url: null });
  assert.ok(!onDisk('Texto de v1'), 'no quedan restos en el disco');
  assert.deepEqual(withQuotes(JSON.parse(db.prepare('SELECT report FROM topic_reports').get().report)).temas[0].ejemplos, []);
  assert.equal(own('v1').draft, 'Borrador de Valladolid');

  google.revoked = false;
  await syncAll();
  assert.equal(ids(CHAMBERI).length, 130);
  const back = db.prepare('SELECT r.comment, o.draft FROM reviews r JOIN review_own o ON o.review_key = r.own_key WHERE r.id = ?').get('v1');
  assert.deepEqual({ ...back }, { comment: 'Texto de v1', draft: 'Borrador de Valladolid' });
  assert.equal(own('v2').published_by, 'claude');
  assert.equal(storageStatus().level, 'ok');
  assert.deepEqual(google.published, [], 'no se ha publicado nada');
});
