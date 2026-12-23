// Copia las reseñas de Google a la base de datos local.
import { db, markLocationsDiscovered } from './db.js';
import { OTHER_NAMES } from './config.js';
import { getAccountName, getLocationInfo, listLocations, listReviews } from './google.js';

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
  INSERT INTO reviews (id, name, location_id, reviewer, stars, comment, create_time, update_time, reply, reply_time)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name, reviewer = excluded.reviewer, stars = excluded.stars,
    comment = excluded.comment, update_time = excluded.update_time,
    reply = excluded.reply, reply_time = excluded.reply_time,
    -- si ya hay respuesta publicada, el borrador deja de tener sentido
    draft = CASE WHEN excluded.reply IS NOT NULL THEN NULL ELSE reviews.draft END,
    draft_source = CASE WHEN excluded.reply IS NOT NULL THEN NULL ELSE reviews.draft_source END
`);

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
    db.prepare('INSERT INTO locations (id, short, title, read_only) VALUES (?, ?, ?, 1)').run(loc.id, short, loc.title);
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
  const account = await getAccountName();
  const results = [];
  // Si esto falla, los locales que ya están se sincronizan igual y se vuelve a intentar la próxima vez.
  await discoverLocations(account).catch((e) => console.error('No se pudieron buscar más locales:', e.message));
  const locations = db.prepare('SELECT id, short, read_only FROM locations ORDER BY read_only, short').all();
  for (const loc of locations) {
    try {
      results.push(await syncLocation(account, loc, full));
    } catch (error) {
      if (!loc.read_only) throw error;
      // Un problema en un local de solo lectura no deja sin actualizar a los demás.
      console.error(`No se pudo sincronizar ${loc.short}:`, error.message);
    }
  }
  return results;
}

async function syncLocation(account, loc, full) {
  const row = db.prepare('SELECT last_sync, title, review_url FROM locations WHERE id = ?').get(loc.id);
  const since = !full && row?.last_sync ? Date.parse(row.last_sync) - MARGIN_MS : null;
  const startedAt = new Date().toISOString();
  let count = 0;

  const summary = await listReviews(account, loc.id, (reviews) => {
    db.exec('BEGIN');
    for (const r of reviews) {
      upsert.run(
        r.reviewId,
        r.name,
        loc.id,
        r.reviewer?.isAnonymous ? 'Anónimo' : r.reviewer?.displayName || 'Anónimo',
        STARS[r.starRating] ?? 0,
        originalText(r.comment),
        r.createTime,
        r.updateTime,
        r.reviewReply?.comment ?? null,
        r.reviewReply?.updateTime ?? null,
      );
      count++;
    }
    db.exec('COMMIT');
    if (since === null || !reviews.length) return true;
    return Date.parse(reviews.at(-1).updateTime) > since; // seguir solo si quedan recientes
  });

  const info = row?.title && row?.review_url ? null : await getLocationInfo(loc.id);
  const title = row?.title || info.title;
  const reviewUrl = row?.review_url || info.reviewUrl;
  db.prepare('UPDATE locations SET title = ?, review_url = ?, average = ?, total = ?, last_sync = ? WHERE id = ?').run(
    title,
    reviewUrl,
    summary?.averageRating ?? null,
    summary?.totalReviewCount ?? null,
    startedAt,
    loc.id,
  );
  return { location: loc.short, read: count, total: summary?.totalReviewCount ?? 0 };
}
