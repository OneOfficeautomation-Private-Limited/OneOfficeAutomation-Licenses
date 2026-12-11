# reports

Dashboards and CSV for staff (plan 6.2 module 9): live licences by edition, seats by type, expiring in 60 days or in
grace, renewals, by partner, by country; counts at the top.

- Switch: `REPORTS=off`. No tables. Permission: `reports.view`; CSV needs `licences.export`.
- Pages: `/reports`, `/reports/<editions | seats | expiring | renewals | partners | countries>.csv`.
- Uses only interfaces: register `list`, customers `list`, requests `list` (a switched-off module counts as empty).
- Offers nothing to other modules.
