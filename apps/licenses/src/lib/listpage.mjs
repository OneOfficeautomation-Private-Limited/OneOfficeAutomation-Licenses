// The page kit (look A, enterprise batch 12 Dec 2026) for lists that can be big: filtering, counting and paging are
// done in SQL, so a page reads only its own rows. A lib file, not a module: every list page uses it the same way.
import { listState, applyList, renderListPage, hrefWith } from '@ooa-portals/portal-frame/kit.mjs';
import { frameWords } from '@ooa-portals/portal-core/frame.mjs';
import { raw } from '@ooa-portals/portal-core/html.mjs';

export { listState, applyList, renderListPage, hrefWith };

/** SQL `?, ?, ?` for a list (or a condition that is never true for an empty one). */
export const inList = (col, values, { not = false } = {}) => (values.length
  ? { sql: `${col} ${not ? 'NOT IN' : 'IN'} (${values.map(() => '?').join(', ')})`, params: [...values] }
  : { sql: not ? '1 = 1' : '1 = 0', params: [] });

/**
 * One page of rows from SQL: count first, then LIMIT/OFFSET for the page the address asks for (the last page when it
 * asks for more). where: [sql, ...] joined with AND; order: a trusted ORDER BY. Returns what applyList returns.
 */
export async function sqlPage(db, { select = '*', from, where = ['1 = 1'], params = [], order, state }) {
  const w = where.join(' AND ');
  const total = Number((await db.get(`SELECT COUNT(*) AS n FROM ${from} WHERE ${w}`, params))?.n ?? 0);
  const per = Number(state.perPage);
  const pages = Math.max(1, Math.ceil(total / per));
  const page = Math.min(state.page, pages);
  const start = (page - 1) * per;
  const rows = total ? await db.all(`SELECT ${select} FROM ${from} WHERE ${w} ORDER BY ${order} LIMIT ${per} OFFSET ${start}`, params) : [];
  return { rows, total, pages, page, from: total ? start + 1 : 0, to: Math.min(start + per, total) };
}

/** Counts per value of one column: { value: n }. */
export async function sqlCounts(db, { from, where = ['1 = 1'], params = [], col }) {
  const out = {};
  for (const r of await db.all(`SELECT ${col} AS v, COUNT(*) AS n FROM ${from} WHERE ${where.join(' AND ')} GROUP BY ${col}`, params)) out[r.v ?? ''] = Number(r.n);
  return out;
}

/** The grouped list on the left: one group whose items set one filter (counts shown, the chosen one marked). */
export const filterGroup = (base, query, state, { label, name, options, counts }) => ({
  label, open: true,
  items: options.map((o) => ({ label: o.label, count: counts[o.value] ?? 0, href: hrefWith(base, query, { [name]: o.value }), current: state.filters[name] === String(o.value) })),
});

/** renderListPage with the words for this request, as trusted HTML for render(). */
export const listPage = (ctx, p) => raw(renderListPage({ t: frameWords(ctx), query: new URLSearchParams(ctx.req?.query ?? ctx.query ?? {}), ...p }));
