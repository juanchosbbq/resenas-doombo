// Protección del panel cuando se publica en internet: contraseña compartida, freno a quien
// prueba contraseñas y rechazo de peticiones que vengan de otras webs.
import crypto from 'node:crypto';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
export const MIN_PASSWORD_LENGTH = 12;

const digest = (s) => crypto.createHash('sha256').update(s).digest();

// HTTP Basic: el usuario da igual, solo se comprueba la contraseña.
export function requirePassword(password) {
  const expected = digest(password);
  const failures = new Map(); // ip -> { count, until }

  return (req, res, next) => {
    const now = Date.now();
    const entry = failures.get(req.ip);
    if (entry && entry.until <= now) failures.delete(req.ip);
    else if (entry && entry.count >= MAX_FAILURES) {
      return res
        .set('Retry-After', String(Math.ceil((entry.until - now) / 1000)))
        .status(429)
        .send('Demasiados intentos. Espera unos minutos.');
    }

    const [scheme, b64 = ''] = (req.headers.authorization || '').split(' ');
    if (scheme.toLowerCase() === 'basic') {
      const given = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
      if (crypto.timingSafeEqual(digest(given), expected)) {
        failures.delete(req.ip);
        return next();
      }
      if (failures.size > 5000) for (const [ip, f] of failures) if (f.until <= now) failures.delete(ip);
      failures.set(req.ip, { count: (failures.get(req.ip)?.count || 0) + 1, until: now + WINDOW_MS });
    }
    res
      .set('WWW-Authenticate', 'Basic realm="Resenas", charset="UTF-8"')
      .status(401)
      .send('Acceso restringido');
  };
}

// El navegador reenvía la contraseña guardada aunque la petición la lance otra web. Las acciones
// (publicar, sincronizar, gastar IA) solo se aceptan si salen del propio panel.
export function sameOriginOnly(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const site = req.headers['sec-fetch-site'];
  let ok = !site || site === 'same-origin' || site === 'none';
  if (ok && req.headers.origin) {
    try {
      ok = new URL(req.headers.origin).host === req.headers.host;
    } catch {
      ok = false;
    }
  }
  if (!ok) return res.status(403).json({ error: 'Petición rechazada: no viene del panel.' });
  next();
}
