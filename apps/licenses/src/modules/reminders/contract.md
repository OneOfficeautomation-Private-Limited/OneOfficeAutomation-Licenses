# reminders

Expiry e-mails (plan 6.2 module 6): 30 days and 7 days before expiry, and once in the grace days, to the customer's
contacts, the partner contact e-mail of the customer account and any extra addresses. Each goes once per licence
(`reminders_sent`, unique licence and kind). Hourly job `send`; staff can send what is due now.

- Switch: `REMINDERS=off`.
- Tables: `reminders_sent`, `reminders_settings` (per customer: on or off, to the partner, extra addresses).
- Permission: `reminders.manage`. Pages: `/reminders` (CSV), `/reminders/customers/:id`.
- Sends: `licence.expiring` `{ licence, customer_id, kind: d30 | d7 | grace, expires, days_left }`.
- Uses: register `active`; customers `contacts`, `get`.
