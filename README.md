# OneOfficeAutomation-Licenses

The licenses.oneofficeautomation.com portal: licences for every end customer: accounts, installations, requests, signing, delivery and reminders.

Built on the shared portal core (`packages/portal-core`, the same files as in the Store and Support repositories) and the
shared brand (`packages/brand`). Plan: `docs/integration/partners-and-licences-plan.md` in the Platform repository.

- `apps/licenses`: the portal. Every feature is a module under `apps/licenses/src/modules/<name>/` with its own switch
  (`<NAME>=off` in the settings file), its own tables (prefixed with the module name), its own tests and a `contract.md`.
  Modules never import each other (a test checks this); they talk through events or the interface in `contract.md`.
- `deploy/`: packing, the VPS scripts and the nginx site. Deployed by `.github/workflows/deploy-licenses.yml` on every push
  to `main` that changes the app or the core.
- `docs/SETUP.md`: setting the portal up on the server.

```
npm ci
npm test
npm start          # http://localhost:3104 with SQLite in apps/licenses/data
```

Private: the portal is for signed-in people with access only (`SSO=on`, `SSO_PRIVATE=on`, sign-in with a
oneofficeautomation.com account and a grant for the `licenses` portal).
