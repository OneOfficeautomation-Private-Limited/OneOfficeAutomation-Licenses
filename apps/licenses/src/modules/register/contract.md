# register

Every licence issued (plan 6.2 module 2). A delivered licence cannot be switched off (the product checks it offline,
plan 6.4): it can only be marked replaced or withdrawn, for the record.

- Switch: `REGISTER=off`.
- Tables: `register_licences` (all terms, SHA-256, request, requester, approver, family and version, replaces and
  replaced_by, the mark), `register_files` (the signed file text).
- List: `editions` (Community, Standard, Enterprise to start).
- Permissions: `licences.view` (staff, everything), `licences.mine` (members, their customers), `licences.manage`,
  `licences.export` (CSV of the staff-wide lists, for finance and licence managers).
- Pages: `/licences` (CSV), `/licences/upload` (a signed file by hand: the same checks as the bridge; with a queue item
  it goes through signing's `accept`), `/licences/:lid` (terms, seats, versions, mark).
- Listens: `licence.signed` `{ file, sha256, terms, customer_id, request_id, request_ref, replaces, requested_by,
  approved_by, source, by, ip }` → stores it and marks the licence it replaces.
- Sends: `licence.registered` `{ id, licence, customer_id, customer, edition, expires, request_id, request_ref, sha256,
  replaces }`, `licence.marked` `{ licence, status, customer_id }`.

Interface `api(S)`: `get(licenceId)`, `list(customerIds | null)`, `active()`, `file(licenceId)` → `{ text, sha256 }`,
`summaryFor(customerIds)` → `{ <id>: { active, expiring_30, expired, next_expiry } }`. Rows carry `seats` (object) and
`features` (array).
