/**
 * Country names for permit submission. These must match the names the
 * backend uses (backend/data/permit-sources.json and the keys in
 * getCountryLegalFramework in backend/server.js), otherwise a submitted
 * permit lands in a separate bucket in the country filter.
 */
export const PERMIT_COUNTRIES = [
  "India",
  "United States",
  "United Kingdom",
  "Ireland",
  "Australia",
  "Canada",
] as const;

export type PermitCountry = (typeof PERMIT_COUNTRIES)[number];
