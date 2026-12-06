// Run with: npm test  (node's built-in runner; works on Node 20 and 22+)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PERMIT_COUNTRIES } from "./countries.mjs";
import { defaultEmailSubject, templateFallbackNote, resolveEmailSubject } from "./letterText.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function backendSourceCountries() {
  const file = path.join(here, "../../../backend/data/permit-sources.json");
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  // Tolerate either a bare array or an object wrapping the array.
  const list = Array.isArray(parsed)
    ? parsed
    : Object.values(parsed).find((v) => Array.isArray(v)) || [];
  const skip = new Set(["Multi-country", "COUNTRY", "country"]);
  return new Set(list.map((s) => s && s.country).filter((c) => typeof c === "string" && c && !skip.has(c)));
}

test("country list covers every country used by the backend sources, with their names", () => {
  assert.ok(existsSync(path.join(here, "../../../backend/data/permit-sources.json")));
  const data = backendSourceCountries();
  assert.ok(data.size >= 5, "expected countries in permit-sources.json");
  for (const c of data) assert.ok(PERMIT_COUNTRIES.includes(c), `missing ${c}`);
  assert.ok(PERMIT_COUNTRIES.includes("Ireland"));
});

test("country list has no short names that would split the country filter", () => {
  for (const bad of ["USA", "UK", "US"]) assert.ok(!PERMIT_COUNTRIES.includes(bad), `${bad} splits the filter`);
  assert.equal(new Set(PERMIT_COUNTRIES).size, PERMIT_COUNTRIES.length, "duplicate entries");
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
  assert.equal(templateFallbackNote(null), null);
  assert.match(templateFallbackNote(true), /standard template/i);
  assert.match(templateFallbackNote(true), /personalise/i);
});

test("resolveEmailSubject: an untouched default follows the new letter type", () => {
  const previousDefault = defaultEmailSubject("objection", "Farm X");
  const nextDefault = defaultEmailSubject("support", "Farm X");
  assert.equal(resolveEmailSubject({ current: previousDefault, previousDefault, nextDefault }), nextDefault);
  assert.equal(resolveEmailSubject({ current: "", previousDefault, nextDefault }), nextDefault);
});

test("resolveEmailSubject: a subject the user typed survives a new generation", () => {
  const previousDefault = defaultEmailSubject("objection", "Farm X");
  const nextDefault = defaultEmailSubject("support", "Farm X");
  const typed = "Concerns about Farm X, ref 123";
  assert.equal(resolveEmailSubject({ current: typed, previousDefault, nextDefault }), typed);
  // Same type regenerated: default unchanged, typed subject still kept.
  assert.equal(resolveEmailSubject({ current: typed, previousDefault, nextDefault: previousDefault }), typed);
});

test("resolveEmailSubject: a different permit starts from its own default, even over a typed subject", () => {
  const previousDefault = defaultEmailSubject("objection", "Farm X");
  const nextDefault = defaultEmailSubject("objection", "Farm Y");
  assert.equal(
    resolveEmailSubject({ current: "my own subject", previousDefault, nextDefault, permitChanged: true }),
    nextDefault
  );
});
