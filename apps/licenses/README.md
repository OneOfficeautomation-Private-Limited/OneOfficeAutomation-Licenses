# licenses portal (`apps/licenses`)

Licences for every end customer: accounts, installations, requests, signing, delivery and reminders. Every feature is a module in `src/modules/<name>/`:

- `index.mjs`: the module (tables, permissions, roles, settings, routes, jobs, events), built on the portal core.
- `contract.md`: what it offers others (events it sends, events it listens to, its small interface), and its switch.
- tests in `test/<name>.test.mjs`.

Rules (plan section 4): a module never imports another module's files (`test/modules.test.mjs` fails if one does); it
talks through the core's events or the interface in the other module's `contract.md`. Each has a switch: `<NAME>=off`
in the settings file takes it out (menu, pages, jobs); its tables and data stay. Every change is audited; every list
exports to CSV (`src/lib/csv.mjs`).
