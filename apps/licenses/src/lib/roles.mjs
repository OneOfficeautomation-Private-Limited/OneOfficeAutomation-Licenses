// The portal's built-in roles (plan 6.1). Each module adds its grants to them; every module names them, so a role
// exists whatever modules are switched on. `shared` is the shared role (packages/portal-frame/roles.mjs) each one is. `admin` (from the Admin grant on .com) is named by the core.
export const R = {
  licence_manager: { code: 'licence_manager', shared: 'staff', name: 'Licence manager', audience: 'staff', description: 'Approves requests, uploads and marks licences, manages customers and signing.' },
  licence_support: { code: 'licence_support', shared: 'staff', name: 'Licence support', audience: 'staff', description: 'Reads customers, licences and requests; comments.' },
  licence_finance: { code: 'licence_finance', shared: 'staff', name: 'Licence finance', audience: 'staff', description: 'Reads everything and exports lists and reports.' },
  member: { code: 'member', shared: 'member', name: 'Member', audience: 'member', description: 'Customer contacts and partner people: see their own customers, licences and requests.' },
};
