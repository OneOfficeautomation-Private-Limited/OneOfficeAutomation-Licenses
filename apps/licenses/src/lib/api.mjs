// Small helpers for the /api/ routes (no session, no CSRF; each call carries its own key or token).
import { express } from '@ooa-portals/portal-core/app.mjs';

/** JSON bodies; a body that is not JSON answers 400 (not the core's 500). */
export function jsonBody(limit = '512kb') {
  const parse = express.json({ limit });
  return (req, res, next) => parse(req, res, (err) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', detail: 'The body is too large.' });
    return res.status(400).json({ error: 'bad_request', detail: 'The body is not JSON.' });
  });
}
/** The error shape of the APIs: { error, detail }. */
export const fail = (res, status, error, detail) => res.status(status).json(detail ? { error, detail } : { error });
/** The Bearer value of the Authorization header, or ''. */
export const bearer = (req) => /^Bearer\s+(\S+)$/.exec(req.get('authorization') ?? '')?.[1] ?? '';
