// Utilidades compartidas por las vistas del panel y datos de quien ha entrado.
export const $ = (s) => document.querySelector(s);
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 401) location.assign(`/login${location.hash}`); // sesión caducada o cerrada
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

let toastTimer;
export function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${isError ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 7000 : 3500);
}

// Las clases solo esconden botones: los permisos los comprueba siempre el servidor.
export const me = await api('/api/me');
document.body.classList.toggle('is-admin', me.admin);
document.body.classList.toggle('can-manage', me.canManage);
document.body.classList.toggle('can-publish', me.canPublish);
document.body.classList.toggle('has-login', me.login);
