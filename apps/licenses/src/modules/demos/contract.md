# demos

Demo (not-for-resale) licences for partners. The partners portal's staff approve a partner's request there; the
partners portal then asks here. This module gives the licence its id (`LIC-YYYY-NNNN`) and sends the terms to the
signing queue as an approved request (event `request.approved`), so the owner's PC signs it like any other licence.
The vendor key never comes here.

- Switch: `DEMOS=off`.
- Table: `demos_licences` (unique partner code and partner request; unique licence id).
- Permission: `demos.view`. Page: `/demos` (CSV).
- Settings: `demos.edition` (Enterprise), `demos.seats` (JSON, seat type -> number), `demos.max_days` (180).
- API (key `SERVICE_KEY_PARTNERS`):
  - `POST /api/service/demo-licences` `{ partner, partner_name?, product, days, request }` -> 202
    `{ id, status: "waiting", starts_on, ends_on }`. The same partner and request again answers 200 with the same licence.
  - `GET /api/service/demo-licences/:id` -> `{ id, status: waiting | signed | cancelled, starts_on, ends_on, key? }`;
    `key` is the signed licence file, only once it is signed.
- Terms: customer "<partner name> (demo, not for resale)", grace days 0, the product and the partner request in the notes.
- Sends: `request.approved` (to signing). Listens: `licence.signed` (keeps the file for the partners portal).
