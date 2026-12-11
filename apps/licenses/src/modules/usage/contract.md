# usage (off by default)

Seat usage (plan 6.2 module 8): customers upload the usage export (JSON) from Manage > Licenses; staff see the seats in
use next to the seats licensed, with over-use marked. The seats are read from the five seat types at the top or under
`in_use`, `seats_in_use`, `used` or `seats`; the licence from `licence`, `license`, `licence_id` or `license_id`.
The export's exact shape is not fixed in the product yet: adjust `readUsage` when it is.

- Switch: `USAGE=on` switches it on.
- Table: `usage_reports`. Permission: `usage.upload` (members for their own customers, staff).
- Page: `/usage` (list with CSV, upload). Uses: register `get`; customers `get`, `list`.
