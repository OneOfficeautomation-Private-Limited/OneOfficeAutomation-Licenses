// Small pieces of screen and form handling that several modules use (lib file, not a module).
import { html } from '@ooa-portals/portal-core/html.mjs';
import { badge, form, button } from '@ooa-portals/portal-core/ui.mjs';
import { countries } from '@ooa-portals/portal-core/ui.mjs';
import { SEAT_TYPES, SEAT_LABELS, STATE_LABELS, STATE_KIND, stateOf, showDay } from './licence.mjs';

/** The list is wanted as CSV (?format=csv). */
export const wantsCsv = (req) => req.query.format === 'csv';
/** The address of this list as CSV, keeping the filters. */
export const csvHref = (ctx) => { const q = new URLSearchParams(ctx.query); q.set('format', 'csv'); q.delete('page'); return `${ctx.path}?${q}`; };
export const csvLink = (ctx) => html`<a class="btn secondary small" href="${csvHref(ctx)}">Export CSV</a>`;

export const stateBadge = (l) => { const s = stateOf(l); return badge(STATE_LABELS[s] ?? s, STATE_KIND[s] ?? ''); };
export const seatLine = (seats) => SEAT_TYPES.filter((t) => Number(seats?.[t] ?? 0) > 0).map((t) => `${seats[t]} ${SEAT_LABELS[t].toLowerCase()}`).join(', ') || 'no seats';
export const day = (d) => (d ? showDay(d) : '');
/** A small form with one button (and hidden values). */
export const actionButton = (ctx, action, label, { kind = 'secondary small', hidden = {} } = {}) =>
  form(ctx, action, html`${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}${button(label, { kind })}`, { cls: 'inline' });
/** A definition list from [[label, value], ...] (empty values left out). */
export const kv = (pairs) => html`<dl class="kv">${pairs.filter(([, v]) => v !== '' && v != null && v !== false).map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`;

/** Countries for a choice list, with "Other" (ZZ) at the end for a place the list does not have. */
export const countryOptions = () => [...countries(), { value: 'ZZ', label: 'Other' }];
export const countryLabel = (code) => (code === 'ZZ' ? 'Other' : countries().find((c) => c.value === code)?.label ?? code ?? '');
export const validCountry = (code) => code === '' || code === 'ZZ' || countries().some((c) => c.value === code);
export const normEmail = (e) => String(e ?? '').trim().toLowerCase().slice(0, 254);
