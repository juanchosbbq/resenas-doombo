// Vista "Accesos" (solo administrador): usuarios, locales que ve cada uno y permiso para publicar.
import { $, api, esc, me, toast } from './comun.js';

$('#who').textContent = me.username;
$('#btn-logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.assign('/login');
});

// Los permisos de verdad están en src/users.js (ROLES); aquí solo se explican.
const ROLES = {
  reader: ['Solo lectura', 'Ve las reseñas, los datos, las descargas y los QR. No puede responder ni cambiar nada.'],
  local: ['Encargado de local', 'Ve sus locales y prepara respuestas a sus reseñas.'],
  manager: ['Controlador', 'Ve todos los locales, publica respuestas y maneja ajustes, QR, sincronización y análisis con IA. No gestiona usuarios.'],
  admin: ['Administrador', 'Puede hacerlo todo, también crear y eliminar usuarios y otros administradores.'],
};
$('#user-role').innerHTML = Object.entries(ROLES).map(([id, [name]]) => `<option value="${id}">${name}</option>`).join('');

let users = [];
let locations = [];
const when = (iso) => (iso ? new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : 'Nunca');
const nameOf = (id) => locations.find((l) => l.id === id)?.short ?? id;

async function load() {
  try {
    [users, locations] = await Promise.all([api('/api/users'), api('/api/locations')]);
    $('#users-table').innerHTML = `<thead><tr><th scope="col">Usuario</th><th scope="col">Locales</th>
        <th scope="col">Tipo</th><th scope="col">Última entrada</th><th scope="col" class="n">Acciones</th></tr></thead>
      <tbody>${
        users
          .map(
            (u) => `<tr><th scope="row" class="username">${esc(u.username)}</th>
          <td>${u.locations ? u.locations.map(nameOf).map(esc).join(', ') : 'Todos'}</td>
          <td>${ROLES[u.role][0]}${u.role === 'local' ? (u.canPublish ? ' · publica' : ' · solo borradores') : ''}</td>
          <td>${when(u.lastLogin)}</td>
          <td><div class="qr-actions">${u.username === me.username ? '<span class="muted">Eres tú</span>' : `
            <button class="link-btn" data-user-edit="${u.id}">Editar</button>
            <button class="link-btn" data-user-reset="${u.id}">Nueva contraseña</button>
            <button class="link-btn" data-user-delete="${u.id}">Eliminar</button>`}
          </div></td></tr>`,
          )
          .join('') || '<tr><td colspan="5">Aún no hay usuarios. Solo entra admin.</td></tr>'
      }</tbody>`;
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- Alta y edición ----------
const form = $('#user-form');
let editing = null;

function syncForm() {
  const role = form.elements.role.value;
  $('#user-role-help').textContent = ROLES[role][1];
  $('#user-where').hidden = role === 'admin' || role === 'manager';
  $('#user-locations').hidden = form.elements.allLocations.checked;
  $('#user-publish').hidden = role !== 'local';
}
form.addEventListener('change', syncForm);

function openForm(user = null) {
  editing = user;
  $('#user-title').textContent = user ? `Editar · ${user.username}` : 'Nuevo usuario';
  form.elements.username.value = user?.username ?? '';
  form.elements.username.disabled = Boolean(user);
  form.elements.canPublish.checked = user?.role === 'local' ? user.canPublish : false;
  form.elements.role.value = user?.role ?? 'reader';
  form.elements.allLocations.checked = user ? user.locations === null : false;
  $('#user-locations').innerHTML = locations
    .map(
      (l) => `<label class="check"><input type="checkbox" name="loc" value="${l.id}" ${user?.locations?.includes(l.id) ? 'checked' : ''}>
        ${esc(l.short)}${l.read_only ? ' (Joombo, solo lectura)' : ''}</label>`,
    )
    .join('');
  syncForm();
  $('#user-error').hidden = true;
  $('#dlg-user').showModal();
}

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const body = {
    username: form.elements.username.value,
    role: form.elements.role.value,
    allLocations: form.elements.allLocations.checked,
    canPublish: form.elements.canPublish.checked,
    locations: [...form.querySelectorAll('[name=loc]:checked')].map((c) => c.value),
  };
  if (body.role === 'admin' && editing?.role !== 'admin' && !confirm(`${body.username} podrá hacerlo todo, también crear y eliminar usuarios. ¿Continuar?`)) return;
  try {
    if (editing) {
      await api(`/api/users/${editing.id}`, { method: 'PUT', body });
      toast('Cambios guardados.');
    }
    const created = editing ? null : await api('/api/users', { method: 'POST', body });
    $('#dlg-user').close();
    if (created) showPassword(created);
    await load();
  } catch (e) {
    $('#user-error').textContent = e.message;
    $('#user-error').hidden = false;
  }
});

// ---------- Contraseña (se enseña una sola vez) ----------
let access = '';
function showPassword({ username, password }) {
  $('#pw-user').textContent = username;
  $('#pw-value').textContent = password;
  access = `Panel de reseñas: ${location.origin}\nUsuario: ${username}\nContraseña: ${password}`;
  $('#dlg-password').showModal();
}
$('#pw-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(access);
    toast('Copiado.');
  } catch {
    toast('No se pudo copiar: selecciónala a mano.', true);
  }
});
$('#dlg-password').addEventListener('close', () => {
  access = '';
  $('#pw-value').textContent = '';
});

for (const id of ['#user-cancel', '#pw-close']) $(id).addEventListener('click', (ev) => ev.target.closest('dialog').close());

$('#view-accesos').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('button');
  if (!btn) return;
  if (btn.id === 'btn-user-add') return openForm();
  const { userEdit, userReset, userDelete } = btn.dataset;
  const user = users.find((u) => u.id === Number(userEdit ?? userReset ?? userDelete));
  if (!user) return;
  if (userEdit) return openForm(user);
  try {
    if (userReset && confirm(`¿Crear una contraseña nueva para ${user.username}? La actual dejará de valer y se cerrará su sesión.`)) {
      showPassword(await api(`/api/users/${user.id}/password`, { method: 'POST' }));
    }
    if (userDelete && confirm(`¿Eliminar el acceso de ${user.username}? Dejará de poder entrar al momento.`)) {
      await api(`/api/users/${user.id}`, { method: 'DELETE' });
      toast('Usuario eliminado.');
      await load();
    }
  } catch (e) {
    toast(e.message, true);
  }
});

const loadIfVisible = () => {
  if (location.hash === '#accesos' && me.admin && me.login) load();
};
window.addEventListener('hashchange', loadIfVisible);
loadIfVisible();
