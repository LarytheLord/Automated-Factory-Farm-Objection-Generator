// Run with: npm test  (node's built-in runner, no extra dependencies)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, rel), "utf8");

const { PERMIT_COUNTRIES } = await import("./countries.ts");
const { defaultEmailSubject, templateFallbackNote } = await import("./letterText.ts");

test("country list matches the names the backend data and legal frameworks use", () => {
  const sources = JSON.parse(read("../../../backend/data/permit-sources.json"));
  const list = Array.isArray(sources) ? sources : sources.sources || [];
  const dataCountries = new Set(
    list.map((s) => s.country).filter((c) => c && c !== "Multi-country" && c !== "COUNTRY" && c !== "country")
  );
  assert.ok(dataCountries.size >= 5, "expected countries in permit-sources.json");
  for (const c of dataCountries) {
    assert.ok(PERMIT_COUNTRIES.includes(c), `missing ${c}`);
  }
  assert.ok(PERMIT_COUNTRIES.includes("Ireland"));
  for (const bad of ["USA", "UK"]) assert.ok(!PERMIT_COUNTRIES.includes(bad), `${bad} splits the filter`);
});

test("submit-permit page uses the shared list, no hardcoded country options", () => {
  const page = read("../app/submit-permit/page.tsx");
  assert.match(page, /PERMIT_COUNTRIES/);
  assert.doesNotMatch(page, /<option value="(USA|UK|India|Canada|Australia)"/);
});

test("email subject follows the letter type", () => {
  assert.equal(defaultEmailSubject("objection", "Farm X"), "Objection to permit: Farm X");
  assert.equal(defaultEmailSubject("support", "Farm X"), "Support for permit: Farm X");
  assert.equal(defaultEmailSubject("support", ""), "Support for permit: Permit Concern");
  assert.equal(defaultEmailSubject("objection", undefined), "Objection to permit: Permit Concern");
});

test("fallback note is shown only when the template was used", () => {
  assert.equal(templateFallbackNote(false), null);
  assert.equal(templateFallbackNote(undefined), null);
  assert.match(templateFallbackNote(true), /standard template/i);
  assert.match(templateFallbackNote(true), /personalise/i);
});

test("home page wires provenance.fallbackUsed and no longer hardcodes the objection subject", () => {
  const page = read("../app/page.tsx");
  assert.match(page, /provenance\?\.fallbackUsed/);
  assert.match(page, /templateFallbackNote/);
  assert.doesNotMatch(page, /`Objection to permit:/);
});
