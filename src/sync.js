// Copia las reseñas de Google a la base de datos local.
import { db, markLocationsDiscovered, reviewKey } from './db.js';
import { OTHER_NAMES } from './config.js';
import { getAccountName, getLocationInfo, listLocations, listReviews } from './google.js';
import { flushDisk, purgeExpired, RENEW_DAYS } from './retention.js';

const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const MARGIN_MS = 7 * 24 * 3600 * 1000; // en incremental, re-leemos una semana por si hubo cambios

// Google devuelve "(Translated by Google) <traducción>\n\n(Original)\n<texto>" cuando la reseña
// no está en el idioma de la cuenta. Guardamos solo el original.
export function originalText(comment) {
  if (!comment) return null;
  const m = comment.match(/\(Original\)\s*([\s\S]+)$/);
  return (m ? m[1] : comment).trim();
}

const upsert = db.prepare(`
  INSERT INTO reviews (id, own_key, name, location_id, reviewer, stars, comment, create_time, update_time, reply, reply_time, downloaded_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name, reviewer = excluded.reviewer, stars = excluded.stars,
    comment = excluded.comment, update_time = excluded.update_time,
    reply = excluded.reply, reply_time = excluded.reply_time, downloaded_at = excluded.downloaded_at
`);
// Si ya hay respuesta publicada, el borrador deja de tener sentido.
const dropDraft = db.prepare('UPDATE review_own SET draft = NULL, draft_source = NULL WHERE review_key = ? AND draft IS NOT NULL');

// Añade en solo lectura las fichas de la cuenta que aún no están en el panel. Las que ya están no se tocan.
const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
function shortName({ title, address }) {
  const known = (text) => OTHER_NAMES.find((n) => plain(text).includes(plain(n)));
  const rest = title.replace(/juancho['’´`]?s\s*(bbq)?/i, '').replace(/^[\s\-–—|·,:(]+|[\s\-–—|·,:)]+$/g, '');
  return known(title) || known(address) || rest || address || title;
}

async function discoverLocations(account) {
  const known = new Set(db.prepare('SELECT id FROM locations').all().map((l) => l.id));
  for (const loc of await listLocations(account)) {
    if (known.has(loc.id)) continue;
    const short = shortName(loc);
    db.prepare('INSERT INTO locations (id, short, title, info_at, read_only) VALUES (?, ?, ?, ?, 1)').run(loc.id, short, loc.title, new Date().toISOString());
    db.prepare('INSERT OR IGNORE INTO reply_settings (location_id) VALUES (?)').run(loc.id);
    console.log(`Local añadido en solo lectura: ${short}`);
  }
  markLocationsDiscovered();
}

let running = null;

export function syncAll({ full = false } = {}) {
  // Evita dos sincronizaciones a la vez: la segunda espera a la primera.
  running ??= doSync(full).finally(() => (running = null));
  return running;
}

async function doSync(full) {
  purgeExpired();
  const allLocations = () => db.prepare('SELECT id, short, read_only FROM locations ORDER BY read_only, short').all();
  const setError = db.prepare('UPDATE locations SET sync_error = ? WHERE id = ?');
  let account;
  try {
    account = await getAccountName();
  } catch (error) {
    for (const loc of allLocations()) setError.run(error.message, loc.id);
    throw error;
  }
  const results = [];
  // Si esto falla, los locales que ya están se sincronizan igual y se vuelve a intentar la próxima vez.
  await discoverLocations(account).catch((e) => console.error('No se pudieron buscar más locales:', e.message));
  let failure = null;
  for (const loc of allLocations()) {
    try {
      const { warning, ...result } = await syncLocation(account, loc, full);
      setError.run(warning, loc.id);
      if (warning) console.error(`${loc.short}: ${warning}`);
      results.push(result);
    } catch (error) {
      // Un problema en un local no deja a los demás sin renovar. Si es de los nuestros, se avisa al final.
      setError.run(error.message, loc.id);
      console.error(`No se pudo sincronizar ${loc.short}:`, error.message);
      if (!loc.read_only) failure ??= error;
    }
  }
  flushDisk();
  if (failure) throw failure;
  return results;
}

async function syncLocation(account, loc, forceFull) {
  const row = db.prepare('SELECT last_sync, full_sync, title, review_url FROM locations WHERE id = ?').get(loc.id);
  // Cada RENEW_DAYS días se vuelve a descargar todo, también lo antiguo, para que ninguna copia caduque.
  const renewalDue = !row.full_sync || Date.now() - Date.parse(row.full_sync) >= RENEW_DAYS * 24 * 3600 * 1000;
  const full = forceFull || renewalDue || !row.last_sync;
  const since = full ? null : Date.parse(row.last_sync) - MARGIN_MS;
  const startedAt = new Date().toISOString();
  const seen = new Set();

  let requestedAt = startedAt; // cada página se fecha cuando se pidió, no cuando se guarda
  const summary = await listReviews(account, loc.id, (reviews) => {
    db.exec('BEGIN');
    try {
      for (const r of reviews) {
        const key = reviewKey(r.reviewId);
        upsert.run(
          r.reviewId,
          key,
          r.name,
          loc.id,
          r.reviewer?.isAnonymous ? 'Anónimo' : r.reviewer?.displayName || 'Anónimo',
          STARS[r.starRating] ?? 0,
          originalText(r.comment),
          r.createTime,
          r.updateTime,
          r.reviewReply?.comment ?? null,
          r.reviewReply?.updateTime ?? null,
          requestedAt,
        );
        if (r.reviewReply?.comment != null) dropDraft.run(key);
        seen.add(r.reviewId);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    requestedAt = new Date().toISOString();
    if (since === null || !reviews.length) return true;
    return Date.parse(reviews.at(-1).updateTime) > since; // seguir solo si quedan recientes
  });

  if (full || !row.title || !row.review_url) {
    const infoAt = new Date().toISOString();
    const info = await getLocationInfo(loc.id);
    db.prepare('UPDATE locations SET title = ?, review_url = ?, info_at = ? WHERE id = ?').run(info.title ?? null, info.reviewUrl, infoAt, loc.id);
  }

  const total = summary?.totalReviewCount ?? null;
  let warning = null;
  if (full) {
    // Lo que no ha vuelto ya no está en Google: se borra. Si han llegado bastantes menos de las que
    // Google dice tener, la lista no es de fiar: no se borra nada (caducará solo) y se reintenta.
    const stored = db.prepare('SELECT COUNT(*) AS n FROM reviews WHERE location_id = ?').get(loc.id).n;
    const complete = total === null ? stored === 0 : seen.size >= total * 0.98;
    if (complete) {
      const { changes } = db.prepare('DELETE FROM reviews WHERE location_id = ? AND downloaded_at < ?').run(loc.id, startedAt);
      if (changes) console.log(`${loc.short}: ${changes} reseñas que ya no están en Google, borradas.`);
      db.prepare('UPDATE locations SET full_sync = ? WHERE id = ?').run(startedAt, loc.id);
    } else {
      warning = `Google ha devuelto ${seen.size} reseñas de ${total ?? 'un total desconocido'}. Se vuelve a intentar.`;
    }
  }
  db.prepare('UPDATE locations SET average = ?, total = ?, last_sync = ? WHERE id = ?').run(summary?.averageRating ?? null, total, startedAt, loc.id);
  return { location: loc.short, read: seen.size, total: total ?? 0, warning };
}
