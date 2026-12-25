// Protección del panel cuando se publica en internet: inicio de sesión, freno a quien prueba
// contraseñas y rechazo de peticiones que vengan de otras webs.
import { LOCAL_ADMIN, login, logout, userFromPassword, userFromSession } from './users.js';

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

// Cuenta el intento de esta IP y dice si puede seguir. Se cuenta antes de comprobar la contraseña, para
// que muchos intentos a la vez no se salten el límite. Si acierta, hay que borrar su cuenta.
function attempt(failures, ip) {
  const now = Date.now();
  if (failures.size > 5000) for (const [key, f] of failures) if (f.until <= now) failures.delete(key);
  if (failures.get(ip)?.until <= now) failures.delete(ip);
  const count = failures.get(ip)?.count || 0;
  if (count >= MAX_FAILURES) return false;
  failures.set(ip, { count: count + 1, until: now + WINDOW_MS });
  return true;
}
const loginFailures = new Map(); // ip -> { count, until }
const apiFailures = new Map(); // aparte, para que un programa mal configurado no bloquee la pantalla

export async function handleLogin(req, res) {
  if (!attempt(loginFailures, req.ip)) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
  const session = await login(req.body?.username, req.body?.password);
  if (!session) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  loginFailures.delete(req.ip);
  res.cookie(COOKIE, session.token, { ...cookieOptions(req), maxAge: session.maxAge }).json({ ok: true });
}

export function handleLogout(req, res) {
  logout(sessionToken(req));
  res.clearCookie(COOKIE, cookieOptions(req)).json({ ok: true });
}

// Deja en req.user a quien hace la petición. Sin contraseña configurada (solo posible en el propio
// ordenador) entra como administrador.
export const requireUser = (enabled) => async (req, res, next) => {
  req.user = enabled ? userFromSession(sessionToken(req)) : LOCAL_ADMIN;
  const [, basic] = /^Basic (\S+)$/i.exec(req.headers.authorization || '') || [];
  if (!req.user && basic && req.path.startsWith('/api/')) {
    if (!attempt(apiFailures, req.ip)) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
    const [name, ...password] = Buffer.from(basic, 'base64').toString().split(':');
    req.user = await userFromPassword(name, password.join(':'));
    if (req.user) apiFailures.delete(req.ip);
  }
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
