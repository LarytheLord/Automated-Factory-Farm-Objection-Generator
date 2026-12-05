export type LetterType = "objection" | "support";

const FALLBACK_TITLE = "Permit Concern";

/** Default email subject for a letter, following the letter type. */
export function defaultEmailSubject(letterType: LetterType, projectTitle?: string | null): string {
  const prefix = letterType === "support" ? "Support for permit" : "Objection to permit";
  const title = (projectTitle || "").trim() || FALLBACK_TITLE;
  return `${prefix}: ${title}`;
}

/**
 * Note shown next to a letter when the backend used the built-in template
 * instead of the AI model (provenance.fallbackUsed). Null when no note is needed.
 */
export function templateFallbackNote(fallbackUsed?: boolean | null): string | null {
  if (!fallbackUsed) return null;
  return "Generated from the standard template, not by the AI model. Review and personalise before sending.";
}
