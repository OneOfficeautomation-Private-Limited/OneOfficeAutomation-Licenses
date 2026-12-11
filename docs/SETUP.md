# Setting up licenses.oneofficeautomation.com

The same steps as the Store portal (its docs/SETUP.md), with these values:

| | |
|---|---|
| Node app | `apps/licenses`, PM2 `ooa-portal-licenses` on 127.0.0.1:3104 |
| Folder | `/srv/portals/licenses` (`current`, `releases`, `shared/licenses.env`, `backups`) |
| Database | MySQL `ooa_licenses`, user `ooa_licenses` (made by `setup-portals.sh licenses`) |
| nginx | `/etc/nginx/sites-available/ooa-portal-licenses`; HTTPS by `certbot --nginx -d licenses.oneofficeautomation.com` |
| Deploy | `.github/workflows/deploy-licenses.yml` with the organisation secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` |

1. As root on the server, from a copy of this repository: `bash deploy/vps/setup-portals.sh licenses`.
2. DNS: an A record `licenses` pointing at the server; then `certbot --nginx -d licenses.oneofficeautomation.com`.
3. Single sign-on: on oneofficeautomation.com, admin -> Portals, the `licenses` entry with the addresses
   `https://licenses.oneofficeautomation.com/sso/callback`, `/signed-out` and `/api/sso/backchannel-logout`; make its client
   secret on the server (`node scripts/identity-client.mjs secret licenses` in the website's folder) and put `SSO=on`,
   `SSO_PRIVATE=on`, `SSO_PORTAL=licenses`, `SSO_CLIENT_ID=licenses`, `SSO_CLIENT_SECRET`, `SSO_KEY` (`openssl rand -hex 32`),
   `SSO_BREAKGLASS_EMAIL` into `shared/licenses.env`. Reload: `pm2 reload ooa-portal-licenses --update-env`.
4. Grant people access on oneofficeautomation.com (admin -> Identity -> Access): Admin for the licenses team, Member for
   everyone else.

Switching a module off: `<NAME>=off` in `shared/licenses.env` (for example `DEALS=off`), then reload. Its menu entries, pages
and jobs go; its data stays.
