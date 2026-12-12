// Delivery (plan 6.2 module 5): the signed .lic file for the customer's own contacts, their partner and staff. Every
// download is logged with the person and the address; e-mail is the fallback; the SHA-256 checksum is shown; each
// edition has its "how to install" text (settings). The first time a licence leaves (download by a customer or
// partner, e-mail, or staff marking it sent by hand) it counts as delivered (event licence.delivered).
import { html, field, select, textBlock } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, button, table, heroSlim, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { iface, reachOf, sees, mayExport, customerWhere } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, kv, day, seatLine, stateBadge, normEmail } from '../../lib/bits.mjs';
import { EDITIONS } from '../../lib/licence.mjs';

const HOWTO_DEFAULT = 'In One CommandCenter open Manage > Licenses, choose "Install a licence file" and pick the .lic file. Check that the SHA-256 checksum matches the one shown in the portal.';

export const deliveryModule = {
  id: 'delivery',
  name: 'Licence delivery',
  migrations: [{
    id: '001',
    tables: [tbl('delivery_downloads', { id: 'id', licence_id: 'str:40!', customer_id: 'ref', user_id: 'ref', email: 'str:254', ip: 'str:64', how: "str:20!='download'", sent_to: 'str:254', created_at: 'time!' },
      { indexes: [['licence_id'], ['customer_id'], ['created_at']] })],
  }],
  permissions: [{ key: 'delivery.log', label: 'See the download log of every licence', group: 'Licences' }],
  roles: [
    { code: 'admin', grants: { 'delivery.log': 'all' } },
    { ...R.licence_manager, grants: { 'delivery.log': 'all' } },
    { ...R.licence_support, grants: { 'delivery.log': 'all' } },
    { ...R.licence_finance, grants: { 'delivery.log': 'all' } },
  ],
  settings: [
    ...EDITIONS.map((e) => ({ key: `delivery.howto.${e}`, value: HOWTO_DEFAULT, label: `How to install: ${e}`, group: 'Delivery' })),
    { key: 'delivery.howto.Other', value: HOWTO_DEFAULT, label: 'How to install: any other edition', group: 'Delivery' },
    { key: 'delivery.notify_ready', value: true, label: 'E-mail the customer contacts when a licence is ready to download', group: 'Delivery', type: 'bool' },
  ],
  templates: [
    { key: 'licence.ready', label: 'Licence ready to download', subject: 'Your licence {{licence}} is ready', body: 'Hello,\n\nThe licence {{licence}} for {{customer}} ({{edition}}, until {{expires}}) is signed and ready.\nDownload it: {{site}}/delivery/{{licence}}\n' },
    { key: 'licence.file', label: 'Licence file by e-mail', subject: 'Licence file {{licence}}', body: 'Hello,\n\nHere is the licence {{licence}} for {{customer}}. Save the text between the lines as {{licence}}.lic.\n\n----------\n{{file}}\n----------\n\nSHA-256 of the file: {{sha256}}\n\nHow to install:\n{{howto}}\n' },
  ],
  menu: () => [{ href: '/delivery', label: 'Downloads', icon: 'download', group: 'Licences', perm: 'delivery.log', order: 45 }],

  listen(S, on) {
    on('licence.registered', async (p) => {
      if (!p.customer_id || !(await S.settings.get('delivery.notify_ready'))) return;
      const cs = iface(S, 'customers');
      for (const c of cs ? await cs.contacts(p.customer_id) : []) {
        await S.mail.queue({ to: c.email, template: 'licence.ready', vars: { licence: p.licence, customer: p.customer, edition: p.edition, expires: p.expires } });
      }
    });
  },

  routes(r, S) {
    const db = S.db;
    const howto = async (edition) => (await S.settings.get(`delivery.howto.${edition}`)) ?? (await S.settings.get('delivery.howto.Other')) ?? HOWTO_DEFAULT;
    /** The licence and its file, when this person may have it. */
    const load = async (ctx, lid) => {
      const reg = iface(S, 'register');
      if (!reg) return null;
      const l = await reg.get(str(lid, 40));
      if (!l) return null;
      const reach = await reachOf(S, ctx);
      if (!reach.staff && !(l.customer_id != null && sees(reach, l.customer_id))) return null;
      const f = await reg.file(l.licence_id);
      return f ? { l, f, reach } : null;
    };
    /** Logs it; the first time a licence leaves, it is delivered. */
    const record = async (ctx, l, how, sentTo = null) => {
      const before = await db.get('SELECT COUNT(*) AS n FROM delivery_downloads WHERE licence_id = ? AND how <> ?', [l.licence_id, 'staff_download']);
      await db.insert('delivery_downloads', { licence_id: l.licence_id, customer_id: l.customer_id, user_id: ctx.user.id, email: ctx.user.email, ip: ctx.ip, how, sent_to: sentTo, created_at: now() });
      await ctx.audit(`licence.${how}`, 'licence', l.licence_id, { sent_to: sentTo, ip: ctx.ip });
      if (how !== 'staff_download' && Number(before.n) === 0) await S.events.emit('licence.delivered', { licence: l.licence_id, customer_id: l.customer_id, how, by: ctx.user.email });
    };

    r.get('/delivery', need('delivery.log'), async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const w = customerWhere(reach, 'customer_id');
      const lid = str(req.query.licence, 40);
      const rows = await db.all(`SELECT * FROM delivery_downloads WHERE ${w.sql}${lid ? ' AND licence_id = ?' : ''} ORDER BY id DESC LIMIT 5000`, [...w.params, ...(lid ? [lid] : [])]);
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        return sendCsv(res, 'downloads', rows, [['Licence', (x) => x.licence_id], ['How', (x) => x.how], ['Person', (x) => x.email], ['Address', (x) => x.ip], ['Sent to', (x) => x.sent_to], ['When', (x) => x.created_at]]);
      }
      render(ctx, {
        title: 'Downloads', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Downloads'], title: 'Downloads and e-mails', lead: 'Every time a licence file left the portal: who, from which address, how.' }),
        body: html`<form class="filters" method="get" action="/delivery"><input type="search" name="licence" value="${lid}" placeholder="Licence id" aria-label="Licence id"><button class="btn secondary">Show</button><span class="spacer"></span>${csvLink(ctx)}</form>
${table(rows, [{ label: 'Licence', cell: (x) => html`<a class="mono" href="/delivery/${x.licence_id}">${x.licence_id}</a>` }, { label: 'How', cell: (x) => x.how }, { label: 'Person', cell: (x) => x.email },
    { label: 'Address', cell: (x) => x.ip }, { label: 'Sent to', cell: (x) => x.sent_to }, { label: 'When', cell: (x) => when(ctx, x.created_at) }], { empty: 'Nothing downloaded yet.' })}`,
      });
    });

    r.get('/delivery/:lid', need(['licences.view', 'licences.mine']), async (req, res) => {
      const ctx = req.ctx;
      const got = await load(ctx, req.params.lid);
      if (!got) return notFound(ctx);
      const { l, f, reach } = got;
      const cs = iface(S, 'customers');
      const contacts = reach.staff && cs && l.customer_id ? await cs.contacts(l.customer_id) : [];
      render(ctx, {
        title: `Download ${l.licence_id}`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/licences', 'Licences'], [`/licences/${l.licence_id}`, l.licence_id], 'Download'], title: `Licence ${l.licence_id}`, lead: `${l.customer_name}, ${l.edition}`, meta: stateBadge(l) }),
        body: html`<div class="split"><div class="main">
${l.status !== 'active' ? html`<div class="notice warn">This licence is marked ${l.status}. Use the newer licence if there is one.</div>` : ''}
${kv([['Seats', seatLine(l.seats)], ['Valid', `${day(l.issued)} to ${day(l.expires)}`], ['Install id', l.install_id ?? 'Any installation'], ['SHA-256', html`<span class="mono small">${f.sha256}</span>`]])}
${form(ctx, `/delivery/${l.licence_id}/download`, html`<p>${button(`Download ${l.licence_id}.lic`)}</p>`)}
<h2>How to install</h2><div class="prose">${textBlock(await howto(l.edition))}</div>
</div><aside class="side"><section class="card"><h2>By e-mail</h2><p class="small">If the download does not work for you, the file can come by e-mail.</p>
${form(ctx, `/delivery/${l.licence_id}/email`, html`${reach.staff && contacts.length ? field('Send to', select('to', [{ value: ctx.user.email, label: `Me (${ctx.user.email})` }, ...contacts.map((c) => ({ value: c.email, label: c.email }))], ctx.user.email)) : html`<p class="small">To ${ctx.user.email}.</p>`}<p>${button('Send by e-mail', { kind: 'secondary' })}</p>`)}</section>
${reach.staff ? html`<section class="card"><h2>Sent another way</h2>${form(ctx, `/delivery/${l.licence_id}/sent`, html`<p class="small">Mark the licence delivered when it was handed over outside the portal.</p><p>${button('Mark as delivered', { kind: 'secondary' })}</p>`)}</section>` : ''}
</aside></div>`,
      });
    });

    // a POST, so that a link preview or a crawler never counts as a download
    r.post('/delivery/:lid/download', need(['licences.view', 'licences.mine']), async (req, res) => {
      const ctx = req.ctx;
      const got = await load(ctx, req.params.lid);
      if (!got) return notFound(ctx);
      await record(ctx, got.l, got.reach.staff ? 'staff_download' : 'download');
      res.set({ 'Content-Disposition': `attachment; filename="${got.l.licence_id}.lic"`, 'X-Checksum-SHA256': got.f.sha256, 'Cache-Control': 'private, no-store' }).type('application/octet-stream').send(Buffer.from(got.f.text, 'utf8'));
    });
    r.post('/delivery/:lid/email', need(['licences.view', 'licences.mine']), async (req, res) => {
      const ctx = req.ctx;
      const got = await load(ctx, req.params.lid);
      if (!got) return notFound(ctx);
      const { l, f, reach } = got;
      let to = ctx.user.email;
      if (reach.staff && req.body.to) {
        const want = normEmail(req.body.to);
        const cs = iface(S, 'customers');
        const ok = want === normEmail(ctx.user.email) || (cs && l.customer_id && (await cs.contacts(l.customer_id)).some((c) => normEmail(c.email) === want));
        if (!ok || !validEmail(want)) return ctx.redirect(`/delivery/${l.licence_id}`, 'Choose one of the customer\'s contacts.', 'error');
        to = want;
      }
      await S.mail.queue({ to, template: 'licence.file', vars: { licence: l.licence_id, customer: l.customer_name, file: f.text, sha256: f.sha256, howto: await howto(l.edition) } });
      await record(ctx, l, 'email', to);
      await ctx.redirect(`/delivery/${l.licence_id}`, `The file is on its way to ${to}.`);
    });
    r.post('/delivery/:lid/sent', need('licences.manage'), async (req, res) => {
      const ctx = req.ctx;
      const got = await load(ctx, req.params.lid);
      if (!got) return notFound(ctx);
      await record(ctx, got.l, 'by_hand');
      await ctx.audit('licence.delivered_by_hand', 'licence', got.l.licence_id, { changes: changes({ delivered: null }, { delivered: 'by hand' }) });
      await ctx.redirect(`/delivery/${got.l.licence_id}`, 'Marked as delivered.');
    });
  },
};
