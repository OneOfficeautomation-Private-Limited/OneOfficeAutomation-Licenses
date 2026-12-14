// Settings from the environment (on the server: /srv/portals/licenses/shared/licenses.env, read with node --env-file).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ssoConfigFromEnv } from '@ooa-portals/portal-core/modules/sso.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** ONEOFFICEAUTOMATION's public key (the product's License.VENDOR_PUBLIC_KEY). */
export const VENDOR_PUBLIC_KEY = 'MCowBQYDK2VwAyEA5izC9CueL5Ke+I+88gmudgf4fs1wlxELhf9qRZ7J+uI=';

export function configFromEnv(env = process.env) {
  const baseUrl = (env.LICENSES_BASE_URL ?? 'http://localhost:3104').replace(/\/$/, '');
  const dataDir = path.resolve(env.LICENSES_DATA_DIR ?? path.join(here, '../data'));
  return {
    site: {
      id: 'licenses', name: 'ONEOFFICEAUTOMATION licences', label: 'Licences', cookie: 'ooa_licenses', css: 'licenses.css', audiences: [['staff', 'Staff'], ['member', 'Members']],
      pitch: {
        title: 'The licence portal',
        text: 'For customers, partners and the licence team: every licence, request and renewal in one place.',
        points: ['See your licences, seats and expiry dates', 'Ask for a renewal or more seats', 'Download signed licence files with their checksum'],
      },
    },
    publicDir: path.join(here, '../public'),
    port: Number(env.LICENSES_PORT ?? 3104),
    host: env.LICENSES_HOST ?? '127.0.0.1',
    baseUrl,
    secureCookies: baseUrl.startsWith('https://'),
    dataDir,
    db: env.DB_DIALECT === 'mysql'
      ? { dialect: 'mysql', host: env.DB_HOST ?? '127.0.0.1', port: Number(env.DB_PORT ?? 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME ?? 'ooa_licenses' }
      : { dialect: 'sqlite', file: env.SQLITE_FILE ?? path.join(dataDir, 'licenses.sqlite') },
    smtpUrl: env.SMTP_URL || null,
    mailFrom: env.MAIL_FROM ?? 'ONEOFFICEAUTOMATION licenses <licenses@oneofficeautomation.com>',
    setupToken: env.LICENSES_SETUP_TOKEN && env.LICENSES_SETUP_TOKEN.length >= 24 ? env.LICENSES_SETUP_TOKEN : null,
    oauth: {},
    sso: ssoConfigFromEnv(env, 'licenses'),
    vendorPublicKey: env.VENDOR_PUBLIC_KEY || VENDOR_PUBLIC_KEY,
    // keys for the links between the portals and .com (plan section 7): NAME -> key, from SERVICE_KEY_<NAME>
    serviceKeys: Object.fromEntries(Object.entries(env).filter(([k, v]) => k.startsWith('SERVICE_KEY_') && String(v).length >= 32).map(([k, v]) => [k.slice(12).toLowerCase(), String(v)])),
    // where the other services are (plan section 7)
    links: { com: env.COM_URL || 'https://oneofficeautomation.com', partners: env.PARTNERS_URL || 'https://partners.oneofficeautomation.com', licenses: env.LICENSES_URL || 'https://licenses.oneofficeautomation.com', downloads: env.DOWNLOADS_URL || 'https://downloads.oneofficeautomation.com' },
    env,
  };
}
