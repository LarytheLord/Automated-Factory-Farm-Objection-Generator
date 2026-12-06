/**
 * Country names for permit submission. These must match the names the
 * backend uses (backend/data/permit-sources.json and the keys in
 * getCountryLegalFramework in backend/server.js), otherwise a submitted
 * permit lands in a separate bucket in the country filter.
 *
 * Plain .mjs with JSDoc so `node --test` can load it on any Node version
 * without a TypeScript loader; the TS pages import it as-is.
 */
export const PERMIT_COUNTRIES = /** @type {const} */ ([
  "India",
  "United States",
  "United Kingdom",
  "Ireland",
  "Australia",
  "Canada",
  "Indonesia",
]);
