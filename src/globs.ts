// Can two file globs match the same path? Exact for the glob subset we accept:
// "/"-separated segments, "**" (zero or more whole segments), "*" (any run of characters inside
// one segment), "?" (one character), and "{a,b}" alternatives (expanded first). Character classes
// ("[abc]") are not supported and are reported as an error by the validator.

const MAX_EXPANSIONS = 64;

/** Expand "{a,b}" alternatives. Nested braces work; the result is capped to keep the check cheap. */
export function expandBraces(glob: string): string[] {
  const open = glob.indexOf("{");
  if (open < 0) return [glob];
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < glob.length; i++) {
    const c = glob[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) { close = i; break; }
    } else if (c === "," && depth === 1) commas.push(i);
  }
  if (close < 0) return [glob]; // unbalanced: treat "{" as a literal
  const head = glob.slice(0, open);
  const tail = glob.slice(close + 1);
  const bounds = [open, ...commas, close];
  const out: string[] = [];
  for (let k = 0; k < bounds.length - 1; k++) {
    const alt = glob.slice(bounds[k] + 1, bounds[k + 1]);
    for (const e of expandBraces(head + alt + tail)) {
      out.push(e);
      if (out.length >= MAX_EXPANSIONS) return out;
    }
  }
  return out;
}

/** Normalise: forward slashes, no leading "./" or "/", no empty segments. */
export function normaliseGlob(glob: string): string {
  return glob.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "");
}

export function isSupportedGlob(glob: string): boolean {
  return !/[[\]]/.test(glob) && normaliseGlob(glob).length > 0;
}

/** Do two single-segment patterns ("*.ts", "route?.ts") share a matching string? */
function segmentsIntersect(a: string, b: string): boolean {
  const memo = new Map<number, boolean>();
  const w = b.length + 1;
  const go = (i: number, j: number): boolean => {
    if (i === a.length && j === b.length) return true;
    const key = i * w + j;
    const seen = memo.get(key);
    if (seen !== undefined) return seen;
    let r = false;
    const ca = a[i];
    const cb = b[j];
    if (ca === "*" && go(i + 1, j)) r = true; // a's star matches nothing
    else if (cb === "*" && go(i, j + 1)) r = true; // b's star matches nothing
    else if (i < a.length && j < b.length) {
      if (ca === "*" && cb !== "*") r = go(i, j + 1); // a's star absorbs b's character
      else if (cb === "*" && ca !== "*") r = go(i + 1, j); // b's star absorbs a's character
      else if (ca === "*" && cb === "*") r = go(i + 1, j) || go(i, j + 1);
      else r = (ca === cb || ca === "?" || cb === "?") && go(i + 1, j + 1);
    }
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

/** Same search one level up: tokens are path segments and "**" plays the part of "*". */
function pathsIntersect(a: string[], b: string[]): boolean {
  const memo = new Map<number, boolean>();
  const w = b.length + 1;
  const go = (i: number, j: number): boolean => {
    if (i === a.length && j === b.length) return true;
    const key = i * w + j;
    const seen = memo.get(key);
    if (seen !== undefined) return seen;
    let r = false;
    const sa = a[i];
    const sb = b[j];
    if (sa === "**" && go(i + 1, j)) r = true;
    else if (sb === "**" && go(i, j + 1)) r = true;
    else if (i < a.length && j < b.length) {
      if (sa === "**" && sb !== "**") r = go(i, j + 1);
      else if (sb === "**" && sa !== "**") r = go(i + 1, j);
      else if (sa === "**" && sb === "**") r = go(i + 1, j) || go(i, j + 1);
      else r = segmentsIntersect(sa, sb) && go(i + 1, j + 1);
    }
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

/** True when some file path matches both globs. */
export function globsOverlap(a: string, b: string): boolean {
  for (const x of expandBraces(normaliseGlob(a))) {
    for (const y of expandBraces(normaliseGlob(b))) {
      if (pathsIntersect(x.split("/"), y.split("/"))) return true;
    }
  }
  return false;
}

/** Does one concrete path match a glob? Used for the "stayed in my files" delivery check. */
export function globMatches(glob: string, path: string): boolean {
  return globsOverlap(glob, path.replace(/[*?{}]/g, "_"));
}
