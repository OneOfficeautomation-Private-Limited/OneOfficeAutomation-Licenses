# customers

End-customer accounts (plan 6.2 module 1). Called `customers`, not `accounts` as in the plan, because `accounts` is the
core people module of the portal. The plan's tables keep their meaning under this prefix: `accounts_customers` is
`customers_accounts`, `accounts_contacts` is `customers_contacts`, `accounts_installs` is `customers_installs`.

- Switch: `CUSTOMERS=off`.
- Tables: `customers_accounts` (name, legal name, country, partner code, partner contact e-mail, status, notes),
  `customers_contacts` (the e-mail address links a signed-in person to the customer), `customers_installs` (install id,
  environment).
- Lists: `contact_roles`, `environments` (each with Other). Countries: ISO list plus Other (`ZZ`).
- Permissions: `customers.view`, `customers.manage` (staff), `customers.mine` (members). Roles in `lib/roles.mjs`.
- Pages: `/customers`, `/customers/new`, `/customers/:id` (contacts, installations; CSV on each list).
- API 3.1: `GET /api/service/partner-customers?partner=<code>`, key `SERVICE_KEY_PARTNERS`.
- Sends: `customer.created` `{ id, name, partner_code }`.

Interface `api(S)` (reach it with `iface(S, 'customers')` from `lib/iface.mjs`):

- `reach(user)` → `{ customerIds, ownCustomerIds, partner, partnerConnected, partnerError }`: what a person who is not staff may see
  (contacts by e-mail; partner people by partner code, from partners. API 2.3, kept 10 minutes; `partnerError`: partners.
  did not answer, so the partner part may be missing).
- `get(id)`, `list(ids | null)`, `byPartner(code)`, `contacts(id)` → `[{ email, name, role }]`,
  `licenceName(id)` (legal name, else name).
- Shows on a customer's page the entitlements module's `customerSection` (product downloads, download keys) when that
  module is on.
