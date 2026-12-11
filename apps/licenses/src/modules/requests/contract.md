# requests

Licence requests (plan 6.2 module 3): new, renewal, more seats, trial extension, edition change, other (list
`request_types`). Raised by a customer contact, a partner for their customers (DP3) or staff. States: requested,
approved, signed, delivered, or declined.

- Switch: `REQUESTS=off`.
- Tables: `requests_requests` (ref REQ-YYYY-NNNN, the terms asked for, approvals, the licence id), `requests_comments`
  (staff may keep a comment team-only).
- Settings: `requests.two_person_types` (type codes that need two different approvers), `requests.default_months`,
  `requests.default_grace`.
- Permissions: `requests.view` (staff), `requests.raise`, `requests.approve`.
- Pages: `/requests` (CSV), `/requests/new`, `/requests/:ref` (comments, approve, decline, change the terms).
- Approval gives the licence id LIC-YYYY-NNNN (core counter `licence-YYYY`) and sends `request.approved`
  `{ request_id, ref, type, customer_id, terms, summary, replaces, requested_by, approved_by }`; `terms` as API 3.2
  (every key, all five seat types).
- Also sends `request.created`, `request.declined`. Listens: `licence.registered` (to signed), `licence.delivered`
  (to delivered).

Interface `api(S)`: `get(ref)`, `list(customerIds | null)`, `types()`.
