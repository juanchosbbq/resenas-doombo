// Google de mentira para las pruebas: ninguna petición sale a internet.
export const LOCS = ['1937894466674942835', '5006375506636261585', '3499382858896337193', '8173102675125879325', '101'];
const NAMES = ["Juancho's BBQ Las Tablas", "Juancho's BBQ Valladolid", "Juancho's BBQ San Leopoldo", "Juancho's BBQ Chamberí", "Juancho's BBQ Goya"];
const STARS = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'];

export const google = { reviews: new Map(), total: {}, revoked: false, brokenLoc: null, failAfterPages: Infinity, published: [], pages: 0 };

export function addReview(loc, id, { stars = 5, comment = `Texto de ${id}`, date = '2024-03-01T12:00:00.000Z', reply = null } = {}) {
  if (!google.reviews.has(loc)) google.reviews.set(loc, []);
  google.reviews.get(loc).push({
    reviewId: id, name: `accounts/1/locations/${loc}/reviews/${id}`, reviewer: { displayName: `Cliente ${id}` },
    starRating: STARS[stars], comment, createTime: date, updateTime: date,
    ...(reply ? { reviewReply: { comment: reply, updateTime: date } } : {}),
  });
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

export async function fakeFetch(url, options = {}) {
  const u = new URL(url);
  if (u.host === 'oauth2.googleapis.com') return google.revoked ? json({ error: 'invalid_grant' }, 400) : json({ access_token: 'x', expires_in: 1 });
  if (!u.host.endsWith('googleapis.com')) throw new Error(`Petición inesperada: ${url}`);
  if (options.method === 'PUT') {
    google.published.push(u.pathname);
    return json({ comment: JSON.parse(options.body).comment, updateTime: new Date().toISOString() });
  }
  if (u.pathname === '/v1/accounts') return json({ accounts: [{ name: 'accounts/1' }] });
  if (u.pathname === '/v1/accounts/1/locations') return json({ locations: LOCS.map((id, i) => ({ name: `locations/${id}`, title: NAMES[i] })) });
  const info = u.pathname.match(/^\/v1\/locations\/(\d+)$/);
  if (info) return json({ title: NAMES[LOCS.indexOf(info[1])], metadata: { newReviewUri: `https://g.page/${info[1]}` } });
  const one = u.pathname.match(/locations\/(\d+)\/reviews\/([^/]+)$/);
  if (one) return json(google.reviews.get(one[1]).find((r) => r.reviewId === one[2]));
  const loc = u.pathname.match(/locations\/(\d+)\/reviews$/)[1];
  if (google.brokenLoc === loc) return json({ error: 'permiso' }, 403);
  if (++google.pages > google.failAfterPages) return json({ error: 'caído' }, 503);
  const all = [...(google.reviews.get(loc) ?? [])].sort((a, b) => b.updateTime.localeCompare(a.updateTime));
  const start = Number(u.searchParams.get('pageToken') || 0);
  const size = Number(u.searchParams.get('pageSize'));
  return json({
    averageRating: 4.5, totalReviewCount: google.total[loc] ?? all.length, reviews: all.slice(start, start + size),
    ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}),
  });
}
