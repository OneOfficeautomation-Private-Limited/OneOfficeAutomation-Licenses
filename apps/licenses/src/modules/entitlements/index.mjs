// What a person's licences entitle them to (licence-based downloads, step L1). One read-only API for downloads.: given
// a signed-in person's e-mail address, their customers and, for each, the licences that are in force today (active,
// expiring soon or in grace), with edition, features and the last day they may be used. The rules for who reaches
// which customer are the customers module's (contacts by e-mail, partner people by partner code); staff come from the
// person's roles here. Downloads decides per file from this answer (contract.md has the rule words).
import { str } from '@ooa-portals/portal-core/app.mjs';
import { loadAccess } from '@ooa-portals/portal-core/rbac.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { iface } from '../../lib/iface.mjs';
import { normEmail } from '../../lib/bits.mjs';
import { stateOf, today, addDays, FEATURES } from '../../lib/licence.mjs';

/** The licence states that count: in force today. */
export const IN_FORCE = ['active', 'expiring', 'grace'];

/** The features a licence turns on, as the product reads them (Licensing.feature): none listed = every feature;
 *  `none` = no feature; otherwise the listed ones the product knows. */
export const featuresIn = (list) => (!list?.length ? [...FEATURES] : FEATURES.filter((f) => list.includes(f)));

/** Staff: an active person here whose roles read every licence (licence manager, support, finance, administrator). */
async function isStaffEmail(db, email) {
  const u = await db.get("SELECT * FROM users WHERE email = ? AND status = 'active'", [email]);
  if (!u) return false;
  const access = await loadAccess(db, u);
  return Boolean(access.grants.get('licences.view')?.has('all'));
}

/**
 * The answer for one e-mail address:
 * { email, staff, partner, complete, customers: [{ id, name, own, licences: [{ id, edition, features, expires,
 *   usable_until, state }] }], editions, features, any_licence }.
 * complete is false when the partners portal could not be asked: a partner person's customers may be missing, so a
 * refusal should say "try again" rather than "not in your licence".
 */
export async function entitlementsFor(S, email, day = today()) {
  const staff = await isStaffEmail(S.db, email);
  const cs = iface(S, 'customers');
  const reg = iface(S, 'register');
  const reach = cs ? await cs.reach({ email }) : { customerIds: [], ownCustomerIds: [], partner: null, partnerConnected: false };
  const accounts = cs && reach.customerIds.length ? await cs.list(reach.customerIds) : [];
  const licences = reg && reach.customerIds.length ? await reg.list(reach.customerIds) : [];
  const customers = accounts.map((a) => ({
    id: Number(a.id),
    name: a.name,
    own: reach.ownCustomerIds.includes(Number(a.id)),
    licences: licences
      .filter((l) => l.customer_id === Number(a.id))
      .map((l) => ({ l, state: stateOf(l, day) }))
      .filter((x) => IN_FORCE.includes(x.state))
      .map(({ l, state }) => ({ id: l.licence_id, edition: l.edition, features: featuresIn(l.features), expires: l.expires, usable_until: addDays(l.expires, Math.max(0, l.grace_days)), state })),
  }));
  const all = customers.flatMap((c) => c.licences);
  return {
    email,
    staff,
    partner: reach.partner ? { code: reach.partner.code, name: reach.partner.name } : null,
    complete: !reach.partnerError,
    customers,
    editions: [...new Set(all.map((l) => l.edition))].sort(),
    features: [...new Set(all.flatMap((l) => l.features))].sort(),
    any_licence: all.length > 0,
  };
}

export const entitlementsModule = {
  id: 'entitlements',
  name: 'Download entitlements',
  depends: ['customers', 'register'],

  routes(r, S) {
    // API (key: downloads): GET /api/service/entitlements?email=<address>
    r.get('/api/service/entitlements', needService(S.config.serviceKeys, 'downloads'), async (req, res) => {
      const email = normEmail(str(req.query.email, 254));
      res.set('cache-control', 'no-store');
      if (!email || !validEmail(email)) return res.status(400).json({ error: 'bad_request', detail: 'email=<address> is needed' });
      res.json(await entitlementsFor(S, email));
    });
  },
};
