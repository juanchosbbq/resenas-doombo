// Vista "Equipos": resumen de un mes completo por local, para comentarlo e imprimirlo.
// Cada local se compara solo con su mes anterior. No hay clasificación, objetivos de número de
// reseñas ni nombres de empleados: las normas de Google prohíben los cupos de reseñas al personal.
import { $, api, esc, toast } from './comun.js';

const MIN_REVIEWS = 10; // con menos, una sola reseña mueve demasiado la media
const num = (n, d = 0) => Number(n).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
const date = (d) => d.toISOString().slice(0, 10);
const monthName = (d) => d.toLocaleDateString('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

// Los 12 últimos meses terminados.
const now = new Date();
const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1 - i, 1)));
const shift = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const lastDay = (d) => new Date(shift(d, 1) - 864e5);

const select = $('#team-month');
select.innerHTML = months.map((d, i) => `<option value="${i}">${monthName(d)}</option>`).join('');

const posRate = (s) => (s.count ? s.pos / s.count : null);

function headline({ period: p, prev }) {
  if (!p.count) return 'Este mes no hubo reseñas nuevas';
  const comparable = p.count >= MIN_REVIEWS && prev.count >= MIN_REVIEWS;
  if (comparable && p.avg - prev.avg >= 0.05) return `La nota del mes sube de ${num(prev.avg, 2)} a ${num(p.avg, 2)}`;
  if (comparable && posRate(p) - posRate(prev) >= 0.01) return `Más clientes contentos: ${num(posRate(p) * 100)} % dieron 4 o 5 estrellas`;
  if (comparable && p.replyRate - prev.replyRate >= 0.05) return `Más reseñas respondidas: del ${num(prev.replyRate * 100)} % al ${num(p.replyRate * 100)} %`;
  if (p.count >= MIN_REVIEWS && p.avg >= 4.5 && !(comparable && prev.avg - p.avg >= 0.05)) return `Una nota alta: ${num(p.avg, 2)} de media en el mes`;
  if (p.pos) return `${plural(p.pos, 'cliente dio', 'clientes dieron')} 4 o 5 estrellas`;
  return 'Un mes para aprender';
}

function nextStep({ period: p, readOnly }) {
  const pending = p.count - p.replied;
  if (!p.count) return 'Colocar el QR a la vista e invitar a opinar a todos los clientes por igual.';
  if (p.replyRate < 0.9) {
    return `Responder ${pending === 1 ? 'la reseña' : `las ${num(pending)} reseñas`} del mes que ${pending === 1 ? 'sigue' : 'siguen'} sin respuesta${readOnly ? ', desde Joombo' : ''}.`;
  }
  if (p.neg) return `Leer en equipo ${p.neg === 1 ? 'la reseña' : `las ${num(p.neg)} reseñas`} de 1 a 3 estrellas y elegir una sola cosa que mejorar.`;
  return 'Seguir así: no hubo reseñas de 1 a 3 estrellas.';
}

// `decimals` marca también desde cuándo se considera que hay cambio: lo que no se ve, no cuenta.
function metric(label, value, before, { decimals = 0, unit = '', neutral = false } = {}) {
  let change = value == null ? 'sin reseñas este mes' : 'sin reseñas el mes anterior';
  let tone = '';
  if (value != null && before != null) {
    const d = Number((Number(value.toFixed(decimals)) - Number(before.toFixed(decimals))).toFixed(decimals));
    if (d === 0) change = 'igual que el mes anterior';
    else {
      change = `${d > 0 ? '▲ +' : '▼ −'}${num(Math.abs(d), decimals)}${unit === ' %' ? ' puntos' : ''} que el mes anterior`;
      if (!neutral) tone = d > 0 ? 'up' : 'down';
    }
  }
  return `<div class="team-metric"><dt>${label}</dt><dd>${value == null ? '—' : num(value, decimals) + unit}</dd>
    <p class="${tone}">${change}</p></div>`;
}
const times100 = (r) => (r == null ? null : r * 100);

function card(l, month) {
  const { period: p, prev } = l;
  return `<article class="team-card" data-team="${l.id}">
    <header><div><p class="kicker">${esc(monthName(month))}</p><h2>${esc(l.short)}</h2></div>
      <button class="btn btn-ghost no-print" data-team-print="${l.id}">Imprimir</button></header>
    <p class="team-headline">${headline(l)}</p>
    <dl class="team-metrics">
      ${metric('Nota media del mes', p.avg, prev.avg, { decimals: 2 })}
      ${metric('Clientes contentos (4-5★)', times100(posRate(p)), times100(posRate(prev)), { unit: ' %' })}
      ${metric('Reseñas respondidas', times100(p.replyRate), times100(prev.replyRate), { unit: ' %' })}
      ${metric('Reseñas nuevas', p.count, prev.count, { neutral: true })}
    </dl>
    <p class="team-next"><strong>Siguiente paso:</strong> ${nextStep(l)}</p>
    ${p.count && (p.count < MIN_REVIEWS || prev.count < MIN_REVIEWS) ? '<p class="muted">Hay pocas reseñas: tomad los cambios con cautela.</p>' : ''}
  </article>`;
}

let request = 0;
async function load() {
  const mine = ++request;
  const month = months[Number(select.value)];
  const before = shift(month, -1);
  const q = new URLSearchParams({
    from: date(month), to: date(lastDay(month)), prevFrom: date(before), prevTo: date(lastDay(before)),
  });
  try {
    const { locations } = await api(`/api/tracking/compare?${q}`);
    if (mine !== request) return; // ya se ha elegido otro mes
    $('#team-cards').innerHTML = locations.map((l) => card(l, month)).join('');
  } catch (e) {
    if (mine === request) toast(e.message, true);
  }
}
select.addEventListener('change', load);

// Imprime un local (una hoja) o todos (una hoja por local).
function print(id = null) {
  document.querySelectorAll('.team-card').forEach((c) => c.classList.toggle('no-print', id !== null && c.dataset.team !== id));
  window.print();
}
window.addEventListener('afterprint', () => document.querySelectorAll('.team-card').forEach((c) => c.classList.remove('no-print')));
$('#view-equipos').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button');
  if (btn?.id === 'btn-team-print') print();
  else if (btn?.dataset.teamPrint) print(btn.dataset.teamPrint);
});

const loadIfVisible = () => location.hash === '#equipos' && load();
window.addEventListener('hashchange', loadIfVisible);
loadIfVisible();
