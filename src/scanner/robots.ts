import { type Fetcher, type FetchResult, isTransient } from "./fetch";
import { SCANNER_NAME } from "./version";

/**
 * The Robots Exclusion Protocol, RFC 9309, for rules that name the scanner (spec 028): it reads a
 * host's `robots.txt` before anything else on it and requests nothing that such a rule disallows.
 * Groups for `*` do not count, which departs from the RFC; the spec has the reason. Parsing and
 * matching are pure; `readRobots` makes the one request. The file is untrusted text: a pattern is
 * never turned into a regular expression, and only its normalized form reaches the evidence.
 */

export interface Rule {
  allow: boolean;
  /** The normalized pattern; `*` and a final `$` keep their meaning. */
  pattern: string;
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;
const RESERVED = /[:/?#[\]@!$&'()*+,;=]/;

/**
 * One spelling for a path (RFC 9309 §2.2.2): unreserved characters plain, everything outside ASCII
 * and every other character that may not stand in a URI percent-encoded, hex digits in upper case.
 */
function normalize(path: string): string {
  let out = "";
  for (let i = 0; i < path.length; ) {
    const hex = path[i] === "%" ? path.slice(i + 1, i + 3) : "";
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      out += UNRESERVED.test(char) ? char : `%${hex.toUpperCase()}`;
      i += 3;
      continue;
    }
    const char = String.fromCodePoint(path.codePointAt(i) ?? 0);
    if (UNRESERVED.test(char) || RESERVED.test(char)) out += char;
    else
      for (const byte of new TextEncoder().encode(char))
        out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    i += char.length;
  }
  return out;
}

/** The part of a URL that rules are matched against. A literal `*` or `$` is written encoded. */
function pathOf(url: string): string {
  const { pathname, search } = new URL(url);
  return normalize(pathname + search)
    .replaceAll("*", "%2A")
    .replaceAll("$", "%24");
}

/** `$` is special only at the end of a pattern; anywhere else it stands for itself. */
function patternOf(value: string): string {
  const end = value.endsWith("$") ? "$" : "";
  const body = end ? value.slice(0, -1) : value;
  return normalize(body).replaceAll("$", "%24") + end;
}

/**
 * Whether a pattern matches from the start of the path. One pass over the path; the guard limits
 * how long that can be (`MAX_URL`), and with it what a file full of patterns can cost.
 */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts.shift() ?? "";
  if (!path.startsWith(first)) return false;
  let at = first.length;
  const last = anchored ? parts.pop() : undefined;
  for (const part of parts) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!anchored) return true;
  // the last part has to be the end of the path; without any `*` the first part is all of it
  if (last === undefined) return at === path.length;
  return path.length - last.length >= at && path.endsWith(last);
}

/**
 * The rules for one product token: those of every group that names it, merged (§2.2.1). A group for
 * `*` names nobody. Lines that cannot be parsed and records of other kinds, such as `Sitemap`, are
 * skipped and end no group.
 */
export function parseRobots(text: string, token: string = SCANNER_NAME): Rule[] {
  const rules: Rule[] = [];
  let named = false;
  let agentLines = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.split("#", 1)[0] ?? "";
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      // consecutive lines name one group; the first one after a rule starts the next
      if (!agentLines) named = false;
      agentLines = true;
      if (value.match(/^[A-Za-z_-]+/)?.[0].toLowerCase() === token.toLowerCase()) named = true;
    } else if (key === "allow" || key === "disallow") {
      agentLines = false;
      if (named && value !== "")
        // an empty pattern matches nothing
        rules.push({ allow: key === "allow", pattern: patternOf(value) });
    }
  }
  return rules;
}

/** The `Disallow` pattern that decides against a URL; undefined when it may be requested. */
export function disallowedBy(rules: readonly Rule[], url: string): string | undefined {
  const path = pathOf(url);
  if (path === "/robots.txt") return undefined;
  let best: Rule | undefined;
  for (const rule of rules) {
    if (!matches(rule.pattern, path)) continue;
    const longer = !best || rule.pattern.length > best.pattern.length;
    if (longer || (rule.allow && rule.pattern.length === best?.pattern.length)) best = rule;
  }
  return best && !best.allow ? best.pattern : undefined;
}

/** Why a URL is not requested: the result that stands in for its answer. */
export type Refusal = Pick<FetchResult, "error" | "detail">;

/** One host's `robots.txt`, as it answered, and what follows from it. */
export interface Robots {
  answer: FetchResult;
  /** Undefined when the URL, on this host, may be requested. */
  refuse: (url: string) => Refusal | undefined;
}

const PATTERN_MAX = 60;

/** A pattern for the evidence, which has 300 characters for everything. */
function quote(pattern: string): string {
  return pattern.length > PATTERN_MAX ? `${pattern.slice(0, PATTERN_MAX - 1)}…` : pattern;
}

/** Asks one host for its `robots.txt` (§2.3). */
export async function readRobots(origin: string, fetcher: Fetcher): Promise<Robots> {
  const answer = await fetcher(`${origin}/robots.txt`, "robots");
  if (isTransient(answer)) {
    // a rule that names the scanner may be there, so nothing is requested until the file can be
    // read (§2.3.1.4); the failure keeps its own error, so the cells count as unreached
    const refusal: Refusal = {
      error: answer.error,
      detail: `robots.txt: ${answer.detail ?? answer.error ?? "no answer"}`,
    };
    return { answer, refuse: () => refusal };
  }
  // any other answer without a file names nobody
  const rules = parseRobots(answer.text ?? "");
  return {
    answer,
    refuse: (url) => {
      const pattern = disallowedBy(rules, url);
      return pattern === undefined
        ? undefined
        : {
            error: "robots",
            detail: `robots.txt: "Disallow: ${quote(pattern)}" for ${SCANNER_NAME}`,
          };
    },
  };
}
