// Análisis de quejas guardados. De cada cita se guarda solo la clave de la reseña, nunca su texto:
// el texto se busca al abrir el análisis, así una cita no puede durar más que la copia de la reseña.
import { db, reviewKey } from './db.js';

const byKey = db.prepare('SELECT stars, create_time, comment FROM reviews WHERE own_key = ?');

const mapExamples = (report, fn) => ({
  ...report,
  temas: report.temas.map((t) => ({ ...t, ejemplos: t.ejemplos.map(fn).filter(Boolean) })),
});

export const withoutQuotes = (report) => mapExamples(report, (e) => ({ clave: e.clave ?? reviewKey(e.id) }));

export const withQuotes = (report) =>
  mapExamples(report, ({ clave }) => {
    const r = byKey.get(clave);
    return r?.comment ? { estrellas: r.stars, fecha: r.create_time.slice(0, 10), texto: r.comment } : null;
  });

// Análisis anteriores a este cambio, que llevaban el texto copiado.
for (const row of db.prepare(`SELECT id, report FROM topic_reports WHERE report LIKE '%"texto":%'`).all()) {
  db.prepare('UPDATE topic_reports SET report = ? WHERE id = ?').run(JSON.stringify(withoutQuotes(JSON.parse(row.report))), row.id);
}
