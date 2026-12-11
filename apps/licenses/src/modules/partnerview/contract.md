# partnerview

The partner's view (plan 6.2 module 7): `/partner` shows a partner person's customers (partner code equal to their
company's code, from partners. API 2.3), those customers' licences (CSV) and requests, and "ask for a licence" on their
behalf. Without `SERVICE_KEY_PARTNERS` the page says it is not connected.

- Switch: `PARTNERVIEW=off`. No tables. Permission: `partnerview.use` (members).
- Uses: customers `byPartner`; register `list`; requests `list`; `lib/partners.mjs`.
