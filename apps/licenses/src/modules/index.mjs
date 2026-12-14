// The parts of the licenses portal. Every feature module lives in its own folder with its own switch (lib/switches.mjs).
import { adminModule } from '@ooa-portals/portal-core/modules/admin.mjs';
import { createSsoModule } from '@ooa-portals/portal-core/modules/sso.mjs';
import { accessModule } from '@ooa-portals/portal-core/modules/access.mjs';
import { applySwitches } from '../lib/switches.mjs';
import { accountsModule } from './accounts/index.mjs';
import { homeModule } from './home/index.mjs';
import { customersModule } from './customers/index.mjs';
import { registerModule } from './register/index.mjs';
import { requestsModule } from './requests/index.mjs';
import { signingModule } from './signing/index.mjs';
import { deliveryModule } from './delivery/index.mjs';
import { remindersModule } from './reminders/index.mjs';
import { partnerviewModule } from './partnerview/index.mjs';
import { usageModule } from './usage/index.mjs';
import { reportsModule } from './reports/index.mjs';
import { integrationsModule } from './integrations/index.mjs';
import { entitlementsModule } from './entitlements/index.mjs';
import { creationModule } from './creation/index.mjs';
import { demosModule } from './demos/index.mjs';
import { releasemailModule } from './releasemail/index.mjs';

// Single sign-on first: when it is on, its routes answer /signin and the password pages before accounts does.
const ssoModule = { ...createSsoModule({ status: 'active', audience: 'member', roles: ['member'] }), core: true };
const adminCore = { ...adminModule, core: true };

/** Every module, in order. Feature modules are added here (each in src/modules/<name>/). */
export const allModules = [
  ssoModule, accountsModule, homeModule,
  customersModule, registerModule, requestsModule, creationModule, signingModule, deliveryModule, remindersModule, partnerviewModule, usageModule, reportsModule, integrationsModule, entitlementsModule, demosModule, releasemailModule,
  adminCore, accessModule,
];

/** The modules switched on in this environment. */
export const modulesFor = (env = {}, log = console) => applySwitches(allModules, env, log);
