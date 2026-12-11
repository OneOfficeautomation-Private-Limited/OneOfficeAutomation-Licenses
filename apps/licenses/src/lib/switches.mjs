// Module switches (plan section 4): `<NAME>=off` in the settings file takes a module out; `<NAME>=on` puts in one
// that is off by default (offByDefault: true, such as integrations). Its tables and data stay.
export const switchName = (m) => m.id.toUpperCase().replace(/[^A-Z0-9]/g, '_');

/** Is this module switched on in this environment? Core parts (sso, accounts, admin) cannot be switched off. */
export function switchedOn(m, env = {}) {
  if (m.core) return true;
  const v = String(env[switchName(m)] ?? '').trim().toLowerCase();
  if (m.offByDefault) return v === 'on';
  return v !== 'off';
}

/** The modules switched on; a module whose `needs` are off is left out too (and said so in the log). */
export function applySwitches(list, env = {}, log = console) {
  let on = list.filter((m) => switchedOn(m, env));
  for (;;) {
    const ids = new Set(on.map((m) => m.id));
    const next = on.filter((m) => (m.depends ?? []).every((d) => ids.has(d)));
    if (next.length === on.length) return on;
    for (const m of on.filter((x) => !next.includes(x))) log.warn?.(`module ${m.id} left out: it needs ${(m.depends ?? []).filter((d) => !ids.has(d)).join(', ')}`);
    on = next;
  }
}
