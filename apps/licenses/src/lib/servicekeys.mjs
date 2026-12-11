// Keys between the services (plan section 7): each pair of services has its own random key, kept only in the two
// settings files (SERVICE_KEY_<NAME>), sent as `Authorization: Bearer <key>` and checked in constant time.
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s) => createHash('sha256').update(String(s)).digest();

/** The name of the service whose key the request carries, or null. */
export function serviceFrom(req, keys = {}) {
  const m = /^Bearer\s+(\S{32,})$/.exec(req.get?.('authorization') ?? req.headers?.authorization ?? '');
  if (!m) return null;
  const got = digest(m[1]);
  let who = null;
  for (const [name, key] of Object.entries(keys)) if (timingSafeEqual(got, digest(key))) who = name;
  return who;
}
/** Express middleware: only the named services (any known service when none are named). */
export const needService = (keys, ...names) => (req, res, next) => {
  const who = serviceFrom(req, keys);
  if (!who || (names.length && !names.includes(who))) return res.status(401).json({ error: 'unauthorized' });
  req.service = who;
  next();
};
