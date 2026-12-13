# integrations (off by default)

Outgoing webhooks and a read API (plan 6.2 module 10); the named place for billing and SaaS subscription seats later.

- Switch: `INTEGRATIONS=on` switches it on.
- Tables: `integrations_hooks` (address, events, secret), `integrations_keys` (SHA-256 of the key and its first 12
  characters), `integrations_deliveries` (log, tries, next try).
- Webhooks: JSON POST `{ event, at, data }` for `request.approved`, `licence.delivered`, `licence.expiring`,
  `release.downloaded` (a product download, from the entitlements module), with the
  headers `X-OOA-Signature: sha256=<hex HMAC-SHA256 of the body with the hook's secret>`, `X-OOA-Event` and
  `X-OOA-Delivery`. Job every 30 seconds, up to 8 tries (1, 4, 9, ... minutes apart). https:// only, unless the
  setting `integrations.allow_http` is on.
- Read API (`Authorization: Bearer <key>`): `GET /api/v1/licences`, `GET /api/v1/customers`.
- Permission: `integrations.manage` (admin). Page: `/integrations` under Setup (CSV of hooks, keys, deliveries).
- Uses: register `list`; customers `list`. Offers nothing to other modules.
