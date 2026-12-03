// Deterministic JSON and hashing, so a seed can be recomputed anywhere (browser, Node, Deno)
// without a crypto dependency. The hash is not for security: it only has to be the same for
// everyone and impossible to steer after the plan and close time are published.

/** JSON with object keys sorted at every level. Arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

/** cyrb53: a fast 53-bit string hash (public domain, bryc). */
export function hash53(text: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** 128-bit hex digest built from four seeded cyrb53 runs. */
export function digest(text: string): string {
  return [1, 2, 3, 4].map((s) => hash53(text, s).toString(16).padStart(14, "0")).join("").slice(0, 32);
}

/**
 * The seed for an assignment round: the digest of the approved plan plus the moment the
 * preference window closes (ISO 8601). Publish it when the window opens.
 */
export function seedFor(plan: unknown, closesAt: string): string {
  const iso = new Date(closesAt).toISOString();
  return digest(canonicalJson(plan) + "|" + iso);
}
