# releasemail

E-mails about new releases, for people who sign up (owner's decision: opt-in, sent from the licences portal through
the portals' usual mail server). The sign-up form is on the downloads site; the address is confirmed from an e-mail
(double opt-in), and every release e-mail carries an unsubscribe link.

- Switch: `RELEASEMAIL=off`.
- Tables: `releasemail_subscribers` (unique e-mail and token; pending, active, unsubscribed), `releasemail_sent`
  (unique tag; the first release seen is only noted, `baseline`, so nobody is mailed about an old release).
- Public: `POST /api/releases/subscribe` (form field `email`; a plain form post from the downloads site, refused from
  any other site; 10 per address of the sender per 15 minutes, 3 per e-mail address per hour; field `website` must
  stay empty), `GET /releases/confirm?t=`, `GET /releases/unsubscribe?t=` (a button) and `POST /api/releases/unsubscribe`.
- Permission: `releasemail.manage`. Page: `/release-mail` (counts, what was sent, latest sign-ups, Check now, CSV).
- Job `check` (hourly): reads `<DOWNLOADS_URL>/latest.json`; a general release not mailed yet goes to every
  subscribed address (template `releasemail.new`).
- Settings file: `DOWNLOADS_URL` (default https://downloads.oneofficeautomation.com).
- Mail templates: `releasemail.confirm`, `releasemail.new`.
