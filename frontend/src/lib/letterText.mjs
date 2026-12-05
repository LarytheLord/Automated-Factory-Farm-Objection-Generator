/** @typedef {"objection" | "support"} LetterType */

const FALLBACK_TITLE = "Permit Concern";

/**
 * Default email subject for a letter, following the letter type.
 * @param {LetterType} letterType
 * @param {string | null | undefined} [projectTitle]
 * @returns {string}
 */
export function defaultEmailSubject(letterType, projectTitle) {
  const prefix = letterType === "support" ? "Support for permit" : "Objection to permit";
  const title = (projectTitle || "").trim() || FALLBACK_TITLE;
  return `${prefix}: ${title}`;
}

/**
 * Note shown next to a letter when the backend used the built-in template
 * instead of the AI model (provenance.fallbackUsed). Null when no note is needed.
 * @param {boolean | null | undefined} [fallbackUsed]
 * @returns {string | null}
 */
export function templateFallbackNote(fallbackUsed) {
  if (!fallbackUsed) return null;
  return "Generated from the standard template, not by the AI model. Review and personalise before sending.";
}

/**
 * Decide what the email subject field should hold after the default changed.
 * A subject the user typed is kept; an empty or untouched one follows the new default.
 * A different permit always starts from its own default.
 * @param {{ current: string, previousDefault: string, nextDefault: string, permitChanged?: boolean }} args
 * @returns {string}
 */
export function resolveEmailSubject({ current, previousDefault, nextDefault, permitChanged = false }) {
  if (permitChanged) return nextDefault;
  if (current.trim() === "" || current === previousDefault) return nextDefault;
  return current;
}
