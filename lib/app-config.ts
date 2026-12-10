// Deployment settings that more than one module needs, read in one place.
//
// Each is an environment variable with this deployment's own value as the
// fallback, so a fresh copy of the CRM points at its own domain and inbox from
// .env alone (see .env.example) instead of a search-and-replace through the
// codebase. The links in every email, the calendar feed and the portal all
// build on APP_URL, so it must be the public origin the app is served from.

/** Public origin of this app, without a trailing slash. */
export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://dashboard.tuimedia.nz').replace(/\/+$/, '')

/** The business inbox: admin alerts and the weekly briefing go here, and
 *  client-facing pages give it as the address to write to. Server-side only;
 *  in the browser this is always the fallback. */
export const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'hello@tuimedia.nz'
