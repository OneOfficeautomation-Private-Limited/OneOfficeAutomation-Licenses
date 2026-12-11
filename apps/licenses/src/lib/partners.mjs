// Which partner company a person belongs to, asked of partners. (API 2.3: GET /api/service/people?email=, key
// SERVICE_KEY_PARTNERS). Answers are kept 10 minutes. Without the key the link is "not connected": nobody is a partner.
const TEN_MINUTES = 10 * 60000;
const cache = new Map();

/** { connected, partner: { code, name } | null, roles: [] }. Errors are not kept, and count as "no partner" for now. */
export async function partnerOf(S, email, { fetchImpl = globalThis.fetch } = {}) {
  const key = S.config.serviceKeys?.partners;
  const base = String(S.config.links?.partners ?? '').replace(/\/$/, '');
  if (!key || !base) return { connected: false, partner: null, roles: [] };
  const e = String(email ?? '').trim().toLowerCase();
  if (!e) return { connected: true, partner: null, roles: [] };
  const ck = `${base}|${e}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < TEN_MINUTES) return hit.value;
  try {
    const r = await fetchImpl(`${base}/api/service/people?email=${encodeURIComponent(e)}`, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) { S.log?.warn?.(`partners. people lookup answered ${r.status}`); return { connected: true, partner: null, roles: [], error: true }; }
    const body = await r.json();
    const p = body?.partner && typeof body.partner.code === 'string' && body.partner.code ? { code: body.partner.code, name: String(body.partner.name ?? body.partner.code) } : null;
    const value = { connected: true, partner: p, roles: Array.isArray(body?.roles) ? body.roles.map(String) : [] };
    if (cache.size > 5000) cache.clear();
    cache.set(ck, { at: Date.now(), value });
    return value;
  } catch (err) {
    S.log?.warn?.(`partners. people lookup failed: ${err.message}`);
    return { connected: true, partner: null, roles: [], error: true };
  }
}
/** Forgets the kept answers (tests, or after a partner change). */
export const forgetPartners = () => cache.clear();
