// People of the portal. With single sign-on (always on in production) people come from oneofficeautomation.com with a
// grant for the licenses portal; Admin gives the admin role, Member the member role. Finer roles stay inside the portal.
import { createAccountsModule } from '@ooa-portals/portal-core/modules/accounts.mjs';

export const accountsModule = {
  ...createAccountsModule({
    approval: true,
    audience: 'member',
    roles: ['member'],
    askCompany: true,
    setupNext: 'Next: check the modules under Setup, and give people their roles under People.',
    signupIntro: () => 'Accounts come from oneofficeautomation.com.',
  }),
  core: true,
};
