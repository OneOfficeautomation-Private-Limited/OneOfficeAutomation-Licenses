// How a module reaches another one without importing it (plan section 4): each module may offer a small interface as
// `api(S)` on its module object, listed in its contract.md. iface(S, id) gives that interface while the module is
// switched on, and null when it is off or not installed, so the caller can say "not available" instead of failing.
import { has } from '@ooa-portals/portal-core/rbac.mjs';

const cache = new WeakMap();
export function iface(S, id) {
  if (!S.enabled.has(id)) return null;
  const m = S.module(id);
  if (typeof m?.api !== 'function') return null;
  let per = cache.get(S);
  if (!per) cache.set(S, (per = new Map()));
  if (!per.has(id)) per.set(id, m.api(S));
  return per.get(id);
}

/** Staff: someone who reads every licence (licence manager, support, finance, administrator). */
export const isStaff = (ctx) => Boolean(ctx.user?.access?.grants.get('licences.view')?.has('all'));

/**
 * What a person may see: { staff, customerIds, partner, partnerConnected }. Staff see everything (customerIds null);
 * a customer contact sees the customer accounts their e-mail is listed on; a partner person the customers whose
 * partner code is their partner company (through the customers module's interface). Without the customers module a
 * person who is not staff sees nothing.
 */
export async function reachOf(S, ctx) {
  if (ctx._reach) return ctx._reach;
  const staff = isStaff(ctx);
  let r = { staff, customerIds: staff ? null : [], partner: null, partnerConnected: false };
  const c = iface(S, 'customers');
  if (!staff && c && ctx.user) r = { ...r, ...(await c.reach(ctx.user)) };
  ctx._reach = r;
  return r;
}
/** May this person see this customer's records? */
export const sees = (reach, customerId) => reach.staff || reach.customerIds.includes(Number(customerId));
/** May this person export lists to CSV? Staff need licences.export (finance, managers); customers and partners export their own. */
export const mayExport = (ctx, reach) => (reach.staff ? has(ctx.user, 'licences.export') : true);
/** SQL `col IN (...)` for the customers a person sees (1 = 1 for staff, 1 = 0 when none). */
export function customerWhere(reach, col) {
  if (reach.staff) return { sql: '1 = 1', params: [] };
  if (!reach.customerIds.length) return { sql: '1 = 0', params: [] };
  return { sql: `${col} IN (${reach.customerIds.map(() => '?').join(', ')})`, params: [...reach.customerIds] };
}
