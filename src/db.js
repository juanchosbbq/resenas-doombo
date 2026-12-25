// Base de datos local (SQLite integrado en Node, sin dependencias nativas).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, LOCATIONS } from './config.js';

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS locations (
    id            TEXT PRIMARY KEY,
    short         TEXT NOT NULL,
    title         TEXT,
    average       REAL,
    total         INTEGER,
    last_sync     TEXT
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id            TEXT PRIMARY KEY,          -- reviewId de Google
    name          TEXT NOT NULL,             -- accounts/../locations/../reviews/..
    location_id   TEXT NOT NULL REFERENCES locations(id),
    reviewer      TEXT,
    stars         INTEGER NOT NULL,
    comment       TEXT,                      -- texto original (sin la traducción de Google)
    create_time   TEXT NOT NULL,
    update_time   TEXT NOT NULL,
    reply         TEXT,
    reply_time    TEXT,
    draft         TEXT,                      -- borrador pendiente de revisar (nunca se publica solo)
    draft_source  TEXT,                      -- 'ia' o 'manual'
    published_by_panel INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS reviews_loc_time ON reviews(location_id, create_time DESC);

  CREATE TABLE IF NOT EXISTS reply_settings (
    location_id   TEXT PRIMARY KEY REFERENCES locations(id),
    instructions  TEXT DEFAULT '',
    signature     TEXT DEFAULT '',
    contact_email TEXT DEFAULT '',
    keywords      TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS qr_points (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    location_id   TEXT NOT NULL REFERENCES locations(id),
    label         TEXT NOT NULL,             -- zona: Mesas, Barra, Ticket…
    code          TEXT NOT NULL UNIQUE,      -- va impreso en el QR (/q/código): no se cambia nunca
    active        INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS qr_scans (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    point_id      INTEGER NOT NULL REFERENCES qr_points(id),
    scanned_at    TEXT NOT NULL              -- solo la hora: nada de quien escanea
  );
  CREATE INDEX IF NOT EXISTS qr_scans_point_time ON qr_scans(point_id, scanned_at);

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,      -- siempre en minúsculas
    password_hash TEXT NOT NULL,             -- sal:scrypt
    can_publish   INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    last_login    TEXT
  );
  CREATE TABLE IF NOT EXISTS user_locations (
    user_id       INTEGER NOT NULL REFERENCES users(id),
    location_id   TEXT NOT NULL REFERENCES locations(id),
    PRIMARY KEY (user_id, location_id)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    key           TEXT PRIMARY KEY,          -- resumen del identificador, nunca el identificador
    user_id       INTEGER REFERENCES users(id), -- NULL = administrador
    expires_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS topic_reports (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    location_id   TEXT NOT NULL REFERENCES locations(id),
    days          INTEGER NOT NULL,
    analyzed      INTEGER NOT NULL,          -- reseñas enviadas a la IA
    available     INTEGER NOT NULL,          -- reseñas negativas con texto en el periodo
    created_at    TEXT NOT NULL,
    report        TEXT NOT NULL              -- JSON con resumen y temas
  );
`);

// Columnas añadidas después de crear las primeras bases de datos:
// - review_url: enlace para dejar una reseña.
// - read_only: local que todavía se gestiona en Joombo. Se ve, pero desde aquí ni se responde ni tiene QR.
const locationColumns = db.prepare('PRAGMA table_info(locations)').all().map((c) => c.name);
if (!locationColumns.includes('review_url')) db.exec('ALTER TABLE locations ADD COLUMN review_url TEXT');
if (!locationColumns.includes('read_only')) db.exec('ALTER TABLE locations ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0');

// Se marca en la propia base de datos que ya se han buscado las demás fichas de la cuenta.
export const locationsDiscovered = () => db.prepare('PRAGMA user_version').get().user_version >= 1;
export const markLocationsDiscovered = () => db.exec('PRAGMA user_version = 1');

// Tipo de usuario (los permisos de cada uno están en users.js). Quien ya existía era encargado.
const userColumns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userColumns.includes('role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'local'");
if (!userColumns.includes('all_locations')) db.exec('ALTER TABLE users ADD COLUMN all_locations INTEGER NOT NULL DEFAULT 0');

// Quién publicó cada respuesta desde el panel.
if (!db.prepare('PRAGMA table_info(reviews)').all().some((c) => c.name === 'published_by')) {
  db.exec('ALTER TABLE reviews ADD COLUMN published_by TEXT');
}

const upsertLoc = db.prepare(
  `INSERT INTO locations (id, short) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET short = excluded.short`,
);
const ensureSettings = db.prepare(`INSERT OR IGNORE INTO reply_settings (location_id) VALUES (?)`);
for (const l of LOCATIONS) {
  upsertLoc.run(l.id, l.short);
  ensureSettings.run(l.id);
}
