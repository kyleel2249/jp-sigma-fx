export const MAX_TEXT = 1000, MAX_TAGS = 5;
export interface JournalInput { notes: string; lessons: string; rating: number | null; tags: string[] }
export type JournalCheck = { ok: true; value: JournalInput } | { ok: false; reason: string };

/** Validates and normalises a journal entry from the client. Text is trimmed and length-limited; tags are lower-cased and de-duplicated. */
export function validateJournal(body: unknown): JournalCheck {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "Body must be an object." };
  const b = body as Record<string, unknown>;
  const text = (v: unknown): string | null => {
    if (v === undefined || v === null) return "";
    return typeof v === "string" && v.trim().length <= MAX_TEXT ? v.trim() : null;
  };
  const notes = text(b.notes), lessons = text(b.lessons);
  if (notes === null) return { ok: false, reason: "Notes must be text up to " + MAX_TEXT + " characters." };
  if (lessons === null) return { ok: false, reason: "Lessons must be text up to " + MAX_TEXT + " characters." };
  let rating: number | null = null;
  if (b.rating !== undefined && b.rating !== null) {
    if (typeof b.rating !== "number" || !Number.isInteger(b.rating) || b.rating < 1 || b.rating > 5) return { ok: false, reason: "Rating must be a whole number from 1 to 5." };
    rating = b.rating;
  }
  let tags: string[] = [];
  if (b.tags !== undefined && b.tags !== null) {
    if (!Array.isArray(b.tags) || b.tags.length > MAX_TAGS || !b.tags.every((t) => typeof t === "string" && /^[A-Za-z0-9 _-]{1,20}$/.test(t.trim()))) {
      return { ok: false, reason: "Use up to " + MAX_TAGS + " tags of letters, numbers, spaces, - or _ (max 20 characters)." };
    }
    tags = [...new Set((b.tags as string[]).map((t) => t.trim().toLowerCase()))];
  }
  return { ok: true, value: { notes, lessons, rating, tags } };
}
export const tagsToColumn = (tags: string[]): string => tags.join(",");
export const tagsFromColumn = (col: string | null): string[] => (col ? col.split(",").filter(Boolean) : []);
