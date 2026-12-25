// Panel de reseñas: interfaz en JavaScript sin framework.
import { $, api, esc, me, toast } from './comun.js';
import { mountDateRange } from './daterange.js';

const state = {
  locations: [],
  loc: new Set(),
  stars: new Set(),
  page: 1,
};

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const fmtNum = (n, d = 0) => (n == null ? '—' : Number(n).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }));
const starsHtml = (n) => `<span class="stars" aria-label="${n} de 5 estrellas">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`;

// ---------- Filtros ----------
const dates = mountDateRange($('#f-dates'), { preset: '30', onChange: () => refresh() });

function queryString(extra = {}) {
  const q = new URLSearchParams();
  if (state.loc.size) q.set('loc', [...state.loc].join(','));
  if (state.stars.size) q.set('stars', [...state.stars].join(','));
  const { from, to } = dates.range();
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  for (const id of ['kind', 'replied', 'text', 'q']) {
    const v = $(`#f-${id}`).value.trim();
    if (v) q.set(id, v);
  }
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}

function renderChips() {
  $('#f-loc').innerHTML =
    `<button class="chip" data-loc="" aria-pressed="${state.loc.size === 0}">Todos los locales</button>` +
    state.locations
      .map((l) => `<button class="chip" data-loc="${l.id}" aria-pressed="${state.loc.has(l.id)}">${esc(l.short)}</button>`)
      .join('');
  $('#f-stars').innerHTML = [5, 4, 3, 2, 1]
    .map((n) => `<button class="chip" data-star="${n}" aria-pressed="${state.stars.has(n)}">${n}★</button>`)
    .join('');
}

// ---------- Tarjetas por local ----------
function renderCards() {
  $('#loc-cards').innerHTML = state.locations
    .map((l) => {
      const pending = l.pending
        ? `<span class="pill ${l.pending_low ? 'pill-bad' : 'pill-warn'}">${fmtNum(l.pending)} sin responder${l.pending_low ? ` · ${l.pending_low} de ≤3★` : ''}</span>`
        : l.last_sync
          ? '<span class="pill pill-good">Todo respondido</span>'
          : '<span class="pill pill-warn">Pendiente de copiar</span>';
      return `<button class="card" data-card="${l.id}" aria-pressed="${state.loc.has(l.id)}">
        <div class="card-head"><span class="card-name">${esc(l.short)}</span>${l.read_only ? '<span class="pill pill-neutral">Joombo</span>' : settingsLink(l)}</div>
        <div class="card-rating">${fmtNum(l.average, 1)} <small>★ · ${fmtNum(l.total)} reseñas</small></div>
        <div class="card-stats"><span>Últimos 30 días: ${fmtNum(l.last30)} (media ${fmtNum(l.avg30, 1)})</span></div>
        <div class="card-stats"><span>Mes actual: ${fmtNum(l.month_count)} (media ${fmtNum(l.month_avg, 1)})</span></div>
        <div class="card-stats"><span>Actualizadas este mes: ${l.month_updated ? `<span class="link-btn" role="button" tabindex="0" data-updated="${l.id}" aria-label="Ver las ${l.month_updated} actualizadas de ${esc(l.short)}">${fmtNum(l.month_updated)} · Ver</span>` : '0'}</span></div>
        <div class="card-stats">${pending}</div>
      </button>`;
    })
    .join('');
  const last = state.locations.map((l) => l.last_sync).filter(Boolean).sort().at(0);
  $('#sync-info').textContent = last
    ? `Última actualización desde Google: ${new Date(last).toLocaleString('es-ES')}`
    : 'Aún no se ha actualizado desde Google';
}
const settingsLink = (l) => `<span class="link-btn manage-only" role="button" tabindex="0" data-settings="${l.id}">Ajustes</span>`;

async function loadLocations() {
  state.locations = await api('/api/locations');
  renderCards();
  renderChips();
}

// ---------- Lista de reseñas ----------
const wasUpdated = (r) => r.update_time.slice(0, 10) > r.create_time.slice(0, 10);
function reviewHtml(r) {
  const text = r.comment
    ? `<p class="review-text">${esc(r.comment)}</p>`
    : '<p class="review-text empty">Sin texto, solo estrellas</p>';
  const status = r.reply
    ? `<span class="pill pill-good">Respondida ${fmtDate(r.reply_time)}</span>`
    : r.draft
      ? `<span class="pill pill-neutral">Borrador${r.draft_source === 'ia' ? ' de la IA' : ''}</span>`
      : '<span class="pill pill-bad">Sin responder</span>';

  if (r.read_only) return reviewShell(r, text, status, r.reply ? replyHtml(r) : '', '<span class="muted">Se responde en Joombo (solo lectura)</span>');
  if (!me.canReply) return reviewShell(r, text, status, r.reply ? replyHtml(r) : '');

  const body = r.reply
    ? `${replyHtml(r)}
       <div class="editor-actions" style="margin-top:8px"><button class="link-btn" data-edit="${r.id}">Editar respuesta</button></div>
       <div class="editor" data-editor="${r.id}" hidden>${editorHtml(r, r.reply)}</div>`
    : `<div class="editor" data-editor="${r.id}">${editorHtml(r, r.draft || '')}</div>`;

  return reviewShell(r, text, status, body);
}

const replyHtml = (r) => `<div class="reply"><div class="reply-label">Respuesta publicada${r.published_by ? ` por ${esc(r.published_by)}` : ''}</div>${esc(r.reply)}</div>`;

function reviewShell(r, text, status, body, note = '') {
  return `<article class="review${r.stars <= 3 ? ' is-low' : ''}" data-review="${r.id}">
    <div class="review-head">
      ${starsHtml(r.stars)}
      <span class="author">${esc(r.reviewer)}</span>
      <span class="muted">· ${esc(r.location)} · ${wasUpdated(r) ? `Escrita el ${fmtDate(r.create_time)} · <strong>Actualizada el ${fmtDate(r.update_time)}</strong>` : fmtDate(r.create_time)}</span>
      <span class="right">${status}</span>
    </div>
    ${text}
    <div class="review-tools">
      <a class="link-btn" href="${REPORT_URL}" target="_blank" rel="noopener noreferrer"
         title="Abre la herramienta de Google para denunciar reseñas. Solo prospera si la reseña incumple sus políticas (spam, contenido ofensivo, conflicto de intereses, reseña falsa…).">Denunciar a Google ↗</a>
      ${note}
    </div>
    ${body}
  </article>`;
}

// Herramienta oficial de Google para denunciar reseñas de una ficha (la API no permite hacerlo).
const REPORT_URL = 'https://support.google.com/business/workflow/9945796';

function editorHtml(r, value) {
  return `<textarea rows="4" placeholder="Escribe la respuesta o pide una sugerencia" data-text="${r.id}">${esc(value)}</textarea>
    <div class="editor-actions">
      <button class="btn" data-suggest="${r.id}">☆ Sugerir respuesta</button>
      <button class="btn btn-ghost" data-save="${r.id}">Guardar borrador</button>
      <button class="btn btn-primary" data-publish="${r.id}">Publicar en Google…</button>
      <span class="note">La sugerencia es un borrador: revísala antes de publicar.</span>
    </div>`;
}

let currentReviews = [];
async function loadReviews() {
  const list = $('#review-list');
  list.setAttribute('aria-busy', 'true');
  try {
    const data = await api(`/api/reviews?${queryString({ page: state.page })}`);
    currentReviews = data.reviews;
    $('#result-count').textContent = `${fmtNum(data.total)} ${data.total === 1 ? 'reseña' : 'reseñas'}`;
    list.innerHTML = data.reviews.length
      ? data.reviews.map(reviewHtml).join('')
      : '<div class="empty-state">No hay reseñas con estos filtros.</div>';
    const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
    $('#pager').innerHTML =
      pages > 1
        ? `<button class="btn" data-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>← Anteriores</button>
           <span class="muted">Página ${state.page} de ${pages}</span>
           <button class="btn" data-page="${state.page + 1}" ${state.page >= pages ? 'disabled' : ''}>Siguientes →</button>`
        : '';
  } catch (e) {
    list.innerHTML = `<div class="empty-state">No se pudieron cargar las reseñas: ${esc(e.message)}</div>`;
  } finally {
    list.removeAttribute('aria-busy');
  }
}

const refresh = () => {
  state.page = 1;
  $('#kind-note').hidden = $('#f-kind').value !== 'updated';
  loadReviews();
};

// ---------- Acciones ----------
async function withBusy(btn, fn) {
  btn.disabled = true;
  const label = btn.textContent;
  try {
    await fn();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function publish(id, btn) {
  const text = document.querySelector(`[data-text="${id}"]`).value.trim();
  if (!text) return toast('Escribe la respuesta antes de publicar.', true);
  const r = currentReviews.find((x) => x.id === id);
  $('#publish-target').textContent = `${r.reviewer} · ${r.stars}★ · ${r.location}`;
  $('#publish-text').textContent = text;
  const dlg = $('#dlg-publish');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener(
    'close',
    () => {
      if (dlg.returnValue !== 'ok') return;
      withBusy(btn, async () => {
        btn.textContent = 'Publicando…';
        await api(`/api/reviews/${id}/publish`, { method: 'POST', body: { text } });
        toast('Respuesta publicada en Google.');
        await Promise.all([loadReviews(), loadLocations()]);
      });
    },
    { once: true },
  );
}

async function openSettings(locId) {
  const s = await api(`/api/settings/${locId}`);
  const form = $('#settings-form');
  for (const k of ['instructions', 'contact_email', 'keywords', 'signature']) form.elements[k].value = s[k] || '';
  $('#settings-loc').textContent = state.locations.find((l) => l.id === locId)?.short || '';
  const dlg = $('#dlg-settings');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener(
    'close',
    async () => {
      if (dlg.returnValue !== 'ok') return;
      const body = Object.fromEntries(['instructions', 'contact_email', 'keywords', 'signature'].map((k) => [k, form.elements[k].value]));
      try {
        await api(`/api/settings/${locId}`, { method: 'PUT', body });
        toast('Ajustes guardados.');
      } catch (e) {
        toast(e.message, true);
      }
    },
    { once: true },
  );
}

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('button, [data-settings], [data-updated]');
  if (!t) return;

  if (t.dataset.settings) {
    ev.stopPropagation();
    return openSettings(t.dataset.settings);
  }
  if (t.dataset.updated) {
    // Las actualizadas de este local este mes, sin otros filtros que puedan esconder alguna.
    state.loc = new Set([t.dataset.updated]);
    state.stars.clear();
    for (const id of ['replied', 'text', 'q']) $(`#f-${id}`).value = '';
    $('#f-kind').value = 'updated';
    dates.set('month');
    renderCards();
    renderChips();
    refresh();
    return $('.filters').scrollIntoView({ behavior: 'smooth' });
  }
  if (t.dataset.card || t.dataset.loc !== undefined) {
    const id = t.dataset.card ?? t.dataset.loc;
    if (!id) state.loc.clear();
    else if (state.loc.has(id)) state.loc.delete(id);
    else state.loc.add(id);
    renderCards();
    renderChips();
    return refresh();
  }
  if (t.dataset.star) {
    const n = Number(t.dataset.star);
    state.stars.has(n) ? state.stars.delete(n) : state.stars.add(n);
    renderChips();
    return refresh();
  }
  if (t.dataset.page) {
    state.page = Number(t.dataset.page);
    loadReviews();
    return window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (t.dataset.edit) {
    document.querySelector(`[data-editor="${t.dataset.edit}"]`).hidden = false;
    t.hidden = true;
    return;
  }
  if (t.dataset.suggest) {
    const id = t.dataset.suggest;
    return withBusy(t, async () => {
      t.textContent = 'Redactando…';
      const { draft, costUsd } = await api(`/api/reviews/${id}/suggest`, { method: 'POST' });
      document.querySelector(`[data-text="${id}"]`).value = draft;
      const cost = costUsd == null ? '' : ` · coste estimado ${(costUsd * 100).toLocaleString('es-ES', { maximumFractionDigits: 2 })} cént. $`;
      toast(`Sugerencia lista. Revísala antes de publicar${cost}.`);
      document.dispatchEvent(new Event('resenas:ai-used'));
    });
  }
  if (t.dataset.save) {
    const id = t.dataset.save;
    return withBusy(t, async () => {
      const draft = document.querySelector(`[data-text="${id}"]`).value;
      await api(`/api/reviews/${id}/draft`, { method: 'PUT', body: { draft } });
      toast('Borrador guardado.');
    });
  }
  if (t.dataset.publish) return publish(t.dataset.publish, t);
});

$('#btn-sync').addEventListener('click', (ev) =>
  withBusy(ev.currentTarget, async () => {
    ev.currentTarget.textContent = 'Actualizando…';
    const { results } = await api('/api/sync', { method: 'POST', body: {} });
    toast(`Actualizado: ${results.map((r) => `${r.location} ${r.read}`).join(' · ')} reseñas revisadas.`);
    document.dispatchEvent(new Event('resenas:synced'));
    await Promise.all([loadLocations(), loadReviews()]);
  }),
);

$('#btn-csv').addEventListener('click', (ev) => {
  ev.preventDefault();
  window.location.href = `/api/reviews.csv?${queryString()}`;
});

// Los enlaces de las tarjetas también funcionan con el teclado (van dentro de un botón).
document.addEventListener('keydown', (ev) => {
  if ((ev.key !== 'Enter' && ev.key !== ' ') || !ev.target.matches('[data-settings], [data-updated]')) return;
  ev.preventDefault();
  ev.target.click();
});

for (const id of ['#f-kind', '#f-replied', '#f-text']) $(id).addEventListener('change', refresh);
let searchTimer;
$('#f-q').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refresh, 300);
});

// ---------- Aviso: copias de Google sin renovar ----------
async function loadStorageAlert() {
  if (!me.canManage) return;
  const s = await api('/api/storage');
  const el = $('#storage-alert');
  el.hidden = s.level === 'ok';
  if (el.hidden) return;
  el.dataset.level = s.level;
  const title = {
    warning: 'No se están renovando las reseñas de Google',
    urgent: `Urgente: las reseñas guardadas se borrarán el ${fmtDate(s.deleteAt)}`,
    expired: 'Se han borrado reseñas guardadas porque no se han podido renovar',
  }[s.level];
  const deadline = s.level === 'warning' && s.deleteAt ? ` Si no se arregla antes del ${fmtDate(s.deleteAt)}, se borrarán del panel (en Google siguen).` : '';
  const what = s.reconnect
    ? 'Google ya no acepta nuestro acceso: hay que volver a conectar la cuenta (pasos en el README, «Si Google deja de responder»).'
    : 'El panel lo reintenta solo. Si el aviso sigue mañana, hay que revisarlo.';
  el.innerHTML = `<strong>${esc(title)}</strong>
    <p>Locales: ${esc(s.locations.join(', '))}. Última actualización: ${s.lastSync ? fmtDate(s.lastSync) : 'ninguna'}.${esc(deadline)} ${esc(what)}
    Los borradores y los ajustes no se borran.</p>
    ${s.error ? `<details><summary>Detalle técnico</summary><p>${esc(s.error)}</p></details>` : ''}`;
}
document.addEventListener('resenas:synced', () => loadStorageAlert().catch(() => {}));
loadStorageAlert().catch((e) => console.error(e));

await loadLocations();
await loadReviews();
