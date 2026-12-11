// The licence file of the product (platform/control-room License.java), read and checked here: the seat types,
// editions and features, the terms in the product's own order, the file check (format, Ed25519 signature over the
// payload bytes, then the terms) and the comparison with the approved terms. Shared by register, signing, delivery,
// requests and reports (a lib file, not a module).
import { createHash, createPublicKey, createPrivateKey, verify as edVerify, sign as edSign } from 'node:crypto';

/** Seat types: three per person, two per runner (License.TYPES). */
export const SEAT_TYPES = ['developer', 'citizen_developer', 'attended_runner', 'unattended_runner', 'nonproduction_runner'];
export const SEAT_LABELS = {
  developer: 'Developer', citizen_developer: 'Citizen developer', attended_runner: 'Attended runner',
  unattended_runner: 'Unattended runner', nonproduction_runner: 'Non-production runner',
};
/** A seat type older files may carry; the product counts it as nonproduction_runner. */
const OLD_TESTING_RUNNER = 'testing_runner';
/** Features a licence may list (License.FEATURES); none listed = every feature. */
export const FEATURES = ['workflows', 'ai_agents', 'event_subscriptions', 'git_sync', 'insights_business', 'sso'];
export const EDITION_FEATURES = { Community: [], Standard: ['workflows', 'insights_business', 'sso'], Enterprise: FEATURES };
/** The editions the product knows; the list `editions` starts with these (admins may add more). */
export const EDITIONS = ['Community', 'Standard', 'Enterprise'];
export const editionsList = { name: 'editions', label: 'Editions', help: 'The editions a licence can name (the product knows Community, Standard and Enterprise).', items: EDITIONS.map((e) => ({ code: e, label: e })) };
export const FORMAT = 'ooa-license-1';
export const MAX_GRACE = 90;

export const sha256hex = (text) => createHash('sha256').update(Buffer.from(String(text), 'utf8')).digest('hex');
/** A device key's fingerprint: SHA-256 of the SPKI bytes, lower-case hex, first 16 characters. */
export const fingerprint = (spkiB64) => createHash('sha256').update(Buffer.from(String(spkiB64).trim(), 'base64')).digest('hex').slice(0, 16);
/** An Ed25519 public key from X.509 SPKI Base64, or null. */
export function publicKeyOf(spkiB64) {
  try {
    const k = createPublicKey({ key: Buffer.from(String(spkiB64).trim(), 'base64'), format: 'der', type: 'spki' });
    return k.asymmetricKeyType === 'ed25519' ? k : null;
  } catch { return null; }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const validDay = (d) => typeof d === 'string' && DAY_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
export const today = (d = new Date()) => d.toISOString().slice(0, 10);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
export const showDay = (d) => (validDay(d) ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : String(d ?? ''));

const clampSeat = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0; };
/** All five seat types as numbers (missing = 0). */
export function seatsOf(s) {
  const src = s && typeof s === 'object' ? s : {};
  return Object.fromEntries(SEAT_TYPES.map((t) => [t, clampSeat(src[t])]));
}
export const seatTotal = (s) => SEAT_TYPES.reduce((n, t) => n + clampSeat(s?.[t]), 0);
export const featuresOf = (f) => (Array.isArray(f) ? f.map(String).filter((x) => FEATURES.includes(x) || x === 'none') : []);
/** A JSON column back to a value (MySQL and SQLite both give text). */
export const fromJson = (v, dflt) => { if (v == null || v === '') return dflt; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return dflt; } };

/**
 * Terms as the signing queue sends them (API 3.2): every key present, all five seat types, empty optional fields.
 * Input: { id, customer, edition, issued, expires, grace_days, seats, install_id, notes, features }.
 */
export function queueTerms(t) {
  return {
    id: String(t.id), customer: String(t.customer), edition: String(t.edition || 'Enterprise'), issued: String(t.issued), expires: String(t.expires),
    grace_days: Math.max(0, Math.min(MAX_GRACE, Number.isFinite(Number(t.grace_days)) && t.grace_days !== '' && t.grace_days != null ? Math.trunc(Number(t.grace_days)) : 14)),
    seats: seatsOf(t.seats), install_id: String(t.install_id ?? '').trim(), notes: String(t.notes ?? ''), features: featuresOf(t.features),
  };
}

/** The terms exactly as License.terms() writes them: notes, install_id and features only when not empty. */
export function payloadTerms(t) {
  const q = queueTerms(t);
  const out = { id: q.id, customer: q.customer, edition: q.edition, issued: q.issued, expires: q.expires, grace_days: q.grace_days, seats: q.seats };
  if (q.notes) out.notes = q.notes;
  if (q.install_id) out.install_id = q.install_id;
  if (q.features.length) out.features = q.features;
  return out;
}

/** Signs terms like License.sign() (tests and the sample data only: real licences are signed on the owner's PC). */
export function signTerms(t, privateKey) {
  const key = typeof privateKey === 'string' ? createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' }) : privateKey;
  const payload = Buffer.from(JSON.stringify(payloadTerms(t)), 'utf8');
  return JSON.stringify({ format: FORMAT, payload: payload.toString('base64'), signature: edSign(null, payload, key).toString('base64') });
}

/**
 * Checks a licence file: the format, then the signature over the Base64-decoded payload bytes with the public key,
 * then that the payload is JSON terms. Returns { ok: true, terms, raw } or { ok: false, error: 'format'|'signature', detail }.
 */
export function verifyFile(text, publicKeyB64) {
  let f;
  try { f = JSON.parse(String(text ?? '').trim()); } catch { return { ok: false, error: 'format', detail: 'The file is not a licence file (not JSON).' }; }
  if (!f || typeof f !== 'object' || f.format !== FORMAT || typeof f.payload !== 'string' || typeof f.signature !== 'string') {
    return { ok: false, error: 'format', detail: `The file is not a licence file (format ${FORMAT} with payload and signature).` };
  }
  const key = publicKeyOf(publicKeyB64);
  if (!key) return { ok: false, error: 'signature', detail: 'The portal has no valid public key to check licences with.' };
  const payload = Buffer.from(f.payload, 'base64');
  let good = false;
  try { good = edVerify(null, payload, key, Buffer.from(f.signature, 'base64')); } catch { good = false; }
  if (!good) return { ok: false, error: 'signature', detail: 'The signature is not valid: the file was changed or not signed with the product key.' };
  let raw;
  try { raw = JSON.parse(payload.toString('utf8')); } catch { return { ok: false, error: 'format', detail: 'The signed terms are not JSON.' }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'format', detail: 'The signed terms are not an object.' };
  for (const k of ['id', 'customer', 'issued', 'expires']) if (raw[k] == null || raw[k] === '') return { ok: false, error: 'format', detail: `The terms have no ${k}.` };
  if (!validDay(String(raw.issued)) || !validDay(String(raw.expires))) return { ok: false, error: 'format', detail: 'The dates in the terms are not YYYY-MM-DD.' };
  return { ok: true, raw, terms: readTerms(raw) };
}

/** Terms read the way the product's License.fromTerms() reads them (old testing_runner seats count as non-production). */
export function readTerms(raw) {
  const s = raw.seats && typeof raw.seats === 'object' ? raw.seats : {};
  const seats = seatsOf(s);
  if (clampSeat(s[OLD_TESTING_RUNNER]) > 0) seats.nonproduction_runner += clampSeat(s[OLD_TESTING_RUNNER]);
  return {
    id: String(raw.id), customer: String(raw.customer), edition: String(raw.edition ?? 'Enterprise'), issued: String(raw.issued), expires: String(raw.expires),
    grace_days: typeof raw.grace_days === 'number' ? Math.max(0, Math.min(MAX_GRACE, Math.trunc(raw.grace_days))) : 14,
    seats, notes: raw.notes == null ? '' : String(raw.notes), install_id: raw.install_id == null ? '' : String(raw.install_id), features: featuresOf(raw.features),
  };
}

const TERM_KEYS = ['id', 'customer', 'edition', 'issued', 'expires', 'grace_days', 'seats', 'notes', 'install_id', 'features'];
/**
 * The terms that differ between a signed payload (raw, as in the file) and the approved terms: strict, field by field
 * (all five seat types; missing notes, install_id and features count as empty). Returns the names that differ.
 */
export function compareTerms(raw, expected) {
  const e = queueTerms(expected);
  const diff = [];
  for (const k of ['id', 'customer', 'edition', 'issued', 'expires']) if (String(raw[k] ?? '') !== e[k]) diff.push(k);
  if (typeof raw.grace_days !== 'number' || raw.grace_days !== e.grace_days) diff.push('grace_days');
  const s = raw.seats && typeof raw.seats === 'object' && !Array.isArray(raw.seats) ? raw.seats : null;
  if (!s) diff.push('seats');
  else {
    for (const t of SEAT_TYPES) if (Number(s[t] ?? 0) !== e.seats[t]) diff.push(`seats.${t}`);
    for (const k of Object.keys(s)) if (!SEAT_TYPES.includes(k) && Number(s[k]) !== 0) diff.push(`seats.${k}`);
  }
  if (String(raw.notes ?? '') !== e.notes) diff.push('notes');
  if (String(raw.install_id ?? '') !== e.install_id) diff.push('install_id');
  const f = raw.features == null ? [] : raw.features;
  if (!Array.isArray(f) || JSON.stringify(f.map(String)) !== JSON.stringify(e.features)) diff.push('features');
  for (const k of Object.keys(raw)) if (!TERM_KEYS.includes(k)) diff.push(k);
  return diff;
}

/** "Globex GmbH, Enterprise, 11 Dec 2026 to 10 Dec 2027, 11 seats" */
export function summaryOf(t) {
  const n = seatTotal(t.seats);
  return `${t.customer}, ${t.edition}, ${showDay(t.issued)} to ${showDay(t.expires)}, ${n} seat${n === 1 ? '' : 's'}`;
}

/** Where a licence stands on a day: active, expiring (within `soon` days), grace, expired, or its own mark (replaced, withdrawn). */
export function stateOf(l, day = today(), soon = 30) {
  if (l.status && l.status !== 'active') return l.status;
  const left = daysBetween(day, l.expires);
  if (left >= 0) return left <= soon ? 'expiring' : 'active';
  return -left <= Number(l.grace_days ?? 0) ? 'grace' : 'expired';
}
export const STATE_LABELS = { active: 'Active', expiring: 'Expiring soon', grace: 'In grace', expired: 'Expired', replaced: 'Replaced', withdrawn: 'Withdrawn' };
export const STATE_KIND = { active: 'ok', expiring: 'warn', grace: 'warn', expired: 'bad', replaced: '', withdrawn: 'bad' };
