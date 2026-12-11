// What changed, for the audit log (plan section 4: who, what, before, after): only the fields that differ.
export function changes(before = {}, after = {}) {
  const out = {};
  for (const k of Object.keys(after)) {
    const a = before?.[k] ?? null; const b = after[k] ?? null;
    if (String(a) !== String(b)) out[k] = { before: a, after: b };
  }
  return out;
}
