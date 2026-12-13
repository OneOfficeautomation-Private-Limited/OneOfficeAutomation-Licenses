// Licence creation: one guided wizard for a new licence, a renewal, more seats, a trial extension or an edition change.
// Six steps (customer, what is needed, edition, seats, dates, review), one question each, with a draft kept between
// them; then a page that follows the licence through approval, signing on the owner's PC and delivery. For staff,
// partners and customer contacts alike: who may ask for which customer, the checks and the approval are the requests
// module's own (its interface), so the wizard and the request form can never disagree.
import { randomBytes } from 'node:crypto';
import { html, raw, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, heroSlim, textarea, badge, when } from '@ooa-portals/portal-core/ui.mjs';
import { iface, reachOf, sees } from '../../lib/iface.mjs';
import { kv, day, seatLine, stateBadge } from '../../lib/bits.mjs';
import { SEAT_TYPES, SEAT_LABELS, EDITION_FEATURES, MAX_GRACE, seatsOf, seatTotal, validDay, today, addDays, fromJson } from '../../lib/licence.mjs';

export const STEPS = [
  { key: 'customer', label: 'Customer', title: 'Who is the licence for?' },
  { key: 'need', label: 'What you need', title: 'What do you need?' },
  { key: 'edition', label: 'Edition', title: 'Which edition?' },
  { key: 'seats', label: 'Seats', title: 'How many seats?' },
  { key: 'dates', label: 'Dates', title: 'When does it start and end?' },
  { key: 'review', label: 'Review', title: 'Check and send' },
];
const STEP_KEYS = STEPS.map((s) => s.key);
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
const REF_RE = /^REQ-\d{4}-\d{4,}$/;

const TYPE_HELP = {
  new: 'A first licence, or one for another installation.',
  renewal: 'The same licence for another period, from the day after the current one ends.',
  more_seats: 'Add seats to a licence you have. The new file replaces the old one.',
  trial_extension: 'More time for a trial licence.',
  edition_change: 'Move a licence you have to another edition.',
  other: 'Anything else. Say what in the message on the last step.',
};
const FEATURE_LABELS = { workflows: 'Workflows', ai_agents: 'AI agents', event_subscriptions: 'Event subscriptions', git_sync: 'Git sync', insights_business: 'Business insights', sso: 'Single sign-on' };
const EDITION_HELP = {
  Community: 'To start and to learn: the core product.',
  Standard: 'For a team running automations at work.',
  Enterprise: 'Everything, for larger and regulated organisations.',
};
const SEAT_HELP = {
  developer: 'Builds and changes automations in OneAgentStudio.',
  citizen_developer: 'Builds simpler automations from building blocks.',
  attended_runner: 'Runs automations on a person\'s PC while they work.',
  unattended_runner: 'Runs automations on its own, on a schedule or from a queue.',
  nonproduction_runner: 'For testing and development, not for live work.',
};
/** "About this step": why it is asked and what to know, beside each step. */
const STEP_INFO = {
  customer: ['The licence carries the customer\'s legal name exactly as on its account, and the customer\'s contacts can see and download it.',
    'Only the customers you may ask for are listed. A missing company? The licence team links your e-mail address to it.'],
  need: ['A renewal or a change makes a new licence file that replaces the old one. The register keeps both, so the history stays.',
    'For a change, choose the licence it changes: its edition, seats and installation fill in the next steps, and you can still change them.'],
  edition: ['The edition decides which features One CommandCenter switches on.',
    'To move to another edition later, ask for an edition change: the new licence replaces this one.'],
  seats: ['Each seat type is counted on its own. In One CommandCenter, administrators assign seats on Manage > Licenses.',
    'Need more later? Ask for more seats at any time; nothing has to be guessed up front.'],
  dates: ['Grace days: after the end date the product keeps working this many days, so a renewal can arrive in time.',
    'Install id: leave it empty for a licence that works on any installation. To tie it to one, copy the install id (OOA-XXXX-XXXX-XXXX-XXXX) from Manage > Licenses in that One CommandCenter.'],
  review: ['Check each answer; Change takes you back to that step and keeps everything else.',
    'Notes are printed in the licence file itself. The message goes to the licence team only.'],
};
const LENGTHS = [1, 3, 12, 24, 36];
const lengthLabel = (m) => (m === 1 ? '1 month' : m % 12 === 0 ? `${m / 12} year${m === 12 ? '' : 's'}` : `${m} months`);
/** The day before the same date `months` later: 2027-01-01 + 12 months = 2027-12-31. */
export const endAfter = (start, months) => { const d = new Date(`${start}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + months); return addDays(d.toISOString().slice(0, 10), -1); };

const TRACK = [
  { key: 'requested', label: 'Sent' },
  { key: 'approved', label: 'Approved' },
  { key: 'signed', label: 'Signed' },
  { key: 'delivered', label: 'Downloaded' },
];

export const creationModule = {
  id: 'creation',
  name: 'Licence creation',
  depends: ['customers', 'requests'],
  migrations: [{
    id: '001',
    tables: [
      // a wizard in progress: the answers so far, for the person who started it
      tbl('creation_drafts', { id: 'id', token: 'str:40!', user_id: 'ref!', step: "str:20!='customer'", data: 'json', created_at: 'time!', updated_at: 'time!' },
        { unique: [['token']], indexes: [['user_id']] }),
    ],
  }],
  menu: () => [{ href: '/create', label: 'Create a licence', icon: 'key', group: 'Licences', perm: 'requests.raise', order: 25 }],
  tiles: () => [{ href: '/create', icon: 'key', title: 'Create a licence', desc: 'Step by step: customer, edition, seats and dates', perm: 'requests.raise' }],
  jobs: [{ name: 'tidy', every: 3600000, run: async (S) => {
    const cut = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    await S.db.run('DELETE FROM creation_drafts WHERE updated_at < ?', [cut]);
  } }],

  routes(r, S) {
    const db = S.db;
    const raiser = need('requests.raise');
    const reqs = () => iface(S, 'requests');

    const draftOf = async (ctx, token) => {
      if (!TOKEN_RE.test(String(token ?? ''))) return null;
      const d = await db.get('SELECT * FROM creation_drafts WHERE token = ?', [token]);
      if (!d || Number(d.user_id) !== Number(ctx.user.id)) return null;
      return { ...d, data: fromJson(d.data, {}) };
    };
    const save = (d, data, step) => db.update('creation_drafts', d.id, { data, step: step ?? d.step, updated_at: now() });
    /** The furthest step the answers so far allow. */
    const reached = (data) => {
      if (!data.customer_id) return 0;
      if (!data.type) return 1;
      if (!data.edition) return 2;
      if (!data.seats) return 3;
      if (!data.starts || !data.expires) return 4;
      return 5;
    };
    const customersOf = async (ctx) => (await reqs()?.customersFor(ctx)) ?? [];
    const licencesOf = async (customerId) => {
      const reg = iface(S, 'register');
      if (!reg || !customerId) return [];
      return (await reg.list([customerId])).filter((l) => !['replaced', 'withdrawn'].includes(l.status));
    };
    const editionCodes = async () => (await S.lists.items('editions')).map((e) => e.code);

    /** "The whole journey": the five stages from the questions to installing the file, `at` the current one (0-4);
     *  `step` the wizard step while at 0. Worded for the person: an approver, or someone who waits for one. */
    const journey = async (ctx, at, { step = null } = {}) => {
      const approver = has(ctx.user, 'requests.approve');
      const told = Boolean(await S.settings.get('delivery.notify_ready')) && S.enabled.has('delivery');
      const reminders = S.enabled.has('reminders');
      const stages = [
        ['Answer six questions', step != null ? `You are on step ${step + 1} of 6. Nothing is sent until the last step.` : 'Customer, what you need, edition, seats, dates, and a last check.'],
        ['Approval', approver ? 'A licence manager approves it. You can approve it yourself, unless the type needs two different people.' : 'The licence team checks the terms. You get an e-mail when it is approved, or why it was declined.'],
        ['Signing', 'The licence team signs the file with the ONEOFFICEAUTOMATION key on their signing PC. The progress page moves on by itself.'],
        ['Download', `${told ? 'The customer\'s contacts get an e-mail when it is ready. ' : ''}Download the .lic file from the progress page or the licence page; its SHA-256 is shown so you can check the file.`],
        ['Install', `An administrator adds the file in One CommandCenter under Manage > Licenses.${reminders ? ' Reminders go out 30 and 7 days before it ends.' : ''}`],
      ];
      return html`<section class="card journey"><h2>The whole journey</h2><ol>${stages.map(([t, d], i) => html`<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><strong>${t}</strong>${i === at ? html` <span class="badge navy">You are here</span>` : ''}<span class="muted small">${d}</span></li>`)}</ol></section>`;
    };

    const stepper = (current, data, token) => {
      const max = reached(data);
      return html`<ol class="wizard-steps" aria-label="Steps">${STEPS.map((s, i) => {
        const state = i < current ? 'done' : i === current ? 'now' : '';
        const label = html`<span class="n">${i < current ? raw('&#10003;') : String(i + 1)}</span><span class="l">${s.label}</span>`;
        return html`<li class="${state}"${raw(i === current ? ' aria-current="step"' : '')}>${i !== current && i <= max ? html`<a href="/create/${token}/${s.key}">${label}</a>` : label}</li>`;
      })}</ol>`;
    };
    const navButtons = (i, next = 'Next') => html`<div class="wizard-nav">${i > 0 ? button('Back', { kind: 'secondary', name: 'go', value: 'back' }) : html`<a class="btn secondary" href="/create">Cancel</a>`}${button(next, { name: 'go', value: 'next' })}</div>`;
    const showStep = async (ctx, d, key, body, { lead } = {}) => {
      const i = STEP_KEYS.indexOf(key);
      const s = STEPS[i];
      render(ctx, {
        title: `Create a licence: ${s.label}`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/create', 'Create a licence'], s.label], title: 'Create a licence', lead: `Step ${i + 1} of ${STEPS.length}` }),
        body: html`${stepper(i, d.data, d.token)}<div class="split"><div class="main"><section class="card wizard-card"><h2>${s.title}</h2>${lead ? html`<p class="muted">${lead}</p>` : ''}
${form(ctx, `/create/${d.token}/${key}`, body)}</section></div>
<aside class="side"><section class="card info"><h2>About this step</h2>${STEP_INFO[key].map((t) => html`<p class="small">${t}</p>`)}${i < STEPS.length - 1 ? html`<p class="small"><strong>Next:</strong> ${STEPS[i + 1].label.toLowerCase()}.</p>` : ''}</section>
${await journey(ctx, 0, { step: i })}</aside></div>`,
      });
    };
    const radioCard = (name, value, current, title, desc, extra = '') => html`<label class="choice"><input type="radio" name="${name}" value="${value}"${raw(String(current ?? '') === String(value) ? ' checked' : '')}><span class="choice-body"><strong>${title}</strong>${desc ? html`<span class="muted small">${desc}</span>` : ''}${extra}</span></label>`;

    // ---------- start ----------
    r.get('/create', raiser, async (req, res) => {
      const ctx = req.ctx;
      const customers = await customersOf(ctx);
      const drafts = await db.all('SELECT * FROM creation_drafts WHERE user_id = ? ORDER BY updated_at DESC LIMIT 5', [ctx.user.id]);
      const names = Object.fromEntries(customers.map((c) => [String(c.id), c.name]));
      render(ctx, {
        title: 'Create a licence', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Create a licence'], title: 'Create a licence', lead: 'Six short steps: the customer, what you need, the edition, the seats and the dates, then a last check.' }),
        body: html`<div class="split"><div class="main"><section class="card">
<h2>Before you start</h2>
<p>Have to hand: the customer, the edition, how many seats of each type, and when the licence should start and end. For a licence tied to one installation, the install id from Manage > Licenses in that One CommandCenter.</p>
${customers.length ? form(ctx, '/create', html`${req.query.customer ? html`<input type="hidden" name="customer_id" value="${str(req.query.customer, 12)}">` : ''}${req.query.type ? html`<input type="hidden" name="type" value="${str(req.query.type, 40)}">` : ''}${req.query.licence ? html`<input type="hidden" name="licence_ref" value="${str(req.query.licence, 40)}">` : ''}<p>${button('Start')}</p>`)
    : html`<p class="muted">There is no customer account you may create a licence for. The licence team links your e-mail address to your company.</p>`}
</section>${await journey(ctx, -1)}</div><aside class="side">${drafts.length ? html`<section class="card"><h2>Not finished yet</h2><ul class="plain">${drafts.map((x) => {
          const data = fromJson(x.data, {});
          return html`<li><a href="/create/${x.token}/${STEP_KEYS.includes(x.step) ? x.step : 'customer'}">${names[String(data.customer_id)] ?? 'No customer yet'}</a> <span class="muted small">${when(ctx, x.updated_at)}</span></li>`;
        })}</ul></section>` : ''}<section class="card"><h2>Other ways</h2><p class="small"><a href="/requests">Your requests</a> show every licence asked for and where it is.</p></section></aside></div>`,
      });
    });
    r.post('/create', raiser, async (req, res) => {
      const ctx = req.ctx;
      const token = randomBytes(24).toString('base64url');
      const data = {};
      const customers = await customersOf(ctx);
      const cid = Number(req.body.customer_id) || 0;
      if (customers.some((c) => Number(c.id) === cid)) data.customer_id = cid;
      else if (customers.length === 1) data.customer_id = Number(customers[0].id);
      const types = (await reqs().types()).map((t) => t.code);
      if (data.customer_id && types.includes(req.body.type)) data.type = req.body.type;
      const lref = str(req.body.licence_ref, 40);
      if (data.type && lref) {
        const l = (await licencesOf(data.customer_id)).find((x) => x.licence_id === lref);
        if (l) Object.assign(data, fromLicence(l, data.type));
      }
      await db.insert('creation_drafts', { token, user_id: ctx.user.id, step: 'customer', data, created_at: now(), updated_at: now() });
      await ctx.audit('creation.start', 'creation', token.slice(0, 8), {});
      const step = STEP_KEYS[Math.min(reached(data), 1)];
      await ctx.redirect(`/create/${token}/${step}`);
    });

    /** The answers a licence gives for the steps after "What you need". */
    function fromLicence(l, type) {
      const v = { licence_ref: l.licence_id, edition: l.edition, seats: seatsOf(l.seats), install_id: l.install_id || '' };
      if (type === 'renewal') { v.starts = addDays(l.expires, 1); v.months = 12; v.expires = endAfter(v.starts, 12); }
      return v;
    }

    // ---------- the steps ----------
    r.get('/create/:token/:step', raiser, async (req, res, next) => {
      if (req.params.token === 'track') return next();
      const ctx = req.ctx;
      const d = await draftOf(ctx, req.params.token);
      const key = req.params.step;
      if (!d || !STEP_KEYS.includes(key)) return notFound(ctx);
      const i = STEP_KEYS.indexOf(key);
      if (i > reached(d.data)) return ctx.redirect(`/create/${d.token}/${STEP_KEYS[reached(d.data)]}`);
      const v = d.data;

      if (key === 'customer') {
        const customers = await customersOf(ctx);
        return showStep(ctx, d, key, html`${customers.length > 8
          ? field('Customer', select('customer_id', customers.map((c) => ({ value: c.id, label: c.name })), v.customer_id ?? '', { empty: 'Choose…', required: true }), 'The company that runs ONEOFFICEAUTOMATION.')
          : html`<div class="choices">${customers.map((c) => radioCard('customer_id', c.id, v.customer_id, c.name, [c.legal_name !== c.name ? c.legal_name : '', c.country].filter(Boolean).join(', ')))}</div>`}
${navButtons(i)}`, { lead: customers.length > 1 ? 'Choose the company the licence is for.' : '' });
      }
      if (key === 'need') {
        const types = await reqs().types();
        const lics = await licencesOf(v.customer_id);
        const pick = lics.length ? html`<h3>Which licence does it change?</h3><p class="muted small">Not needed for a new licence.</p><div class="choices">${lics.map((l) => radioCard('licence_ref', l.licence_id, v.licence_ref, html`${l.licence_id} ${stateBadge(l)}`, `${l.edition}, ${seatLine(l.seats)}; ends ${day(l.expires)}`))}</div>` : '';
        return showStep(ctx, d, key, html`<div class="choices">${types.map((t) => radioCard('type', t.code, v.type ?? 'new', t.label, TYPE_HELP[t.code] ?? ''))}</div>${pick}${navButtons(i)}`);
      }
      if (key === 'edition') {
        const codes = await editionCodes();
        return showStep(ctx, d, key, html`<div class="choices cols">${codes.map((e) => {
          const feats = EDITION_FEATURES[e];
          const list = feats ? (feats.length ? html`<ul class="ticks">${feats.map((f) => html`<li>${FEATURE_LABELS[f] ?? f}</li>`)}</ul>` : html`<p class="small muted">No extra features.</p>`) : '';
          return radioCard('edition', e, v.edition ?? 'Standard', e, EDITION_HELP[e] ?? '', list);
        })}</div>${navButtons(i)}`, { lead: v.licence_ref ? `The licence ${v.licence_ref} is ${v.edition ?? 'chosen'} now.` : 'Each edition includes the features listed.' });
      }
      if (key === 'seats') {
        const seats = v.seats ?? {};
        return showStep(ctx, d, key, html`<div class="seat-rows">${SEAT_TYPES.map((t) => html`<label class="seat-row" for="seat_${t}"><span><strong>${SEAT_LABELS[t]}</strong><span class="muted small">${SEAT_HELP[t]}</span></span>${input(`seat_${t}`, seats[t] ?? 0, { type: 'number', max: 6 })}</label>`)}</div>${navButtons(i)}`,
          { lead: 'A seat is one person or one runner that may use the product at a time. At least one seat in total.' });
      }
      if (key === 'dates') {
        const starts = v.starts ?? today();
        const months = v.months ?? (v.expires ? 0 : Number(await S.settings.get('requests.default_months')) || 12);
        const grace = v.grace_days ?? Number(await S.settings.get('requests.default_grace'));
        return showStep(ctx, d, key, html`<div class="form-grid">${field('Starts on', input('starts', starts, { type: 'date', required: true }), v.type === 'renewal' && v.licence_ref ? 'The day after the current licence ends.' : 'Today, or a later day.')}</div>
<h3>How long?</h3><div class="choices row">${LENGTHS.map((m) => radioCard('months', m, months, lengthLabel(m), ''))}${radioCard('months', 0, months, 'Until a date', '')}</div>
<div class="form-grid">${field('Ends on (only for "Until a date")', input('expires', months ? '' : v.expires ?? '', { type: 'date' }))}${field('Grace days', input('grace_days', grace, { type: 'number', max: 2 }), `After the end, the product keeps working this many days (0 to ${MAX_GRACE}).`)}</div>
<details class="card"><summary>Only for one installation (optional)</summary>${field('Install id', input('install_id', v.install_id ?? '', { max: 100 }), 'Empty: the licence works on any installation. Manage > Licenses in One CommandCenter shows the install id.')}</details>
${navButtons(i)}`);
      }
      // review
      const customer = (await customersOf(ctx)).find((c) => Number(c.id) === Number(v.customer_id));
      const typeLabel = (await reqs().types()).find((t) => t.code === v.type)?.label ?? v.type;
      const canApprove = has(ctx.user, 'requests.approve') && !(await reqs().twoPerson(v.type));
      const change = (k) => html`<a class="small" href="/create/${d.token}/${k}">Change</a>`;
      const block = (k, title, pairs) => html`<section class="review-block"><div class="review-head"><h3>${title}</h3>${change(k)}</div>${kv(pairs)}</section>`;
      return showStep(ctx, d, key, html`${block('customer', 'Customer', [['Customer', customer?.name ?? '?']])}
${block('need', 'What you need', [['Type', typeLabel], ['Changes licence', v.licence_ref]])}
${block('edition', 'Edition', [['Edition', v.edition], ['Features', (EDITION_FEATURES[v.edition] ?? []).map((f) => FEATURE_LABELS[f] ?? f).join(', ') || 'None extra']])}
${block('seats', 'Seats', [['Seats', seatLine(v.seats) || 'None'], ['In total', String(seatTotal(v.seats))]])}
${block('dates', 'Dates', [['Starts', day(v.starts)], ['Ends', day(v.expires)], ['Grace days', String(v.grace_days)], ['Installation', v.install_id || 'Any']])}
${field('Notes printed in the licence (optional)', textarea('notes', v.notes ?? '', { rows: 2, max: 500 }))}
${field('Message to the licence team (optional)', textarea('message', v.message ?? '', { rows: 3, max: 4000 }))}
<div class="wizard-nav">${button('Back', { kind: 'secondary', name: 'go', value: 'back' })}${canApprove ? html`${button('Send for approval', { kind: 'secondary', name: 'go', value: 'send' })}${button('Create and approve', { name: 'go', value: 'approve' })}` : button('Send the request', { name: 'go', value: 'send' })}</div>
<p class="small muted">${canApprove ? '"Create and approve" sends it straight to signing.' : 'Nothing is sent until you press the button.'}</p>`);
    });

    r.post('/create/:token/:step', raiser, async (req, res, next) => {
      if (req.params.token === 'track' || req.params.step === 'discard') return next();
      const ctx = req.ctx;
      const d = await draftOf(ctx, req.params.token);
      const key = req.params.step;
      if (!d || !STEP_KEYS.includes(key)) return notFound(ctx);
      const i = STEP_KEYS.indexOf(key);
      const b = req.body;
      const v = { ...d.data };
      const back = b.go === 'back';
      const here = `/create/${d.token}/${key}`;
      const problem = async (text) => { await save(d, v, key); return ctx.redirect(here, text, 'error'); };

      if (key === 'customer') {
        const cid = Number(b.customer_id) || 0;
        if (!back) {
          if (!(await customersOf(ctx)).some((c) => Number(c.id) === cid)) return problem('Choose the customer.');
          if (v.customer_id && v.customer_id !== cid) for (const k of ['licence_ref', 'edition', 'seats', 'install_id', 'starts', 'expires', 'months']) delete v[k];
          v.customer_id = cid;
        }
      } else if (key === 'need') {
        const types = (await reqs().types()).map((t) => t.code);
        if (types.includes(b.type)) v.type = b.type;
        const lref = str(b.licence_ref, 40);
        if (!back) {
          if (!v.type) return problem('Choose what you need.');
          if (lref && lref !== v.licence_ref) {
            const l = (await licencesOf(v.customer_id)).find((x) => x.licence_id === lref);
            if (!l) return problem('Choose one of this customer\'s licences.');
            Object.assign(v, fromLicence(l, v.type));
          }
          if (!lref) delete v.licence_ref;
          if (v.type !== 'new' && v.type !== 'other' && !v.licence_ref && (await licencesOf(v.customer_id)).length) return problem('Choose the licence it changes.');
        }
      } else if (key === 'edition') {
        if ((await editionCodes()).includes(b.edition)) v.edition = b.edition;
        else if (!back) return problem('Choose an edition.');
      } else if (key === 'seats') {
        const seats = seatsOf(Object.fromEntries(SEAT_TYPES.map((t) => [t, b[`seat_${t}`]])));
        v.seats = seats;
        if (!back && seatTotal(seats) < 1) return problem('Give at least one seat.');
      } else if (key === 'dates') {
        const starts = str(b.starts, 10);
        const months = Number(b.months);
        const grace = b.grace_days === '' || b.grace_days == null ? Number(await S.settings.get('requests.default_grace')) : Number(b.grace_days);
        v.install_id = str(b.install_id, 100);
        if (validDay(starts)) v.starts = starts;
        v.months = LENGTHS.includes(months) ? months : 0;
        if (Number.isInteger(grace)) v.grace_days = grace;
        if (!back) {
          if (!validDay(starts)) return problem('Give the start date.');
          if (!Number.isInteger(grace) || grace < 0 || grace > MAX_GRACE) return problem(`Grace days are 0 to ${MAX_GRACE}.`);
          if (v.install_id && !/^[\w.:-]+$/.test(v.install_id)) return problem('The install id has letters, digits, dot, colon, dash and underscore only.');
          if (v.months) v.expires = endAfter(starts, v.months);
          else {
            const end = str(b.expires, 10);
            if (!validDay(end)) return problem('Choose how long, or give the end date.');
            v.expires = end;
          }
          if (v.expires <= v.starts) return problem('The licence must end after it starts.');
        }
      } else if (key === 'review') {
        v.notes = str(b.notes, 500);
        v.message = str(b.message, 4000);
        if (!back) return send(ctx, d, v, b.go === 'approve');
      }
      const nextKey = back ? STEP_KEYS[Math.max(0, i - 1)] : STEP_KEYS[Math.min(STEPS.length - 1, i + 1)];
      await save(d, v, nextKey);
      await ctx.redirect(`/create/${d.token}/${nextKey}`);
    });

    async function send(ctx, d, v, approveToo) {
      const values = {
        edition: v.edition, starts: v.starts, expires: v.expires, grace_days: String(v.grace_days ?? ''), install_id: v.install_id ?? '', notes: v.notes ?? '', licence_ref: v.licence_ref ?? '',
        ...Object.fromEntries(SEAT_TYPES.map((t) => [`seat_${t}`, String(v.seats?.[t] ?? 0)])),
      };
      const out = await reqs().raise(ctx, { customerId: Number(v.customer_id), type: v.type, values, message: v.message ?? '' });
      if (out.problem) {
        await save(d, v, 'review');
        const back = { customer: 'customer', type: 'need' }[out.at] ?? 'review';
        return ctx.redirect(`/create/${d.token}/${back}`, out.problem, 'error');
      }
      await db.run('DELETE FROM creation_drafts WHERE id = ?', [d.id]);
      let flash = `Request ${out.ref} sent.`;
      if (approveToo && has(ctx.user, 'requests.approve')) flash = (await reqs().approve(ctx, out.ref)).message;
      return ctx.redirect(`/create/track/${out.ref}`, flash);
    }

    r.post('/create/:token/discard', raiser, async (req, res) => {
      const ctx = req.ctx;
      const d = await draftOf(ctx, req.params.token);
      if (d) await db.run('DELETE FROM creation_drafts WHERE id = ?', [d.id]);
      await ctx.redirect('/create', 'The draft is gone.');
    });

    // ---------- following a licence ----------
    const requestFor = async (ctx, ref) => {
      if (!REF_RE.test(String(ref ?? ''))) return null;
      const q = await reqs().get(ref);
      if (!q) return null;
      return sees(await reachOf(S, ctx), q.customer_id) ? q : null;
    };
    r.get('/create/track/:ref', raiser, async (req, res) => {
      const ctx = req.ctx;
      const q = await requestFor(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      const at = q.status === 'declined' ? -1 : TRACK.findIndex((t) => t.key === q.status);
      const lic = q.licence_id && iface(S, 'register') ? await iface(S, 'register').get(q.licence_id) : null;
      const deliver = S.enabled.has('delivery');
      const mayApprove = has(ctx.user, 'requests.approve') && q.status === 'requested' && !q.approvals.some((a) => a.id === ctx.user.id);
      const signer = has(ctx.user, 'signing.view');
      let now0;
      if (q.status === 'declined') now0 = html`<h2>Declined</h2><p>${q.decline_reason ?? ''}</p><p><a class="btn" href="/create">Start again</a></p>`;
      else if (q.status === 'requested') {
        now0 = html`<h2>Waiting for approval</h2>${mayApprove ? html`<p>Check the terms, then approve. ${q.approvals.length ? `${q.approvals.length} of 2 approvals so far.` : ''}</p>${form(ctx, `/create/track/${q.ref}/approve`, html`<p>${button('Approve and send to signing')}</p>`)}<p class="small"><a href="/requests/${q.ref}">Decline or change the terms</a> on the request.</p>`
          : html`<p>The licence team checks the request. You get an e-mail when it is approved, or why it was declined.</p><p><strong>Next:</strong> once approved it is signed, and this page moves on by itself.</p>`}`;
      } else if (q.status === 'approved') {
        now0 = html`<h2>Being signed</h2>${signer ? html`<p>Licence <span class="mono">${q.licence_id}</span> waits in the signing queue. On the signing PC (the one with the ONEOFFICEAUTOMATION key) run:</p><pre><code>ooa license sync</code></pre><p class="small"><a href="/signing">The signing queue</a></p>`
          : html`<p>The licence <span class="mono">${q.licence_id}</span> is approved and is being signed.</p><p><strong>Next:</strong> the download button appears here once it is signed.</p>`}
<p class="small muted" id="track-note">This page moves on by itself once it is signed.</p>`;
      } else {
        now0 = html`<h2>${q.status === 'delivered' ? 'Done' : 'Ready to download'}</h2><p>Licence <span class="mono">${q.licence_id}</span>${lic ? html` for ${lic.customer_name}, ${lic.edition}, until ${day(lic.expires)}` : ''}.</p>
<p>${deliver ? html`<a class="btn" href="/delivery/${q.licence_id}">Download the licence file</a> ` : ''}<a class="btn secondary" href="/licences/${q.licence_id}">The licence</a></p>
<p><strong>Next:</strong> an administrator adds the file in One CommandCenter under Manage > Licenses. The licence page keeps the file and its SHA-256 if you need it again.</p>`;
      }
      render(ctx, {
        title: `${q.ref}: licence progress`, wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/create', 'Create a licence'], q.ref], title: q.customer_name, lead: `${q.edition}, ${seatLine(q.seats)}`, meta: badge(q.ref, 'outline') }),
        body: html`<ol class="wizard-steps track" aria-label="Progress">${TRACK.map((t, i) => html`<li class="${q.status === 'declined' ? '' : i < at || (i === at && i === TRACK.length - 1) ? 'done' : i === at ? 'now' : ''}"><span class="n">${(i < at || (i === at && i === TRACK.length - 1)) && q.status !== 'declined' ? raw('&#10003;') : String(i + 1)}</span><span class="l">${t.label}</span></li>`)}</ol>
<div class="split"><div class="main"><section class="card wizard-card" id="track" data-status="${q.status}" data-poll="/create/track/${q.ref}/status">${now0}</section></div>
<aside class="side">${await journey(ctx, q.status === 'declined' ? -1 : { requested: 1, approved: 2, signed: 3, delivered: 4 }[q.status])}<section class="card"><h2>The request</h2>${kv([['Request', html`<a href="/requests/${q.ref}">${q.ref}</a>`], ['Asked', when(ctx, q.created_at)], ['Starts', day(q.starts)], ['Ends', day(q.expires)], ['Approved by', q.approved_by], ['Licence', q.licence_id]])}</section></aside></div>
${q.status === 'requested' || q.status === 'approved' ? raw('<script src="/static/creation.js" defer></script>') : ''}`,
      });
    });
    r.get('/create/track/:ref/status', raiser, async (req, res) => {
      const q = await requestFor(req.ctx, req.params.ref);
      if (!q) return res.status(404).json({ error: 'not_found' });
      res.set('Cache-Control', 'no-store').json({ status: q.status, licence: q.licence_id ?? null });
    });
    r.post('/create/track/:ref/approve', need('requests.approve'), async (req, res) => {
      const ctx = req.ctx;
      const q = await requestFor(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      const out = await reqs().approve(ctx, q.ref);
      await ctx.redirect(`/create/track/${q.ref}`, out.message, { decided: 'warn', again: 'warn', error: 'error', missing: 'error' }[out.kind]);
    });
  },
};
