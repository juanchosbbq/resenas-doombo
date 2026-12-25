// Protección del panel cuando se publica en internet: inicio de sesión, freno a quien prueba
// contraseñas y rechazo de peticiones que vengan de otras webs.
import { LOCAL_ADMIN, login, logout, userFromSession } from './users.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const COOKIE = 'sesion';
export const MIN_PASSWORD_LENGTH = 12;

function sessionToken(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE) return value;
  }
  return null;
}

const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });

const failures = new Map(); // ip -> { count, until }

export async function handleLogin(req, res) {
  const now = Date.now();
  if (failures.size > 5000) for (const [ip, f] of failures) if (f.until <= now) failures.delete(ip);
  const entry = failures.get(req.ip);
  if (entry && entry.until <= now) failures.delete(req.ip);
  else if (entry && entry.count >= MAX_FAILURES) {
    return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
  }
  // Se cuenta antes de comprobar, para que muchos intentos a la vez no se salten el límite.
  failures.set(req.ip, { count: (failures.get(req.ip)?.count || 0) + 1, until: now + WINDOW_MS });
  const session = await login(req.body?.username, req.body?.password);
  if (!session) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  failures.delete(req.ip);
  res.cookie(COOKIE, session.token, { ...cookieOptions(req), maxAge: session.maxAge }).json({ ok: true });
}

export function handleLogout(req, res) {
  logout(sessionToken(req));
  res.clearCookie(COOKIE, cookieOptions(req)).json({ ok: true });
}

// Deja en req.user a quien hace la petición. Sin contraseña configurada (solo posible en el propio
// ordenador) entra como administrador.
export const requireUser = (enabled) => (req, res, next) => {
  req.user = enabled ? userFromSession(sessionToken(req)) : LOCAL_ADMIN;
  if (req.user) return next();
  if (req.method === 'GET' && !req.path.startsWith('/api/')) return res.redirect(302, '/login');
  res.status(401).json({ error: 'Inicia sesión para continuar.' });
};

// `permission`: admin, canManage, canReply o canPublish (ver ROLES en users.js).
export const allow = (permission) => (req, res, next) => {
  if (req.user?.[permission] === true) return next();
  res.status(403).json({ error: 'Tu usuario no tiene permiso para hacer esto.' });
};

// El navegador manda la sesión aunque la petición la lance otra web. Las acciones (entrar, publicar,
// sincronizar, gastar IA) solo se aceptan si salen del propio panel.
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
