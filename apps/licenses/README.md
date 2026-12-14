# licenses portal (`apps/licenses`)

Licences for every end customer: accounts, installations, requests, signing, delivery and reminders. Every feature is a module in `src/modules/<name>/`:

- `index.mjs`: the module (tables, permissions, roles, settings, routes, jobs, events), built on the portal core.
- `contract.md`: what it offers others (events it sends, events it listens to, its small interface), and its switch.
- tests in `test/<name>.test.mjs`.

Rules (plan section 4): a module never imports another module's files (`test/modules.test.mjs` fails if one does); it
talks through the core's events or the interface in the other module's `contract.md`. Each has a switch: `<NAME>=off`
in the settings file takes it out (menu, pages, jobs); its tables and data stay. Every change is audited; every list
exports to CSV (`src/lib/csv.mjs`).

## Modules

| Module | What it does | Switch |
|---|---|---|
| `customers` | End-customer accounts, contacts (linked to people by e-mail), installations; API 3.1 `GET /api/service/partner-customers` for partners. (the plan's `accounts`, renamed: `accounts` is the core people module) | `CUSTOMERS=off` |
| `register` | Every licence with its terms, signed file, SHA-256, requester, approver, versions and "replaced by"; upload by hand; marks (withdrawn, replaced) for the record only | `REGISTER=off` |
| `requests` | New licence, renewal, more seats, trial extension, edition change; approval (two people per type if set), comments | `REQUESTS=off` |
| `creation` | Create a licence step by step (customer, what is needed, edition, seats, dates, review) for staff, partners and customer contacts, and follow it through approval, signing and download; uses the requests module's checks and approval | `CREATION=off` |
| `signing` | The signing bridge for `ooa license sync` (API 3.2): devices, challenge, token, queue, upload with the public-key and terms check | `SIGNING=off` |
| `delivery` | Signed-in download (logged), e-mail fallback, checksum, "how to install" per edition | `DELIVERY=off` |
| `reminders` | E-mails 30 and 7 days before expiry and in grace, to contacts and partner, each once | `REMINDERS=off` |
| `partnerview` | A partner's customers, licences and requests (partner company from partners. API 2.3) | `PARTNERVIEW=off` |
| `usage` | Usage export upload; seats in use against seats licensed | `USAGE=on` (off by default) |
| `reports` | Dashboards and CSV: by edition, seats by type, expiring, renewals, by partner and country | `REPORTS=off` |
| `integrations` | Webhooks (HMAC-SHA256 signed, retried) and a read API with hashed keys | `INTEGRATIONS=on` (off by default) |
| `entitlements` | What a person's licences let them download (`GET /api/service/entitlements?email=` for downloads.); the log of product downloads it reports (customer page, Licences > Product downloads, event `release.downloaded`); download keys for scripts (customer page) | `ENTITLEMENTS=off` |
| `demos` | Demo (not-for-resale) licences the partners portal asks for once its staff approve them: a licence id, the terms to the signing queue, the signed file back to the partners portal (`POST` and `GET /api/service/demo-licences`); Licences > Demo licences | `DEMOS=off` |
| `releasemail` | E-mails about new releases for people who sign up on the downloads site: confirmation e-mail, one e-mail per new release (read hourly from the downloads site's `latest.json`), unsubscribe link in each; Licences > Release e-mails | `RELEASEMAIL=off` |

Shared code (not modules) lives in `src/lib/`: `licence.mjs` (the product's `ooa-license-1` file: seat types, editions,
term order, signature and terms check), `iface.mjs` (another module's interface, and who sees which customer),
`partners.mjs` (the partners. people lookup, kept 10 minutes), `roles.mjs`, `bits.mjs`, `upload.mjs`, `api.mjs`.

Roles: the Admin grant on oneofficeautomation.com gives `admin` (everything); inside the portal staff get
`licence_manager` (approves, uploads, marks), `licence_support` (reads), `licence_finance` (reads, exports). Everyone
with a Member grant gets `member`: a customer contact sees the customers their e-mail is listed on, a partner person
the customers whose partner code is their partner company.

Settings for the links: `SERVICE_KEY_DOWNLOADS` (the same value in downloads.' settings; without it the entitlements API
answers 401 to everyone, so nobody gets a licence-only download), `SERVICE_KEY_PARTNERS` and `PARTNERS_URL` (without the key the partner view says it is not
connected, and the partners portal cannot ask for demo licences), `DOWNLOADS_URL` (where release e-mails read `latest.json`; default https://downloads.oneofficeautomation.com),
`VENDOR_PUBLIC_KEY` (defaults to the product's `License.VENDOR_PUBLIC_KEY`; tests pass a test key).

Sample data for a local try: `npm run seed:sample` (SQLite only; sign-ins in `data/sample-logins.txt`).
