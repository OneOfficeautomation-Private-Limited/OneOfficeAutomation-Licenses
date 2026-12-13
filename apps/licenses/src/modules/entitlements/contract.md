# entitlements

What a person's licences entitle them to download (licence-based downloads, step L1). downloads. asks before it hands
out an installation file. Read-only: no tables, no pages, no events.

- Switch: `ENTITLEMENTS=off` (the API then answers 404). Needs `customers` and `register`.
- Key: `SERVICE_KEY_DOWNLOADS` here and the same value in downloads.' settings (`Authorization: Bearer <key>`).
- Uses: customers `reach` (contacts by e-mail, partner people by partner code), `list`; register `list`; the person's
  roles here for staff.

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
