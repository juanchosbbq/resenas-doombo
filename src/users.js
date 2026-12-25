// Usuarios y sesiones del panel.
// - El usuario "admin" entra con la contraseña APP_PASSWORD y no se puede borrar desde el panel.
// - Los demás se crean en Accesos, con uno de los tipos de ROLES.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db.js';
import { APP_PASSWORD } from './config.js';

const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 30 * 24 * 3600 * 1000;
const PASSWORD_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const fail = (status, message) => Object.assign(new Error(message), { status });

// admin: gestionar usuarios. canManage: ajustes, sincronizar, QR y análisis con IA. canReply: preparar
// respuestas. canPublish: publicarlas en Google ('choice' = se decide en cada usuario).
const ROLES = {
  admin: { admin: true, canManage: true, canReply: true, canPublish: true, everyLocation: true },
  manager: { admin: false, canManage: true, canReply: true, canPublish: true, everyLocation: true },
  local: { admin: false, canManage: false, canReply: true, canPublish: 'choice', everyLocation: false },
  reader: { admin: false, canManage: false, canReply: false, canPublish: false, everyLocation: false },
};

const ADMIN = Object.freeze({ username: 'admin', role: 'admin', ...ROLES.admin, locations: null });
export const LOCAL_ADMIN = ADMIN; // en el propio ordenador, sin contraseña

// Todas las comprobaciones de permisos pasan por aquí. `locations` = null significa todos.
export const canSee = (user, locationId) => user.locations === null || user.locations.includes(locationId);

// ---------- Contraseñas ----------
// Las genera el panel (59 bits al azar), se enseñan una sola vez y solo se guarda su hash.
const newPassword = () =>
  Array.from({ length: 3 }, () =>
    Array.from({ length: 4 }, () => PASSWORD_CHARS[crypto.randomInt(PASSWORD_CHARS.length)]).join(''),
  ).join('-');

async function hashPassword(password, salt = crypto.randomBytes(16)) {
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 32)).toString('hex')}`;
}

async function matches(password, stored) {
  const actual = await hashPassword(password, Buffer.from(stored.split(':')[0], 'hex'));
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(stored));
}
const NOBODY = await hashPassword(crypto.randomBytes(16).toString('hex'));

const sha = (s) => crypto.createHash('sha256').update(s).digest();

// ---------- Usuarios ----------
const locationsOf = db.prepare('SELECT location_id FROM user_locations WHERE user_id = ?');
const USER_COLUMNS = 'id, username, role, can_publish, all_locations';
function toUser(row) {
  const role = Object.hasOwn(ROLES, row.role) ? row.role : 'reader';
  const { everyLocation, ...can } = ROLES[role];
  return {
    id: row.id,
    username: row.username,
    role,
    ...can,
    canPublish: can.canPublish === 'choice' ? row.can_publish === 1 : can.canPublish,
    locations: everyLocation || row.all_locations === 1 ? null : locationsOf.all(row.id).map((l) => l.location_id),
  };
}

export const listUsers = () =>
  db
    .prepare(`SELECT ${USER_COLUMNS}, last_login FROM users ORDER BY username`)
    .all()
    .map((row) => ({ ...toUser(row), lastLogin: row.last_login }));

function cleanLocations(ids) {
  const exists = db.prepare('SELECT 1 FROM locations WHERE id = ?');
  const valid = [...new Set(Array.isArray(ids) ? ids.map(String) : [])].filter((id) => exists.get(id));
  if (!valid.length) throw fail(400, 'Elige al menos un local.');
  return valid;
}

// Valida lo que llega del formulario de alta o edición.
function cleanAccess({ role, locations, allLocations, canPublish }) {
  if (typeof role !== 'string' || !Object.hasOwn(ROLES, role)) throw fail(400, 'Elige el tipo de usuario.');
  const every = ROLES[role].everyLocation || allLocations === true;
  return {
    role,
    all: every ? 1 : 0,
    ids: every ? [] : cleanLocations(locations),
    publish: ROLES[role].canPublish === 'choice' ? (canPublish === true ? 1 : 0) : 0,
  };
}

function saveLocations(userId, ids) {
  db.prepare('DELETE FROM user_locations WHERE user_id = ?').run(userId);
  const add = db.prepare('INSERT INTO user_locations (user_id, location_id) VALUES (?, ?)');
  for (const id of ids) add.run(userId, id);
}

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function createUser({ username, ...rest }) {
  const name = String(username ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(name)) {
    throw fail(400, 'El usuario debe tener de 3 a 30 caracteres: letras sin acentos, números, punto o guion.');
  }
  const access = cleanAccess(rest);
  const password = newPassword();
  const hash = await hashPassword(password);
  if (name === 'admin' || db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) {
    throw fail(409, 'Ese usuario ya existe.');
  }
  transaction(() => {
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (username, password_hash, role, can_publish, all_locations, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(name, hash, access.role, access.publish, access.all, new Date().toISOString());
    saveLocations(lastInsertRowid, access.ids);
  });
  return { username: name, password };
}

function userOr404(id) {
  const row = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(Number(id) || 0);
  if (!row) throw fail(404, 'Usuario no encontrado');
  return row;
}

// Nadie se quita a sí mismo el acceso por error.
function notSelf(row, actor) {
  if (row.id === actor.id) throw fail(409, 'No puedes cambiar ni eliminar tu propio usuario.');
}

export function updateUser(id, body, actor) {
  const row = userOr404(id);
  notSelf(row, actor);
  const access = cleanAccess(body);
  transaction(() => {
    db.prepare('UPDATE users SET role = ?, can_publish = ?, all_locations = ? WHERE id = ?').run(
      access.role, access.publish, access.all, row.id,
    );
    saveLocations(row.id, access.ids);
  });
}

const closeSessions = (userId) => db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);

export async function resetPassword(id) {
  const row = userOr404(id);
  const password = newPassword();
  const hash = await hashPassword(password);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, row.id);
  closeSessions(row.id);
  return { username: row.username, password };
}

export function deleteUser(id, actor) {
  const row = userOr404(id);
  notSelf(row, actor);
  transaction(() => {
    closeSessions(row.id);
    db.prepare('DELETE FROM user_locations WHERE user_id = ?').run(row.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
  });
}

// ---------- Sesiones ----------
// En la base de datos va solo un resumen del identificador, firmado con APP_PASSWORD: si se cambia esa
// contraseña, se cierran todas las sesiones.
const sessionKey = (token) => crypto.createHmac('sha256', APP_PASSWORD).update(token).digest('hex');

async function checkPassword(name, given) {
  const row = db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(name);
  // Si no existe se comprueba igualmente contra un hash cualquiera: tarda lo mismo y no lo delata.
  const ok = await matches(given.trim().toLowerCase(), row?.password_hash ?? NOBODY);
  if (!row || !ok) return null;
  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  return row.id;
}

// Para programas, que mandan usuario y contraseña en cada petición a la API. Solo vale para encargados
// y usuarios de solo lectura: los tipos con más permisos entran siempre por la pantalla.
export async function userFromPassword(username, password) {
  const id = await checkPassword(String(username).trim().toLowerCase(), String(password).slice(0, 200));
  const user = id && toUser(findUser.get(id));
  return user && !user.admin && !user.canManage ? user : null;
}

// Devuelve el identificador de la sesión, o null si el usuario o la contraseña no son correctos.
export async function login(username, password) {
  const name = String(username ?? '').trim().toLowerCase();
  const given = String(password ?? '').slice(0, 200);
  let userId = null;
  if (name === '' || name === 'admin') {
    if (!crypto.timingSafeEqual(sha(given), sha(APP_PASSWORD))) return null;
  } else {
    userId = await checkPassword(name, given);
    if (!userId) return null;
  }
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (key, user_id, expires_at) VALUES (?, ?, ?)').run(sessionKey(token), userId, now + SESSION_MS);
  return { token, maxAge: SESSION_MS };
}

const findSession = db.prepare('SELECT user_id FROM sessions WHERE key = ? AND expires_at > ?');
const findUser = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`);

// Se consulta en cada petición: quitar un local o borrar un usuario tiene efecto al momento.
export function userFromSession(token) {
  if (!token) return null;
  const session = findSession.get(sessionKey(token), Date.now());
  if (!session) return null;
  if (session.user_id === null) return ADMIN;
  const row = findUser.get(session.user_id);
  return row ? toUser(row) : null;
}

export const logout = (token) => token && db.prepare('DELETE FROM sessions WHERE key = ?').run(sessionKey(token));
