// Locales de Joombo: bloqueados, salvo los de REPLY_HERE, y sin pisar nunca una respuesta de Joombo.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, mock, test } from 'node:test';
import { addReview, fakeFetch, google } from './fake-google.mjs';

const MAJADAHONDA = '3520452872169503078';
const GOYA = '101';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenas-joombo-'));
const PORT = 39471;
Object.assign(process.env, {
  DB_PATH: path.join(dir, 'test.db'), HOST: '127.0.0.1', PORT: String(PORT), APP_PASSWORD: '', SYNC_EVERY_HOURS: '0',
  RESENAS_CREDENTIALS_DIR: dir, GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', GOOGLE_REFRESH_TOKEN: 'x',
});
mock.method(console, 'log', () => {});
const realFetch = globalThis.fetch;
globalThis.fetch = fakeFetch;

const { db, reviewKey } = await import('../src/db.js');
const now = new Date().toISOString();
for (const [loc, short, id] of [[MAJADAHONDA, 'Majadahonda', 'm1'], [MAJADAHONDA, 'Majadahonda', 'm2'], [GOYA, 'Goya', 'g1']]) {
  db.prepare('INSERT OR IGNORE INTO locations (id, short, title, last_sync, info_at, full_sync, read_only) VALUES (?, ?, ?, ?, ?, ?, 1)').run(loc, short, short, now, now, now);
  addReview(loc, id);
  db.prepare("INSERT INTO reviews (id, own_key, name, location_id, reviewer, stars, comment, create_time, update_time, downloaded_at) VALUES (?, ?, ?, ?, 'Ana', 5, 'Bien', ?, ?, ?)")
    .run(id, reviewKey(id), `accounts/1/locations/${loc}/reviews/${id}`, loc, now, now, now);
}
await import('../src/server.js');

const call = async (method, url, body) => {
  const res = await realFetch(`http://127.0.0.1:${PORT}/api${url}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  setImmediate(() => process.exit());
});

test('los demás locales de Joombo siguen bloqueados', async () => {
  assert.equal((await call('PUT', '/reviews/g1/draft', { draft: 'Hola' })).status, 403);
  assert.equal((await call('POST', '/reviews/g1/publish', { text: 'Hola' })).status, 403);
  assert.equal((await call('GET', `/reviews?loc=${GOYA}`)).body.reviews[0].read_only, 1);
  assert.deepEqual(google.published, []);
});

test('Majadahonda admite borrador y publicación, y sigue marcada como de Joombo', async () => {
  assert.equal((await call('PUT', '/reviews/m1/draft', { draft: 'Gracias' })).status, 200);
  const { reviews } = (await call('GET', `/reviews?loc=${MAJADAHONDA}&replied=no`)).body;
  assert.equal(reviews.find((r) => r.id === 'm1').draft, 'Gracias');
  assert.equal(reviews.find((r) => r.id === 'm1').read_only, 0);
  assert.equal((await call('POST', '/reviews/m1/publish', { text: 'Gracias' })).status, 200);
  assert.equal(google.published.length, 1);
  assert.equal((await call('GET', '/locations')).body.find((l) => l.id === MAJADAHONDA).read_only, 1);
});

test('si Joombo ya ha respondido, no se publica y se muestra su respuesta', async () => {
  google.reviews.get(MAJADAHONDA).find((r) => r.reviewId === 'm2').reviewReply = { comment: 'De Joombo', updateTime: now };
  assert.equal((await call('POST', '/reviews/m2/publish', { text: 'Nuestra' })).status, 409);
  assert.equal(google.published.length, 1);
  assert.equal((await call('GET', `/reviews?loc=${MAJADAHONDA}&replied=yes`)).body.reviews.find((r) => r.id === 'm2').reply, 'De Joombo');
});
