# creation

Licence creation: one guided wizard for a new licence, a renewal, more seats, a trial extension or an edition change,
for staff, partners and customer contacts. Six steps, one question each: customer, what is needed (and which licence
it changes), edition (with its features), seats (with what each seat type is for), dates (start, a length or an end
date, grace days, optionally one installation), review (each step with a Change link). Then a progress page that
follows the licence: Sent, Approved, Signed, Downloaded.

- Switch: `CREATION=off` (the request form under Requests stays). Needs `customers` and `requests`.
- Table: `creation_drafts` (a wizard in progress: the person's answers; a draft is only ever its owner's; drafts
  untouched for 30 days are removed by the hourly job `tidy`).
- Permissions: none of its own. The wizard needs `requests.raise`; "Create and approve" and the approve button on the
  progress page need `requests.approve`, and are offered only for a request type that needs one approver.
- Pages: `/create` (start, unfinished drafts), `/create/<draft>/<step>`, `/create/track/<REQ-…>` (progress; it checks
  `/create/track/<REQ-…>/status` every 10 seconds while it waits, with `/static/creation.js`).
  `/create?customer=<id>&type=renewal&licence=<LIC-…>` starts with those answers (the licence page's "Renew or change").
- Signing stays on the owner's PC (`ooa license sync`): the progress page tells staff who see the signing queue what
  to run, and moves on by itself once the file is signed.
- Uses: requests `customersFor`, `types`, `twoPerson`, `raise`, `approve`, `get` (the same checks, mails, audit and
  events as the request form); register `list`, `get`. Sends and listens to no events of its own.
