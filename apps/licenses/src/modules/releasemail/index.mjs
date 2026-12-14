// Release e-mails (owner's decision: opt-in, sent from here). People sign up with the form on the downloads site
// (POST /api/releases/subscribe, a plain form post from that site), confirm from an e-mail, and from then on get one
// e-mail per new general release, with an unsubscribe link in every one. An hourly job reads the downloads site's
// latest.json; a tag it has not mailed yet goes to every confirmed address. The first run only notes the release
// that is out already, so nobody gets an e-mail about an old release.
import { randomBytes } from 'node:crypto';
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { rateLimiter } from '@ooa-portals/portal-core/auth.mjs';
import { table, heroSlim, badge, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { reachOf, mayExport } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, actionButton, normEmail } from '../../lib/bits.mjs';

const STATES = { pending: 'Waiting for confirmation', active: 'Subscribed', unsubscribed: 'Unsubscribed' };
const STATE_KIND = { pending: 'warn', active: 'ok', unsubscribed: '' };
const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const token = () => randomBytes(24).toString('base64url');

/** Reads the downloads site's latest.json; mails a general release that has not gone out yet. Returns what it did. */
export async function checkRelease(S, fetcher = globalThis.fetch) {
  const db = S.db;
  const base = String(S.config.links.downloads).replace(/\/+$/, '');
  let latest = null;
  try {
    const res = await fetcher(`${base}/latest.json`, { redirect: 'error', signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!res.ok) return { problem: `latest.json answered ${res.status}` };
    latest = (await res.json())?.latest ?? null;
  } catch (e) { return { problem: e.message }; }
  const tag = str(latest?.tag, 60);
  if (!tag || !/^[\w.+-]+$/.test(tag)) return { problem: 'no general release in latest.json' };
  if (await db.get('SELECT id FROM releasemail_sent WHERE tag = ?', [tag])) return { tag, sent: 0, already: true };
  const first = !(await db.get('SELECT id FROM releasemail_sent LIMIT 1'));
  const version = str(latest.version, 60) || tag.replace(/^v/, '');
  const to = first ? [] : await db.all("SELECT email, token FROM releasemail_subscribers WHERE status = 'active' ORDER BY id");
  // recorded first, so that a second runner never sends it twice
  try { await db.insert('releasemail_sent', { tag, version, published: str(latest.published, 40) || null, recipients: to.length, baseline: first ? 1 : 0, created_at: now() }); } catch { return { tag, sent: 0, already: true }; }
  const site = String(S.config.links.licenses).replace(/\/+$/, '');
  for (const s of to) {
    await S.mail.queue({ to: s.email, template: 'releasemail.new', vars: { version, link: `${base}/`, unsubscribe: `${site}/releases/unsubscribe?t=${s.token}` } });
  }
  await S.audit(null, first ? 'releasemail.baseline' : 'releasemail.sent', 'release', tag, { recipients: to.length });
  return { tag, sent: to.length, baseline: first };
}

export const releasemailModule = {
  id: 'releasemail',
  name: 'Release e-mails',
  migrations: [{
    id: '001',
    tables: [
      tbl('releasemail_subscribers', {
        id: 'id', email: 'str:254!', status: "str:20!='pending'", token: 'str:64!', created_at: 'time!', confirmed_at: 'time', unsubscribed_at: 'time', updated_at: 'time!',
      }, { unique: [['email'], ['token']], indexes: [['status']] }),
      tbl('releasemail_sent', { id: 'id', tag: 'str:60!', version: 'str:60', published: 'str:40', recipients: 'int!=0', baseline: 'bool!=0', created_at: 'time!' }, { unique: [['tag']] }),
    ],
  }],
  permissions: [{ key: 'releasemail.manage', label: 'See release e-mail sign-ups and what was sent; check for a release now', group: 'Licences' }],
  roles: [{ code: 'admin', grants: { 'releasemail.manage': 'all' } }, { ...R.licence_manager, grants: { 'releasemail.manage': 'all' } }],
  templates: [
    { key: 'releasemail.confirm', label: 'Release e-mails: confirm the address', subject: 'Confirm: e-mails about new ONEOFFICEAUTOMATION releases', body: 'Hello,\n\nSomeone (we hope you) asked for an e-mail whenever a new ONEOFFICEAUTOMATION release comes out.\n\nConfirm: {{link}}\n\nIf it was not you, ignore this e-mail: nothing more will come.\n' },
    { key: 'releasemail.new', label: 'Release e-mails: a new release', subject: 'ONEOFFICEAUTOMATION {{version}} is out', body: 'Hello,\n\nONEOFFICEAUTOMATION {{version}} is out. Installation files, release notes and documents: {{link}}\n\nNo more of these e-mails: {{unsubscribe}}\n' },
  ],
  menu: () => [{ href: '/release-mail', label: 'Release e-mails', icon: 'bell', group: 'Licences', perm: 'releasemail.manage', order: 47 }],
  jobs: [{ name: 'check', every: 3600000, run: (S) => checkRelease(S) }],

  routes(r, S) {
    const db = S.db;
    const byIp = rateLimiter({ max: 10, windowMs: 15 * 60000 });
    const byEmail = rateLimiter({ max: 3, windowMs: 60 * 60000 });
    const downloads = String(S.config.links.downloads).replace(/\/+$/, '');
    const site = () => String(S.config.links.licenses).replace(/\/+$/, '');
    const page = (ctx, title, text, status = 200) => render(ctx, { status, title, body: html`<section class="card narrow"><h1>${title}</h1><p>${text}</p><p><a href="${downloads}/">Back to the downloads site</a></p></section>` });

    // the sign-up form on the downloads site posts here (a plain form post from another site, so under /api/)
    r.post('/api/releases/subscribe', async (req, res) => {
      const ctx = req.ctx;
      const origin = req.get('origin');
      if (origin && origin !== new URL(downloads).origin && origin !== new URL(site()).origin) return page(ctx, 'Not from the downloads site', 'Sign up on the downloads site.', 403);
      if (String(req.body?.website ?? '')) return page(ctx, 'Check your e-mail', 'If the address is right, an e-mail with a confirmation link is on its way.');
      const email = normEmail(req.body?.email);
      if (!validEmail(email)) return page(ctx, 'That is not an e-mail address', 'Go back and check the address.', 400);
      if (!byIp(req.ip) || !byEmail(email)) return page(ctx, 'Too many sign-ups', 'Try again in a while.', 429);
      const had = await db.get('SELECT * FROM releasemail_subscribers WHERE email = ?', [email]);
      if (had?.status === 'active') return page(ctx, 'Check your e-mail', 'If the address is right, an e-mail with a confirmation link is on its way.');
      const t = token();
      if (had) await db.update('releasemail_subscribers', had.id, { status: 'pending', token: t, updated_at: now() });
      else await db.insert('releasemail_subscribers', { email, status: 'pending', token: t, created_at: now(), updated_at: now() });
      await S.mail.queue({ to: email, template: 'releasemail.confirm', vars: { link: `${site()}/releases/confirm?t=${t}` } });
      await S.audit({ ip: req.ip }, 'releasemail.signup', 'subscriber', email, {});
      page(ctx, 'Check your e-mail', 'If the address is right, an e-mail with a confirmation link is on its way.');
    });

    r.get('/releases/confirm', async (req, res) => {
      const ctx = req.ctx;
      const t = String(req.query.t ?? '');
      const s = TOKEN_RE.test(t) ? await db.get('SELECT * FROM releasemail_subscribers WHERE token = ?', [t]) : null;
      if (!s || s.status === 'unsubscribed') return page(ctx, 'That link does not work', 'It may be old. Sign up again on the downloads site.', 404);
      if (s.status === 'pending') {
        await db.update('releasemail_subscribers', s.id, { status: 'active', confirmed_at: now(), updated_at: now() });
        await S.audit({ ip: req.ip }, 'releasemail.confirm', 'subscriber', s.email, {});
      }
      page(ctx, 'You are signed up', `We will e-mail ${s.email} when a new release comes out. Every e-mail has a link to stop them.`);
    });

    // unsubscribe: the link shows a button (a mail scanner opening the link does not unsubscribe anyone)
    r.get('/releases/unsubscribe', async (req, res) => {
      const ctx = req.ctx;
      const t = String(req.query.t ?? '');
      const s = TOKEN_RE.test(t) ? await db.get('SELECT * FROM releasemail_subscribers WHERE token = ?', [t]) : null;
      if (!s) return page(ctx, 'That link does not work', 'It may be old.', 404);
      if (s.status === 'unsubscribed') return page(ctx, 'You are unsubscribed', `No more release e-mails go to ${s.email}.`);
      render(ctx, { title: 'Stop release e-mails', body: html`<section class="card narrow"><h1>Stop release e-mails</h1><p>No more e-mails about new releases to ${s.email}?</p>
<form method="post" action="/api/releases/unsubscribe"><input type="hidden" name="t" value="${t}"><button class="btn">Unsubscribe</button></form></section>` });
    });
    r.post('/api/releases/unsubscribe', async (req, res) => {
      const ctx = req.ctx;
      const t = String(req.body?.t ?? '');
      const s = TOKEN_RE.test(t) ? await db.get('SELECT * FROM releasemail_subscribers WHERE token = ?', [t]) : null;
      if (!s) return page(ctx, 'That link does not work', 'It may be old.', 404);
      if (s.status !== 'unsubscribed') {
        await db.update('releasemail_subscribers', s.id, { status: 'unsubscribed', unsubscribed_at: now(), updated_at: now() });
        await S.audit({ ip: req.ip }, 'releasemail.unsubscribe', 'subscriber', s.email, {});
      }
      page(ctx, 'You are unsubscribed', `No more release e-mails go to ${s.email}.`);
    });

    const manage = need('releasemail.manage');
    r.get('/release-mail', manage, async (req, res) => {
      const ctx = req.ctx;
      if (wantsCsv(req)) {
        if (!mayExport(ctx, await reachOf(S, ctx))) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        const all = await db.all('SELECT * FROM releasemail_subscribers ORDER BY id');
        return sendCsv(res, 'release-mail', all, [['E-mail', (x) => x.email], ['State', (x) => STATES[x.status]], ['Signed up', (x) => x.created_at], ['Confirmed', (x) => x.confirmed_at ?? ''], ['Unsubscribed', (x) => x.unsubscribed_at ?? '']]);
      }
      const counts = Object.fromEntries(Object.keys(STATES).map((k) => [k, 0]));
      for (const x of await db.all('SELECT status, COUNT(*) AS n FROM releasemail_subscribers GROUP BY status')) counts[x.status] = Number(x.n);
      const sent = await db.all('SELECT * FROM releasemail_sent ORDER BY id DESC LIMIT 50');
      const recent = await db.all('SELECT * FROM releasemail_subscribers ORDER BY id DESC LIMIT 50');
      render(ctx, {
        title: 'Release e-mails', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Release e-mails'], title: 'Release e-mails', lead: `People who signed up on the downloads site get one e-mail per new release. Checked every hour from ${downloads}/latest.json.` }),
        body: html`<section class="card"><p class="actions">${actionButton(ctx, '/release-mail/check', 'Check for a release now', { kind: '' })}${csvLink(ctx)}</p>
<p>${counts.active} subscribed · ${counts.pending} waiting for confirmation · ${counts.unsubscribed} unsubscribed</p>
<h2>Sent</h2>${table(sent, [{ label: 'Release', cell: (x) => html`<span class="mono">${x.tag}</span><br><span class="muted small">${Number(x.baseline) ? 'Out before e-mails began: not sent' : `${x.recipients} e-mails`}</span>` }, { label: 'When', cell: (x) => when(ctx, x.created_at) }], { empty: 'Nothing sent yet.' })}
<h2>Latest sign-ups</h2>${table(recent, [{ label: 'E-mail', cell: (x) => html`${x.email}<br>${badge(STATES[x.status], STATE_KIND[x.status])}` }, { label: 'Signed up', cell: (x) => when(ctx, x.created_at) }], { empty: 'No sign-ups yet.' })}</section>`,
      });
    });
    r.post('/release-mail/check', manage, async (req, res) => {
      const ctx = req.ctx;
      const got = await checkRelease(S);
      await ctx.audit('releasemail.check', 'release', got.tag ?? null, got);
      const text = got.problem ? `Could not read the downloads site: ${got.problem}` : got.already ? `${got.tag} was handled already.` : got.baseline ? `${got.tag} noted as the release that was out before e-mails began.` : `${got.tag}: ${got.sent} e-mail${got.sent === 1 ? '' : 's'} queued.`;
      await ctx.redirect('/release-mail', text, got.problem ? 'error' : undefined);
    });
  },
};
