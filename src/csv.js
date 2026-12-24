// CSV para Excel en español: separador ';', coma decimal y BOM.
// Las reseñas las escribe cualquiera: un texto que empiece por = + - @ se marca con ' para que Excel
// no lo ejecute como fórmula.
function cell(value) {
  if (typeof value === 'number') return String(Math.round(value * 100) / 100).replace('.', ',');
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function sendCsv(res, name, header, rows) {
  res
    .set('Content-Type', 'text/csv; charset=utf-8')
    .attachment(`${name}-${new Date().toISOString().slice(0, 10)}.csv`)
    .send('\uFEFF' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n'));
}
