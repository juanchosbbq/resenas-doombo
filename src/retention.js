// Plazo de conservación del contenido de Google: su norma no deja guardarlo más de 30 días.
// https://developers.google.com/my-business/content/policies ("Content storage")
// - Cada copia lleva la fecha de su última descarga; el plazo cuenta desde ahí, no desde la reseña.
// - sync.js vuelve a descargarlo todo cada RENEW_DAYS días. Aquí se borra lo que no se renovó a tiempo.
// - Lo nuestro (borradores, quién publicó) vive en `review_own` y no caduca.
import { db } from './db.js';
import { SYNC_EVERY_HOURS } from './config.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
export const RENEW_DAYS = 7; // deja unas 3 semanas para arreglar un fallo antes de que caduque nada
export const DELETE_DAYS = 29; // un día de margen sobre el máximo de 30
const URGENT_DAYS = 7;

const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();

// Vacía el registro intermedio de SQLite, donde quedan restos de lo borrado o sustituido.
export const flushDisk = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

export function purgeExpired() {
  const cutoff = isoAgo(DELETE_DAYS * DAY);
  db.exec('BEGIN IMMEDIATE');
  let deleted;
  let cleared;
  try {
    // El local que pierde reseñas necesita otra copia completa.
    db.prepare(
      'UPDATE locations SET full_sync = NULL WHERE id IN (SELECT location_id FROM reviews WHERE downloaded_at IS NULL OR downloaded_at <= ?)',
    ).run(cutoff);
    deleted = db.prepare('DELETE FROM reviews WHERE downloaded_at IS NULL OR downloaded_at <= ?').run(cutoff).changes;
    // La ficha también es contenido de Google: nota, total, nombre y enlace para dejar reseñas.
    cleared = db
      .prepare('UPDATE locations SET average = NULL, total = NULL WHERE (average IS NOT NULL OR total IS NOT NULL) AND (last_sync IS NULL OR last_sync <= ?)')
      .run(cutoff).changes;
    cleared += db
      .prepare('UPDATE locations SET title = NULL, review_url = NULL WHERE (title IS NOT NULL OR review_url IS NOT NULL) AND (info_at IS NULL OR info_at <= ?)')
      .run(cutoff).changes;
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (deleted || cleared) {
    flushDisk();
    console.log(`Copias de Google caducadas y borradas: ${deleted} reseñas y ${cleared} datos de fichas.`);
  }
  return { deleted, cleared };
}

const copies = db.prepare(`
  SELECT l.short, l.last_sync, l.full_sync, l.sync_error,
    (SELECT MIN(downloaded_at) FROM reviews r WHERE r.location_id = l.id) AS reviews_at,
    CASE WHEN l.average IS NOT NULL OR l.total IS NOT NULL THEN l.last_sync END AS rating_at,
    CASE WHEN l.title IS NOT NULL OR l.review_url IS NOT NULL THEN l.info_at END AS info_at
  FROM locations l ORDER BY l.read_only, l.short`);

// Estado de las copias para el aviso del panel: 'ok', 'warning' (hay que mirarlo), 'urgent' (queda
// una semana o menos) o 'expired' (ya se ha borrado algo por no poder renovarlo).
export function storageStatus() {
  const now = Date.now();
  const late = SYNC_EVERY_HOURS > 0 ? (SYNC_EVERY_HOURS + 12) * HOUR : Infinity;
  const locations = copies.all().map((l) => {
    const dates = [l.reviews_at, l.rating_at, l.info_at].filter(Boolean).sort();
    const oldest = dates[0] ?? null;
    const daysLeft = oldest ? Math.max(0, Math.floor((Date.parse(oldest) + DELETE_DAYS * DAY - now) / DAY)) : null;
    let level = 'ok';
    if (l.sync_error && now - Date.parse(l.last_sync ?? 0) > late) level = 'warning';
    if (l.sync_error && now - Date.parse(l.full_sync ?? 0) > (RENEW_DAYS + 3) * DAY) level = 'warning';
    if (oldest && now - Date.parse(oldest) > (RENEW_DAYS + 3) * DAY) level = 'warning'; // renovación atrasada
    if (daysLeft !== null && daysLeft <= URGENT_DAYS) level = 'urgent';
    if (l.last_sync && now - Date.parse(l.last_sync) >= DELETE_DAYS * DAY) level = 'expired';
    return { short: l.short, level, oldest, lastSync: l.last_sync, error: l.sync_error };
  });
  const order = ['ok', 'warning', 'urgent', 'expired'];
  const affected = locations.filter((l) => l.level !== 'ok');
  const level = order[Math.max(0, ...affected.map((l) => order.indexOf(l.level)))];
  const oldest = affected.map((l) => l.oldest).filter(Boolean).sort()[0] ?? null;
  const error = affected.find((l) => l.error)?.error ?? null;
  return {
    level,
    locations: affected.map((l) => l.short),
    lastSync: affected.map((l) => l.lastSync).filter(Boolean).sort()[0] ?? null,
    deleteAt: oldest ? new Date(Date.parse(oldest) + DELETE_DAYS * DAY).toISOString() : null,
    // Con la sesión caducada o retirada, reintentar no lo arregla: hay que volver a conectar la cuenta.
    reconnect: /no renovó la sesión|Google API 40[13]|No hay sesión de Google|Faltan las credenciales/.test(error ?? ''),
    error,
  };
}
