// Códigos QR por local y zona (mesas, barra, ticket…). Cada QR lleva a dejar una reseña en Google y
// cuenta el escaneo. No se asocian a empleados ni se guarda ningún dato de quien escanea
// (ver "Normas de Google" en docs/CONTEXTO.md).
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { db } from './db.js';
import { LOCATIONS, PUBLIC_URL } from './config.js';

const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // sin caracteres que se confundan (i, l, o, 0, 1)
const newCode = () => Array.from({ length: 8 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');

const insertPoint = db.prepare('INSERT INTO qr_points (location_id, label, code, created_at) VALUES (?, ?, ?, ?)');
const pointById = db.prepare(
  `SELECT p.id, p.location_id, p.label, p.code, p.active, l.short AS location, l.review_url
   FROM qr_points p JOIN locations l ON l.id = p.location_id WHERE p.id = ?`,
);
const pointByCode = db.prepare(
  `SELECT p.id, p.active, l.review_url FROM qr_points p JOIN locations l ON l.id = p.location_id WHERE p.code = ?`,
);
const insertScan = db.prepare('INSERT INTO qr_scans (point_id, scanned_at) VALUES (?, ?)');

const fail = (status, message) => Object.assign(new Error(message), { status });

function cleanLabel(value) {
  const label = String(value ?? '').trim().slice(0, 40);
  if (!label) throw fail(400, 'Ponle un nombre a la zona (por ejemplo, Mesas).');
  return label;
}

export function createPoint(locationId, label) {
  const loc = db.prepare('SELECT read_only FROM locations WHERE id = ?').get(locationId);
  if (!loc) throw fail(404, 'Local no encontrado');
  if (loc.read_only) throw fail(403, 'Este local usa los QR de Joombo.');
  const { lastInsertRowid } = insertPoint.run(locationId, cleanLabel(label), newCode(), new Date().toISOString());
  return pointById.get(lastInsertRowid);
}

export function getPoint(id) {
  const point = pointById.get(Number(id) || 0);
  if (!point) throw fail(404, 'QR no encontrado');
  return point;
}

// El código no cambia nunca: los QR ya impresos siguen funcionando aunque se renombre la zona.
export function updatePoint(id, { label, active }) {
  const point = getPoint(id);
  db.prepare('UPDATE qr_points SET label = ?, active = ? WHERE id = ?').run(
    label === undefined ? point.label : cleanLabel(label),
    active === undefined ? point.active : active ? 1 : 0,
    point.id,
  );
  return getPoint(id);
}

// Cada local empieza con un QR general.
const hasPoints = db.prepare('SELECT 1 FROM qr_points WHERE location_id = ? LIMIT 1');
for (const l of LOCATIONS) if (!hasPoints.get(l.id)) createPoint(l.id, 'General');

export const scanUrl = (code) => `${PUBLIC_URL}/q/${code}`;
export const qrPng = (code) => QRCode.toBuffer(scanUrl(code), { width: 1200, margin: 4, errorCorrectionLevel: 'M' });

// Escaneos por zona y reseñas nuevas por local en el mismo periodo. Son dos cifras independientes:
// Google no dice qué reseñas vienen de un QR.
export function qrSummary(from, to) {
  const lo = from ?? '';
  const hi = to ?? '9999';
  const points = db
    .prepare(
      `SELECT p.id, p.location_id, p.label, p.code, p.active,
         (SELECT COUNT(*) FROM qr_scans s WHERE s.point_id = p.id AND s.scanned_at >= ? AND s.scanned_at < ?) AS scans,
         (SELECT MAX(scanned_at) FROM qr_scans s WHERE s.point_id = p.id) AS last_scan
       FROM qr_points p ORDER BY p.active DESC, p.id`,
    )
    .all(lo, hi);
  const locations = db
    .prepare(
      `SELECT l.id, l.short, l.review_url,
         (SELECT COUNT(*) FROM reviews r WHERE r.location_id = l.id AND r.create_time >= ? AND r.create_time < ?) AS reviews
       FROM locations l WHERE l.read_only = 0 ORDER BY l.short`,
    )
    .all(lo, hi);
  return locations.map((l) => {
    const own = points.filter((p) => p.location_id === l.id).map((p) => ({ ...p, url: scanUrl(p.code) }));
    return {
      id: l.id,
      short: l.short,
      ready: Boolean(l.review_url),
      reviews: l.reviews,
      scans: own.reduce((n, p) => n + p.scans, 0),
      points: own,
    };
  });
}

// ---------- Escaneo (ruta pública, sin contraseña) ----------
// Si el mismo móvil recarga o vuelve a escanear en 10 minutos, cuenta una sola vez. La huella vive
// solo en memoria y no se puede revertir: ni la IP ni el dispositivo llegan a la base de datos.
const REPEAT_MS = 10 * 60 * 1000;
const salt = crypto.randomBytes(16);
const recent = new Map(); // huella -> instante en que caduca
const BOTS = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack|curl|wget/i;

function isNewScan(pointId, ip, agent) {
  const now = Date.now();
  if (recent.size > 5000) for (const [k, until] of recent) if (until <= now) recent.delete(k);
  const key = crypto.createHmac('sha256', salt).update(`${pointId}|${ip}|${agent}`).digest('base64');
  if ((recent.get(key) ?? 0) > now) return false;
  recent.set(key, now + REPEAT_MS);
  return true;
}

const page = (text) => `<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Juancho's BBQ</title>
<body style="font:18px/1.5 Arial,sans-serif;max-width:28em;margin:20vh auto;padding:0 24px;text-align:center"><p>${text}</p></body></html>`;

export function handleScan(req, res) {
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
  const point = pointByCode.get(String(req.params.code).toLowerCase());
  if (!point) return res.status(404).send(page('Este código no existe. Pregunta al equipo del local.'));
  if (!point.review_url) return res.status(503).send(page('Ahora mismo no podemos abrir la página de reseñas. Inténtalo más tarde.'));
  const agent = req.get('user-agent') || '';
  // Un QR retirado que siga impreso funciona para el cliente, pero ya no cuenta.
  if (req.method === 'GET' && point.active && !BOTS.test(agent) && isNewScan(point.id, req.ip, agent)) {
    insertScan.run(point.id, new Date().toISOString());
  }
  res.redirect(302, point.review_url);
}
