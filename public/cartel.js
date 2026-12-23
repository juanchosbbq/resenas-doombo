// Cartel imprimible de un QR (/cartel.html?id=…), con el tamaño y el texto editables.
const $ = (s) => document.querySelector(s);
const form = $('#tools');
const sheet = $('#sheet');
const COPIES = { a6: 4, a5: 2, a4: 1 };
let point = null;

function el(tag, className, content) {
  const node = document.createElement(tag);
  node.className = className;
  if (tag === 'img') Object.assign(node, content);
  else node.append(content);
  return node;
}

function poster() {
  const node = el('section', 'poster', '');
  const { title, text } = form.elements;
  node.append(
    el('img', 'logo', { src: 'img/juanchos-logo-negro.png', alt: "Juancho's BBQ" }),
    el('h2', '', title.value),
    el('p', 'lead', text.value),
    el('div', 'frame', el('img', '', { src: `/api/qr/${point.id}/image.png`, alt: 'Código QR' })),
    el('p', 'how', 'Escanea con la cámara'),
    el('p', 'url', point.url.replace(/^https?:\/\//, '')),
  );
  return node;
}

function render() {
  if (!point) return;
  const size = form.elements.size.value;
  sheet.dataset.size = size;
  sheet.replaceChildren(...Array.from({ length: COPIES[size] }, poster));
  $('#page-size').textContent = `@page { size: A4 ${size === 'a5' ? 'landscape' : 'portrait'}; margin: 0; }`;
  const p = sheet.firstElementChild;
  $('#overflow').hidden = p.scrollHeight <= p.clientHeight + 1;
}

form.addEventListener('input', render);
form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!point) return;
  // Se imprime cuando ya están el logo, el QR y las fuentes, para que no salga un cartel a medias.
  try {
    await Promise.all([document.fonts.ready, ...[...sheet.querySelectorAll('img')].map((i) => i.decode())]);
    window.print();
  } catch {
    $('#status').textContent = 'No se pudo cargar el QR o el logo. Recarga la página.';
  }
});

try {
  const res = await fetch('/api/qr');
  if (!res.ok) throw new Error(`Error ${res.status}`);
  const { local, locations } = await res.json();
  const id = Number(new URLSearchParams(location.search).get('id'));
  const loc = locations.find((l) => l.points.some((p) => p.id === id));
  if (!loc) throw new Error('Ese QR no existe. Vuelve a la lista y ábrelo desde ahí.');
  point = loc.points.find((p) => p.id === id);
  $('#status').textContent = `${loc.short} · ${point.label}${point.active ? '' : ' (retirado: sus escaneos no cuentan)'}`;
  $('#local').hidden = !local;
  document.title = `Cartel QR ${loc.short} ${point.label}`;
  render();
} catch (e) {
  $('#status').textContent = e.message;
}
