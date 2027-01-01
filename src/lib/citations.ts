import type { Citation, RevisionRef } from "../schema";
import type { Dataset } from "./data";

export interface ResolvedCitation {
  specId: string;
  specName: string;
  revisionId: string;
  revisionDate: string;
  url: string;
  section?: string;
}

/** Resolves a revision reference to its document, or throws so the build fails on a dangling ref. */
export function resolveRevision(data: Dataset, ref: RevisionRef): ResolvedCitation {
  const spec = data.specs.find((s) => s.id === ref.spec);
  const revision = spec?.revisions.find((r) => r.id === ref.revision);
  if (!spec || !revision) {
    throw new Error(`dangling citation: revision "${ref.revision}" of spec "${ref.spec}"`);
  }
  return {
    specId: spec.id,
    specName: spec.name,
    revisionId: revision.id,
    revisionDate: revision.date,
    url: revision.url,
  };
}

/** The page a section names first: `Caching` in `Caching › Cacheable Results`. */
const pageOf = (section: string) => section.split(" › ")[0] ?? section;

/**
 * Resolves a citation (a feature's per-revision entry, or a scenario step's) with its section. Where
 * the revision is spread over several pages (023), the address is that of the page cited.
 */
export function resolveCitation(data: Dataset, entry: Citation): ResolvedCitation {
  const document = resolveRevision(data, entry);
  const pages = data.specs
    .find((s) => s.id === entry.spec)
    ?.revisions.find((r) => r.id === entry.revision)?.pages;
  const url = pages ? pages[pageOf(entry.section)] : document.url;
  if (!url) throw new Error(`dangling citation: ${citationProblem(data, entry)}`);
  return { ...document, url, section: entry.section };
}

/** What is wrong with a citation, in the validator's words, or undefined when it resolves. */
export function citationProblem(data: Pick<Dataset, "specs">, entry: Citation): string | undefined {
  const revision = data.specs
    .find((s) => s.id === entry.spec)
    ?.revisions.find((r) => r.id === entry.revision);
  if (!revision) return `revision "${entry.spec}@${entry.revision}" does not exist`;
  const page = pageOf(entry.section);
  if (revision.pages && !Object.hasOwn(revision.pages, page))
    return `"${entry.spec}@${entry.revision}" has no page "${page}" (it has ${Object.keys(revision.pages).join(", ")})`;
  return undefined;
}
