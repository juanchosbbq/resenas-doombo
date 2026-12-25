// Servidor del panel de reseñas.
import express from 'express';
import { db, locationsDiscovered } from './db.js';
import { APP_PASSWORD, HOST, IS_LOCAL, PORT, PUBLIC_DIR, REPLY_HERE, SYNC_EVERY_HOURS } from './config.js';
import { allow, handleLogin, handleLogout, MIN_PASSWORD_LENGTH, requireUser, sameOriginOnly } from './security.js';
import { canSee, createUser, deleteUser, listUsers, resetPassword, updateUser } from './users.js';
import { currentReply, putReply } from './google.js';
import { syncAll } from './sync.js';
import { AiNotConfiguredError, analyzeComplaints, MAX_TOPIC_REVIEWS, suggestReply } from './ai.js';
import { compare, monthly, negativeReviews } from './tracking.js';
import { purgeExpired, storageStatus } from './retention.js';
import { withoutQuotes, withQuotes } from './reports.js';
import { usageSummary } from './usage.js';
import { sendCsv } from './csv.js';
import { createPoint, getPoint, handleScan, qrPng, qrSummary, updatePoint } from './qr.js';

if (!IS_LOCAL && APP_PASSWORD.length < MIN_PASSWORD_LENGTH) {
  console.error(`Para escuchar fuera de esta máquina hay que definir APP_PASSWORD (mínimo ${MIN_PASSWORD_LENGTH} caracteres).`);
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
if (!IS_LOCAL) app.set('trust proxy', 1); // detrás del proxy del servidor: req.ip es la IP real

// Para que el servidor sepa si el panel está vivo. Sin contraseña y sin datos.
app.get('/health', (req, res) => res.json({ ok: true }));

// Lo que abre el cliente al escanear un QR: va antes de la contraseña y solo redirige a Google.
app.get('/q/:code', handleScan);

app.use(sameOriginOnly);

// Lo único que se ve sin haber entrado: la pantalla de inicio de sesión y lo que necesita.
if (APP_PASSWORD) {
  app.get('/login', (req, res) => res.sendFile('login.html', { root: PUBLIC_DIR }));
  for (const file of ['styles.css', 'img/juanchos-logo-negro.png']) {
    app.get(`/${file}`, (req, res) => res.sendFile(file, { root: PUBLIC_DIR }));
  }
  app.post('/api/login', express.json({ limit: '2kb' }), handleLogin);
}
app.use(requireUser(Boolean(APP_PASSWORD)));
app.use(express.json({ limit: '100kb' }));

app.use(express.static(PUBLIC_DIR));

const wrap = (fn) => (req, res) =>
  Promise.resolve().then(() => fn(req, res)).catch((error) => {
    const status = error instanceof AiNotConfiguredError ? 503 : error.status || 500;
    console.error(error);
    res.status(status).json({ error: error.message });
  });

// ---------- Quién ha entrado y usuarios ----------
app.get('/api/me', (req, res) => {
  const { username, admin, canManage, canReply, canPublish } = req.user;
  res.json({ username, admin, canManage, canReply, canPublish, login: Boolean(APP_PASSWORD) });
});
app.post('/api/logout', handleLogout);
app.use('/api/users', allow('admin'));
app.get('/api/users', (req, res) => res.json(listUsers()));
app.post('/api/users', wrap(async (req, res) => res.status(201).json(await createUser(req.body || {}))));
app.put('/api/users/:id', wrap((req, res) => {
  updateUser(req.params.id, req.body || {}, req.user);
  res.json({ ok: true });
}));
app.post('/api/users/:id/password', wrap(async (req, res) => res.json(await resetPassword(req.params.id))));
app.delete('/api/users/:id', wrap((req, res) => {
  deleteUser(req.params.id, req.user);
  res.json({ ok: true });
}));

// ---------- Filtros comunes a la lista y al CSV ----------
// Convierte un parámetro de fecha en instante ISO. Una fecha sin hora (YYYY-MM-DD) se toma en UTC;
// con `addDays` = 1 se usa el inicio del día siguiente (límite superior excluido).
function toInstant(value, addDays = 0) {
  if (!value) return null;
  const s = String(value);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) d.setUTCDate(d.getUTCDate() + addDays);
  return d.toISOString();
}

function buildFilter(q, user) {
  const where = [];
  const params = [];
  if (user.locations !== null) {
    where.push(`r.location_id IN (${user.locations.map(() => '?').join(',')})`);
    params.push(...user.locations);
  }
  const list = (v) => (v ? String(v).split(',').filter(Boolean) : []);

  const locs = list(q.loc);
  if (locs.length) {
    where.push(`r.location_id IN (${locs.map(() => '?').join(',')})`);
    params.push(...locs);
  }
  const stars = list(q.stars).map(Number).filter((n) => n >= 1 && n <= 5);
  if (stars.length) {
    where.push(`r.stars IN (${stars.map(() => '?').join(',')})`);
    params.push(...stars);
  }
  // `from` incluido y `to` excluido, como instantes ISO que calcula el navegador en hora local
  // (p. ej. del 1 nov 00:00 de Madrid al 23 nov 00:00). Se admite también una fecha suelta (UTC).
  const from = toInstant(q.from, 0);
  const to = toInstant(q.to, 1);
  // Actualizadas: escritas antes del periodo y editadas por el cliente dentro de él. Van aparte de las
  // nuevas, así ninguna reseña cuenta dos veces. Responder no cambia `update_time`. Sin `from`, las
  // editadas en un día posterior al que se escribieron.
  const updated = q.kind === 'updated';
  const time = updated ? 'r.update_time' : 'r.create_time';
  if (updated && from) {
    where.push('r.create_time < ?');
    params.push(from);
  } else if (updated) where.push('substr(r.update_time, 1, 10) > substr(r.create_time, 1, 10)');
  if (from) {
    where.push(`${time} >= ?`);
    params.push(from);
  }
  if (to) {
    where.push(`${time} < ?`);
    params.push(to);
  }
  if (q.replied === 'yes') where.push('r.reply IS NOT NULL');
  if (q.replied === 'no') where.push('r.reply IS NULL');
  if (q.text === 'yes') where.push("COALESCE(r.comment, '') <> ''");
  if (q.text === 'no') where.push("COALESCE(r.comment, '') = ''");
  if (q.q) {
    where.push("(r.comment LIKE ? OR r.reviewer LIKE ? OR COALESCE(r.reply, '') LIKE ?)");
    const like = `%${q.q}%`;
    params.push(like, like, like);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params, order: `${time} DESC` };
}

// Los locales de Joombo no se responden desde aquí, salvo los de REPLY_HERE.
const LOCKED = `(l.read_only = 1 AND l.id NOT IN (${REPLY_HERE.map((id) => `'${id}'`).join(', ') || "''"})) AS read_only`;
const REVIEW_COLUMNS = `r.id, r.location_id, l.short AS location, r.reviewer, r.stars, r.comment,
  r.create_time, r.update_time, r.reply, r.reply_time, o.draft, o.draft_source, o.published_by, ${LOCKED}`;
const REVIEW_FROM = `reviews r JOIN locations l ON l.id = r.location_id LEFT JOIN review_own o ON o.review_key = r.own_key`;

// ---------- API ----------
// Que el navegador no se quede copias de las reseñas en su caché.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/storage', allow('canManage'), (req, res) => res.json(storageStatus()));

// Primer instante del mes en curso en España, como lo calcula el navegador al filtrar por "Mes actual".
function madridMonthStart(now = new Date()) {
  const madrid = (d) => d.toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }); // AAAA-MM-DD HH:MM:SS
  const first = `${madrid(now).slice(0, 7)}-01`;
  const winter = new Date(`${first}T00:00:00+01:00`);
  return (madrid(winter) === `${first} 00:00:00` ? winter : new Date(`${first}T00:00:00+02:00`)).toISOString();
}

app.get('/api/locations', (req, res) => {
  const monthStart = madridMonthStart();
  const rows = db
    .prepare(
      `SELECT l.id, l.short, l.title, l.average, l.total, l.last_sync, l.read_only,
        (SELECT COUNT(*) FROM reviews r WHERE r.location_id = l.id AND r.reply IS NULL) AS pending,
        (SELECT COUNT(*) FROM reviews r WHERE r.location_id = l.id AND r.reply IS NULL AND r.stars <= 3) AS pending_low,
        (SELECT COUNT(*) FROM reviews r WHERE r.location_id = l.id AND r.create_time >= date('now', '-30 days')) AS last30,
        (SELECT ROUND(AVG(stars), 2) FROM reviews r WHERE r.location_id = l.id AND r.create_time >= date('now', '-30 days')) AS avg30,
        (SELECT COUNT(*) FROM reviews r WHERE r.location_id = l.id AND r.create_time >= date('now', 'start of month')) AS month_count,
        (SELECT ROUND(AVG(stars), 2) FROM reviews r WHERE r.location_id = l.id AND r.create_time >= date('now', 'start of month')) AS month_avg,
        (SELECT COUNT(*) FROM reviews r WHERE r.location_id = l.id AND r.update_time >= ? AND r.create_time < ?) AS month_updated
       FROM locations l ORDER BY l.read_only, l.short`,
    )
    .all(monthStart, monthStart);
  res.json(rows.filter((l) => canSee(req.user, l.id)));
});

app.get('/api/reviews', (req, res) => {
  const { sql, params, order } = buildFilter(req.query, req.user);
  const pageSize = 30;
  const page = Math.max(1, Number(req.query.page) || 1);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM reviews r ${sql}`).get(...params).n;
  const rows = db
    .prepare(
      `SELECT ${REVIEW_COLUMNS} FROM ${REVIEW_FROM}
       ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize);
  res.json({ total, page, pageSize, reviews: rows });
});

app.get('/api/reviews.csv', (req, res) => {
  const { sql, params, order } = buildFilter(req.query, req.user);
  const rows = db
    .prepare(
      `SELECT ${REVIEW_COLUMNS} FROM ${REVIEW_FROM}
       ${sql} ORDER BY ${order}`,
    )
    .all(...params);
  sendCsv(
    res,
    'resenas',
    ['Fecha', 'Local', 'Autor', 'Estrellas', 'Reseña', 'Respuesta', 'Fecha respuesta', 'Actualizada'],
    rows.map((r) => [r.create_time.slice(0, 10), r.location, r.reviewer, r.stars, r.comment, r.reply, r.reply_time?.slice(0, 10),
      r.update_time.slice(0, 10) > r.create_time.slice(0, 10) ? r.update_time.slice(0, 10) : null]),
  );
});

app.post(
  '/api/sync',
  allow('canManage'),
  wrap(async (req, res) => {
    res.json({ results: await syncAll({ full: req.body?.full === true }) });
  }),
);

const getReview = db.prepare(`SELECT r.*, l.short, l.title, l.read_only AS joombo, ${LOCKED} FROM reviews r JOIN locations l ON l.id = r.location_id WHERE r.id = ?`);
const saveDraft = db.prepare(`
  INSERT INTO review_own (review_key, location_id, draft, draft_source) VALUES (?, ?, ?, ?)
  ON CONFLICT(review_key) DO UPDATE SET draft = excluded.draft, draft_source = excluded.draft_source`);
const savePublished = db.prepare(`
  INSERT INTO review_own (review_key, location_id, published_by, published_by_panel) VALUES (?, ?, ?, 1)
  ON CONFLICT(review_key) DO UPDATE SET draft = NULL, draft_source = NULL, published_by = excluded.published_by, published_by_panel = 1`);
const getSettings = db.prepare('SELECT * FROM reply_settings WHERE location_id = ?');

function reviewOr404(req) {
  const review = getReview.get(req.params.id);
  if (!review || !canSee(req.user, review.location_id)) throw Object.assign(new Error('Reseña no encontrada'), { status: 404 });
  return review;
}

// Los locales en solo lectura se responden en Joombo: así no se pisan dos respuestas en Google.
function writableReview(req) {
  const review = reviewOr404(req);
  if (review.read_only) throw Object.assign(new Error('Este local está en solo lectura: se responde desde Joombo.'), { status: 403 });
  return review;
}

app.post(
  '/api/reviews/:id/suggest',
  allow('canReply'),
  wrap(async (req, res) => {
    const review = writableReview(req);
    const { text, costUsd } = await suggestReply(review, review, getSettings.get(review.location_id));
    saveDraft.run(review.own_key, review.location_id, text, 'ia');
    res.json({ draft: text, costUsd });
  }),
);

app.put(
  '/api/reviews/:id/draft',
  allow('canReply'),
  wrap(async (req, res) => {
    const review = writableReview(req);
    const text = String(req.body?.draft ?? '').trim();
    saveDraft.run(review.own_key, review.location_id, text || null, text ? 'manual' : null);
    res.json({ ok: true });
  }),
);

// Publica en Google. Solo se llama tras confirmar en la interfaz; el texto lo envía la persona.
app.post(
  '/api/reviews/:id/publish',
  allow('canPublish'),
  wrap(async (req, res) => {
    const review = writableReview(req);
    const text = String(req.body?.text ?? '').trim();
    if (!text) return res.status(400).json({ error: 'La respuesta está vacía.' });
    if (text.length > 4000) return res.status(400).json({ error: 'La respuesta supera los 4.000 caracteres.' });
    if (review.joombo) {
      // Joombo también puede haber respondido desde la última sincronización: no se pisa su respuesta.
      const live = await currentReply(review.name);
      if ((live?.comment ?? null) !== review.reply) {
        db.prepare('UPDATE reviews SET reply = ?, reply_time = ? WHERE id = ?').run(live?.comment ?? null, live?.updateTime ?? null, review.id);
        return res.status(409).json({ error: 'La respuesta de esta reseña ha cambiado en Google (seguramente desde Joombo). No se ha publicado nada: recarga la página para verla.' });
      }
    }
    const reply = await putReply(review.name, text);
    db.prepare('UPDATE reviews SET reply = ?, reply_time = ? WHERE id = ?').run(
      reply?.comment ?? text,
      reply?.updateTime ?? new Date().toISOString(),
      review.id,
    );
    savePublished.run(review.own_key, review.location_id, req.user.username);
    res.json({ ok: true, reply: reply?.comment ?? text });
  }),
);

app.get('/api/settings/:loc', allow('canManage'), (req, res) => {
  const s = getSettings.get(req.params.loc);
  if (!s) return res.status(404).json({ error: 'Local no encontrado' });
  res.json(s);
});

app.put('/api/settings/:loc', allow('canManage'), (req, res) => {
  if (!getSettings.get(req.params.loc)) return res.status(404).json({ error: 'Local no encontrado' });
  const b = req.body || {};
  const clean = (v, max) => String(v ?? '').trim().slice(0, max);
  db.prepare(
    'UPDATE reply_settings SET instructions = ?, signature = ?, contact_email = ?, keywords = ? WHERE location_id = ?',
  ).run(clean(b.instructions, 2000), clean(b.signature, 200), clean(b.contact_email, 200), clean(b.keywords, 1000), req.params.loc);
  res.json(getSettings.get(req.params.loc));
});

// ---------- Seguimiento por local ----------
const locationExists = db.prepare('SELECT id, short, title FROM locations WHERE id = ?');
function locationOr404(req) {
  const loc = locationExists.get(req.params.loc);
  if (!loc || !canSee(req.user, loc.id)) throw Object.assign(new Error('Local no encontrado'), { status: 404 });
  return loc;
}

// Sin `from` ni `to` compara todo el histórico (el navegador manda siempre el periodo elegido).
function compareFrom({ query: q, user }) {
  const data = compare(toInstant(q.from, 0), toInstant(q.to, 1), toInstant(q.prevFrom, 0), toInstant(q.prevTo, 1));
  return { ...data, locations: data.locations.filter((l) => canSee(user, l.id)) };
}
app.get('/api/tracking/compare', (req, res) => res.json(compareFrom(req)));

// Descargas de seguimiento: siempre con todos los locales que puede ver quien descarga.
const managedIn = (readOnly) => (readOnly ? 'Joombo' : 'Panel');
const percent = (rate) => (rate == null ? null : rate * 100);
const madridDay = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }); // AAAA-MM-DD

app.get('/api/tracking/compare.csv', (req, res) => {
  const { range, locations } = compareFrom(req);
  const from = range.from ? madridDay(Date.parse(range.from)) : 'Todo';
  const to = madridDay(Date.parse(range.to) - 1);
  sendCsv(
    res,
    'comparativa-locales',
    ['Local', 'Se gestiona en', 'Desde', 'Hasta', 'Nota en Google', 'Total en Google', 'Reseñas del periodo',
      'Reseñas del periodo anterior', 'Media del periodo', 'De 1-3 estrellas', 'De 4-5 estrellas', '% respondidas',
      'Horas hasta responder (mediana)', 'Sin responder (total)', 'Sin responder de 1-3 estrellas'],
    locations.map((l) => [l.short, managedIn(l.readOnly), from, to, l.googleAverage, l.googleTotal, l.period.count,
      l.prev?.count, l.period.avg, l.period.neg, l.period.pos, percent(l.period.replyRate), l.period.medianHours,
      l.pending, l.pendingLow]),
  );
});

app.get('/api/tracking/monthly.csv', (req, res) => {
  const locations = db.prepare('SELECT id, short, read_only FROM locations ORDER BY read_only, short').all().filter((l) => canSee(req.user, l.id));
  sendCsv(
    res,
    'evolucion-locales',
    ['Mes', 'Local', 'Se gestiona en', 'Reseñas', 'Media', 'De 1-3 estrellas', 'De 4-5 estrellas', 'Respondidas',
      '% respondidas', 'Horas hasta responder (mediana)'],
    locations.flatMap((l) =>
      monthly(l.id, 12).map((m) => [m.month, l.short, managedIn(l.read_only), m.count, m.avg, m.neg, m.pos, m.replied,
        percent(m.replyRate), m.medianHours]),
    ),
  );
});

app.get(
  '/api/tracking/:loc/monthly',
  wrap(async (req, res) => {
    locationOr404(req);
    const months = Math.min(36, Math.max(3, Number(req.query.months) || 12));
    res.json(monthly(req.params.loc, months));
  }),
);

const latestReport = db.prepare(
  'SELECT days, analyzed, available, created_at, report FROM topic_reports WHERE location_id = ? ORDER BY id DESC LIMIT 1',
);

app.get(
  '/api/tracking/:loc/topics',
  wrap(async (req, res) => {
    locationOr404(req);
    const row = latestReport.get(req.params.loc);
    res.json(row ? { ...row, report: withQuotes(JSON.parse(row.report)) } : null);
  }),
);

// Lanza un análisis nuevo con la IA (cuesta dinero: solo cuando la persona lo pide).
app.post(
  '/api/tracking/:loc/topics',
  allow('canManage'),
  wrap(async (req, res) => {
    const loc = locationOr404(req);
    const days = [30, 90, 180, 365].includes(Number(req.body?.days)) ? Number(req.body.days) : 90;
    const all = negativeReviews(loc.id, days);
    if (all.length < 3) {
      return res.status(400).json({ error: `Solo hay ${all.length} reseñas negativas con texto en ese periodo; no da para sacar temas.` });
    }
    const sample = all.slice(0, MAX_TOPIC_REVIEWS);
    const report = withoutQuotes(await analyzeComplaints(loc, sample));
    const createdAt = new Date().toISOString();
    db.prepare(
      'INSERT INTO topic_reports (location_id, days, analyzed, available, created_at, report) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(loc.id, days, sample.length, all.length, createdAt, JSON.stringify(report));
    res.json({ days, analyzed: sample.length, available: all.length, created_at: createdAt, report: withQuotes(report) });
  }),
);

app.get('/api/ai-usage', allow('canManage'), (req, res) => res.json(usageSummary()));

// ---------- Códigos QR ----------
// Cada usuario ve e imprime los QR de sus locales; crearlos, renombrarlos o retirarlos necesita canManage.
app.get('/api/qr', (req, res) => {
  const locations = qrSummary(toInstant(req.query.from, 0), toInstant(req.query.to, 1));
  res.json({ local: IS_LOCAL, locations: locations.filter((l) => canSee(req.user, l.id)) });
});
app.post('/api/qr', allow('canManage'), wrap((req, res) => res.status(201).json(createPoint(String(req.body?.location_id ?? ''), req.body?.label))));
app.put('/api/qr/:id', allow('canManage'), wrap((req, res) => res.json(updatePoint(req.params.id, req.body || {}))));
app.get(
  '/api/qr/:id/image.png',
  wrap(async (req, res) => {
    const point = getPoint(req.params.id);
    if (!canSee(req.user, point.location_id)) return res.status(404).json({ error: 'QR no encontrado' });
    if (req.query.download) res.attachment(`qr-${point.location}-${point.label}.png`);
    res.type('png').send(await qrPng(point.code));
  }),
);

// ---------- Sincronización automática ----------
// Se comprueba cada 15 minutos si toca, así un reinicio del servidor ni la repite ni se la salta.
// Con la base de datos vacía (primer arranque) hace la copia completa. También toca si a algún local
// le falta el enlace para dejar reseñas (a donde llevan los QR) o si faltan por buscar otras fichas.
const RETRY_MS = 60 * 60 * 1000;
let lastAttempt = 0;
async function autoSync() {
  const { oldest, missing } = db
    .prepare('SELECT MIN(last_sync) AS oldest, SUM(last_sync IS NULL OR full_sync IS NULL OR review_url IS NULL) AS missing FROM locations')
    .get();
  const due = missing > 0 || !locationsDiscovered() || Date.now() - Date.parse(oldest) >= SYNC_EVERY_HOURS * 3600 * 1000;
  if (!due || Date.now() - lastAttempt < RETRY_MS) return;
  lastAttempt = Date.now();
  try {
    const results = await syncAll();
    console.log('Sincronización automática:', results.map((r) => `${r.location} ${r.read}`).join(' · '));
  } catch (error) {
    console.error('Falló la sincronización automática (se reintenta en 1 hora):', error.message);
  }
}

// Se borra lo caducado antes de enseñar nada y después cada 15 minutos, aunque Google no responda.
purgeExpired();
setInterval(() => {
  try {
    purgeExpired();
  } catch (error) {
    console.error('No se pudieron borrar las copias caducadas (se reintenta en 15 minutos):', error.message);
  }
}, 15 * 60 * 1000);

app.listen(PORT, HOST, () => {
  console.log(`Panel de reseñas en http://${HOST}:${PORT}`);
  if (SYNC_EVERY_HOURS > 0) {
    autoSync();
    setInterval(autoSync, 15 * 60 * 1000);
  }
});
