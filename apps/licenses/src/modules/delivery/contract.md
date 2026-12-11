# delivery

The signed file for the customer's own contacts, their partner and staff (plan 6.2 module 5). Every download and
e-mail is logged with the person and the address; the SHA-256 is shown; "how to install" text per edition (settings
`delivery.howto.<Edition>` and `delivery.howto.Other`).

- Switch: `DELIVERY=off`.
- Table: `delivery_downloads` (licence, person, address, how: download, staff_download, email, by_hand).
- Permission: `delivery.log` (staff: the log at `/delivery`, CSV). Downloads use the register's permissions and the
  customer reach.
- Pages: `/delivery/:lid`; `POST /delivery/:lid/download`, `/email`, `/sent` (staff: handed over another way).
- Listens: `licence.registered` → e-mail "ready" to the customer's contacts (setting `delivery.notify_ready`).
- Sends: `licence.delivered` `{ licence, customer_id, how, by }` the first time a licence leaves (staff downloads do not
  count).
- Uses: register `get`, `file`; customers `contacts`.
