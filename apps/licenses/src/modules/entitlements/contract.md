# entitlements

What a person's licences entitle them to download (licence-based downloads, step L1). downloads. asks before it hands
out an installation file. Also the log of product downloads (L7) and download keys for scripts (L10).

- Switch: `ENTITLEMENTS=off` (the API then answers 404). Needs `customers` and `register`.
- Key: `SERVICE_KEY_DOWNLOADS` here and the same value in downloads.' settings (`Authorization: Bearer <key>`).
- Uses: customers `reach` (contacts by e-mail, partner people by partner code), `list`, `get`; register `list`; the
  person's roles here for staff.
- Tables: `entitlements_downloads` (each product download), `entitlements_keys` (download keys: SHA-256 and the
  first 14 characters only).
- Sends: `release.downloaded` `{ release, file, rule, why, customer_id, email, key_prefix, at }` (integrations can
  forward it as a webhook).
- Offers: `customerSection(ctx, account)`: the "Product downloads" and "Download keys" sections of a customer's
  page (the customers module shows them when this module is on).
- Permission: `entitlements.log` (administrator, licence manager, support, finance): page `/product-downloads`
  (counts by file, every download, CSV).
- Download keys are made and revoked on the customer's page by its own contacts and by staff with
  `customers.manage`. The key is shown once.

## API

`GET /api/service/entitlements?email=<address>` → 200, `Cache-Control: no-store`:

```json
{
  "email": "a@alpha.test",
  "staff": false,
  "partner": { "code": "acme", "name": "Acme Automation" },
  "complete": true,
  "customers": [
    { "id": 3, "name": "Alpha", "own": true,
      "licences": [{ "id": "LIC-A-1", "edition": "Enterprise", "features": ["workflows", "sso"], "expires": "2027-01-01",
                     "usable_until": "2027-01-15", "state": "active" }] }
  ],
  "editions": ["Enterprise"],
  "features": ["sso", "workflows"],
  "any_licence": true
}
```

- Only licences in force today count: `active`, `expiring` (30 days or less) and `grace` (expired, within its grace
  days). Replaced, withdrawn and expired licences are left out. `usable_until` is the expiry plus the grace days.
- `features`: what the licence turns on, as the product reads it: a licence that lists no features has every feature
  (`workflows`, `ai_agents`, `event_subscriptions`, `git_sync`, `insights_business`, `sso`); one that lists `none` has none.
- `own`: the person is a contact of that customer (otherwise they reach it as its partner).
- `staff`: an active person here with a role that reads every licence. Staff may download everything.
- `complete: false`: the partners portal did not answer, so a partner person's customers may be missing. Say "try
  again" instead of "not in your licence".
- An address nobody knows gets an empty answer (`customers: []`, `any_licence: false`), not 404.
- 400 without a valid `email`; 401 without the downloads key.

## Rule words (what downloads. checks per file)

The release manifest gives each file a `requires` (Platform `New-Release`): `public`, `any-licence` (the default),
`edition:<Edition>` or `feature:<code>`. Staff pass every rule; otherwise `any-licence` needs `any_licence`,
`edition:X` needs X in `editions`, `feature:Y` needs Y in `features`.

## API: product downloads (L7)

`POST /api/service/downloads` (key: downloads), JSON
`{ email | key_prefix, release, file, rule, why, at }` → 201 `{ id, customer_id }`.

- `why`: `public`, `staff`, `admin`, `licence` or `key`. `at`: ISO time of the download (now when missing).
- The customer: with `key_prefix`, the key's customer; for a person, an own customer whose licences meet the rule,
  else a partner customer whose licences do, else their own customer. Staff and admin downloads belong to none.
- 400 for a missing person, a bad name, rule or why, or an unknown key.

## API: download keys (L10)

`POST /api/service/download-keys/check` (key: downloads), JSON `{ key }` → 200, `Cache-Control: no-store`:
`{ customer: { id, name }, key: { prefix, name }, staff: false, complete: true, licences, editions, features,
any_licence }` (the customer's licences in force, in the same words as the person's answer). 404 `unknown_key` for
a key that is not known, is revoked, or whose customer is not active. The key goes in the body, never in an address.
Keys look like `ooa_dl_` and 43 characters; downloads. keeps an answer 10 minutes, so a revoked key stops within 10
minutes.
