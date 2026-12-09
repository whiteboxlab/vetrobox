import type { Idea } from "./types";

export const MAX_TAG_LENGTH = 24;
export const MAX_TAGS_PER_IDEA = 12;

export interface TagFacet {
  tag: string;
  count: number;
}

export interface FilterIdeasOptions {
  query?: string;
  activeTag?: string | null;
}

export interface ParsedIdeaDraft {
  content: string;
  tags: string[];
}

/**
 * Normalize a single tag string:
 * - Strips leading/trailing whitespace (including full-width spaces)
 * - Strips leading `#` / `＃` prefixes and control characters
 * - Collapses internal whitespace
 * - Truncates safely by Unicode code points to MAX_TAG_LENGTH
 */
export function normalizeTag(raw: string): string | null {
  if (typeof raw !== "string") return null;
  // Remove ASCII control chars & zero-width spaces
  const stripped = raw
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, "")
    .replace(/\u3000/g, " ")
    .trim()
    .replace(/^[#＃]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!stripped) return null;

  const chars = Array.from(stripped);
  const clipped =
    chars.length > MAX_TAG_LENGTH ? chars.slice(0, MAX_TAG_LENGTH).join("").trim() : stripped;

  return clipped || null;
}

/**
 * Parse a tag input string (comma/semicolon/whitespace separated) or string array
 * into a deduplicated (case-insensitive, preserving first-seen casing) list of normalized tags.
 */
export function parseTagsInput(
  input: string | readonly string[],
  maxTags = MAX_TAGS_PER_IDEA,
): string[] {
  const rawTokens = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[,，;；\r\n\t\s\u3000]+/)
      : [];

  const seen = new Set<string>();
  const out: string[] = [];

  for (const token of rawTokens) {
    const clean = normalizeTag(token);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxTags) break;
  }

  return out;
}

/**
 * Merge additional tags into an existing tag list with case-insensitive deduplication.
 */
export function addTagsToList(
  existing: readonly string[],
  rawInput: string | readonly string[],
  maxTags = MAX_TAGS_PER_IDEA,
): string[] {
  const base = parseTagsInput(existing, maxTags);
  const incoming = parseTagsInput(rawInput, maxTags);
  const seen = new Set(base.map((t) => t.toLowerCase()));
  const out = [...base];

  for (const tag of incoming) {
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    if (out.length >= maxTags) break;
    seen.add(key);
    out.push(tag);
  }

  return out;
}

/**
 * Remove a tag from a tag list (case-insensitive, ignoring `#` prefix).
 */
export function removeTagFromList(existing: readonly string[], target: string): string[] {
  const normalized = normalizeTag(target);
  if (!normalized) return [...existing];
  const targetKey = normalized.toLowerCase();
  return existing.filter((t) => {
    const norm = normalizeTag(t);
    return norm ? norm.toLowerCase() !== targetKey : false;
  });
}

/**
 * Extract inline `#tag` tokens from a free-text draft while preserving URLs (e.g. `https://a.b#frag`)
 * and inline words like `C#`. Only `#token` preceded by start-of-string or whitespace is extracted.
 * If stripping inline tags would leave the content empty, the original trimmed content is kept.
 */
export function extractInlineTags(raw: string): ParsedIdeaDraft {
  const trimmed = raw.trim();
  if (!trimmed) return { content: "", tags: [] };

  const extracted: string[] = [];
  const cleaned = trimmed
    .replace(/(^|[\s\u3000]+)[#＃]([^\s\u3000#＃,，;；]+)/g, (_match, prefix: string, body: string) => {
      const tag = normalizeTag(body);
      if (tag) {
        extracted.push(tag);
        return prefix ? " " : "";
      }
      return _match;
    })
    .replace(/\s+/g, " ")
    .trim();

  const tags = parseTagsInput(extracted);
  return {
    content: cleaned || trimmed,
    tags,
  };
}

/**
 * Deterministic sort for ideas:
 * 1. Pinned first
 * 2. Newer created_at first
 * 3. Newer updated_at first
 * 4. Lexicographic id ascending (stable deterministic tiebreaker)
 */
export function sortIdeas(ideas: readonly Idea[]): Idea[] {
  return [...ideas].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;

    const createdDiff = b.created_at - a.created_at;
    if (createdDiff !== 0) return createdDiff;

    const updatedDiff = b.updated_at - a.updated_at;
    if (updatedDiff !== 0) return updatedDiff;

    return a.id.localeCompare(b.id);
  });
}

/**
 * Aggregate tag facets across active (non-deleted) ideas.
 * Case-insensitive grouping preserving first-seen display casing; sorted by count desc, then name asc.
 */
export function collectTagFacets(ideas: readonly Idea[]): TagFacet[] {
  const map = new Map<string, TagFacet>();

  for (const idea of ideas) {
    if (idea.deleted_at) continue;
    // Deduplicate tags within the same idea so a single idea never double-counts a facet
    const seenInIdea = new Set<string>();
    for (const raw of idea.tags ?? []) {
      const clean = normalizeTag(raw);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenInIdea.has(key)) continue;
      seenInIdea.add(key);

      const entry = map.get(key);
      if (entry) {
        entry.count += 1;
      } else {
        map.set(key, { tag: clean, count: 1 });
      }
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"),
  );
}

/**
 * Filter and sort ideas by active tag and literal search query.
 * - Excludes soft-deleted ideas
 * - Active tag matches case-insensitively (ignoring `#` prefix)
 * - Search splits by whitespace (AND semantics); each token does safe literal substring matching
 *   against content or tags (never throws on regex metacharacters)
 */
export function filterIdeas(
  ideas: readonly Idea[],
  options: FilterIdeasOptions = {},
): Idea[] {
  const activeTagNorm = options.activeTag ? normalizeTag(options.activeTag)?.toLowerCase() ?? null : null;
  const rawQuery = (options.query ?? "").replace(/\u3000/g, " ").trim();
  const queryTokens = rawQuery
    ? rawQuery
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
    : [];

  const matched = ideas.filter((idea) => {
    if (idea.deleted_at) return false;

    const normalizedTags = (idea.tags ?? [])
      .map((t) => normalizeTag(t)?.toLowerCase())
      .filter((t): t is string => Boolean(t));

    if (activeTagNorm && !normalizedTags.includes(activeTagNorm)) {
      return false;
    }

    if (queryTokens.length === 0) return true;

    const contentLower = (idea.content ?? "").toLowerCase();
    return queryTokens.every((token) => {
      if (contentLower.includes(token)) return true;
      const tagToken = token.replace(/^[#＃]+/, "");
      if (!tagToken) return false;
      return normalizedTags.some((t) => t.includes(tagToken));
    });
  });

  return sortIdeas(matched);
}
