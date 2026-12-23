// Vista "Códigos QR": zonas de cada local, escaneos y descarga del QR para imprimir.
import { mountDateRange } from './daterange.js';

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => Number(n).toLocaleString('es-ES');
const when = (iso) =>
  iso ? new Date(iso).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${isError ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 7000 : 3500);
}

let locations = [];
const dates = mountDateRange($('#q-dates'), { preset: '30', onChange: () => load() });

function pointRow(p) {
  return `<tr class="${p.active ? '' : 'is-off'}">
    <th scope="row">${esc(p.label)}${p.active ? '' : ' (retirado)'}</th>
    <td class="n big">${num(p.scans)}</td>
    <td class="n">${when(p.last_scan)}</td>
    <td><div class="qr-actions">
      ${p.active ? `<button class="link-btn" data-qr-show="${p.id}">Ver QR</button>` : ''}
      <button class="link-btn" data-qr-rename="${p.id}">Renombrar</button>
      <button class="link-btn" data-qr-toggle="${p.id}">${p.active ? 'Retirar' : 'Reactivar'}</button>
    </div></td>
  </tr>`;
}

function render() {
  $('#qr-list').innerHTML = locations
    .map(
      (l) => `<section class="qr-loc">
      <div class="qr-loc-head">
        <h2>${esc(l.short)}</h2>
        <span class="muted">${num(l.scans)} ${l.scans === 1 ? 'escaneo' : 'escaneos'} · ${num(l.reviews)} ${l.reviews === 1 ? 'reseña nueva' : 'reseñas nuevas'}</span>
        <button class="btn" data-qr-add="${l.id}">Añadir zona</button>
      </div>
      ${l.ready ? '' : '<p class="qr-alert">Falta el enlace de reseñas de este local. Pulsa «Actualizar desde Google» antes de usar sus QR.</p>'}
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th scope="col">Zona</th><th scope="col" class="n">Escaneos</th><th scope="col" class="n">Último escaneo</th><th scope="col" class="n">Acciones</th></tr></thead>
        <tbody>${l.points.map(pointRow).join('')}</tbody>
      </table></div>
    </section>`,
    )
    .join('');
}

async function load() {
  const { from, to } = dates.range();
  const q = new URLSearchParams();
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  try {
    const data = await api(`/api/qr?${q}`);
    locations = data.locations;
    $('#qr-local').hidden = !data.local;
    render();
  } catch (e) {
    toast(e.message, true);
  }
}

function findPoint(id) {
  for (const l of locations) {
    const point = l.points.find((p) => p.id === Number(id));
    if (point) return { point, loc: l };
  }
}

function showQr(id) {
  const { point, loc } = findPoint(id);
  $('#qr-title').textContent = `${loc.short} · ${point.label}`;
  $('#qr-img').src = `/api/qr/${point.id}/image.png`;
  $('#qr-url').textContent = point.url;
  $('#qr-url').href = point.url;
  $('#qr-download').href = `/api/qr/${point.id}/image.png?download=1`;
  $('#qr-poster').href = `cartel.html?id=${point.id}`;
  $('#dlg-qr').showModal();
}

function editPoint(title, value, save) {
  const dlg = $('#dlg-point');
  const input = $('#point-form').elements.label;
  $('#point-title').textContent = title;
  input.value = value;
  dlg.returnValue = '';
  dlg.showModal();
  input.focus();
  dlg.addEventListener(
    'close',
    () => {
      if (dlg.returnValue === 'ok') run(() => save(input.value));
    },
    { once: true },
  );
}

async function run(fn) {
  try {
    await fn();
    await load();
  } catch (e) {
    toast(e.message, true);
  }
}

$('#view-qr').addEventListener('click', (ev) => {
  const d = ev.target.closest('button')?.dataset;
  if (!d) return;
  if (d.qrShow) return showQr(d.qrShow);
  if (d.qrAdd) {
    const loc = locations.find((l) => l.id === d.qrAdd);
    return editPoint(`Nueva zona · ${loc.short}`, '', (label) =>
      api('/api/qr', { method: 'POST', body: { location_id: loc.id, label } }),
    );
  }
  if (d.qrRename) {
    const { point } = findPoint(d.qrRename);
    return editPoint('Renombrar zona', point.label, (label) => api(`/api/qr/${point.id}`, { method: 'PUT', body: { label } }));
  }
  if (d.qrToggle) {
    const { point } = findPoint(d.qrToggle);
    return run(() => api(`/api/qr/${point.id}`, { method: 'PUT', body: { active: !point.active } }));
  }
});

// Botón normal y no de envío: así Intro en el campo guarda en vez de cancelar.
$('#point-cancel').addEventListener('click', () => $('#dlg-point').close());

const loadIfVisible = () => {
  if (location.hash === '#qr') load();
};
window.addEventListener('hashchange', loadIfVisible);
document.addEventListener('resenas:synced', loadIfVisible);
loadIfVisible();
