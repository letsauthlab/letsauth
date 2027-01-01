import type { Fact, Surface, SurfaceDocument } from "../schema";

/**
 * The answers to the facts (spec 022), worked out from what a server declared. An answer is not a
 * status: most of these fields are optional and no specification says that a server should have them.
 * A missing field is "not stated", with what the standard assumes then, where it assumes something.
 */

export type FactAnswer = "yes" | "no" | "not-stated" | "not-read";

/**
 * How the page words an answer. Nothing behind a field was tested, so a field is "declared", never
 * "yes"; a document is another matter, because the scan looked for it itself.
 */
export function answerLabel(fact: Pick<Fact, "fields">, answer: FactAnswer): string {
  if (answer === "not-stated") return "Not stated";
  if (answer === "not-read") return "Not read";
  if (fact.fields.length === 0) return answer === "yes" ? "Found" : "Not found";
  return answer === "yes" ? "Declared" : "Declared as not offered";
}

export interface FactReading {
  answer: FactAnswer;
  /** What the answer rests on, in one or two short sentences. */
  note: string;
  /** Addresses the fields name, for the page to link. */
  links?: { label: string; url: string }[];
}

type Declared<K extends SurfaceDocument["kind"]> = NonNullable<
  Extract<SurfaceDocument, { kind: K }>["declares"]
>;
type AuthorizationServer = Declared<"authorization-server">;
type ProtectedResource = Declared<"protected-resource">;

const list = (values: readonly string[]) => (values.length > 0 ? values.join(", ") : "none");

const ID_JAG = "urn:ietf:params:oauth:grant-profile:id-jag";

/** One reader per fact in `data/facts.yaml`; a test holds the two together. */
export const READERS: Record<string, (declares: never) => FactReading> = {
  "public-clients": ({ token_endpoint_auth_methods_supported: methods }: AuthorizationServer) =>
    methods
      ? {
          answer: methods.includes("none") ? "yes" : "no",
          note: `Ways to authenticate a client: ${list(methods)}.`,
        }
      : {
          answer: "not-stated",
          note: "The standard then assumes client_secret_basic, which needs a secret.",
        },
  "refresh-tokens": ({ grant_types_supported: grants }: AuthorizationServer) =>
    grants
      ? {
          answer: grants.includes("refresh_token") ? "yes" : "no",
          note: `Grants: ${list(grants)}.`,
        }
      : {
          answer: "not-stated",
          note: "The standard then assumes authorization_code and implicit, without refresh_token.",
        },
  revocation: ({ revocation_endpoint: endpoint }: AuthorizationServer) =>
    endpoint
      ? { answer: "yes", note: `Endpoint: ${endpoint}` }
      : { answer: "not-stated", note: "The metadata names no revocation endpoint." },
  "client-credentials": (as: AuthorizationServer) => {
    const grants = as.grant_types_supported;
    if (!grants) return { answer: "not-stated", note: "The metadata lists no grants." };
    if (!grants.includes("client_credentials"))
      return { answer: "no", note: "client_credentials is not among the grants." };
    // what MCP's extension asks of the metadata beyond the grant itself
    const methods = as.token_endpoint_auth_methods_supported ?? [];
    const missing =
      !methods.includes("private_key_jwt") && !methods.includes("client_secret_basic")
        ? "token_endpoint_auth_methods_supported with private_key_jwt or client_secret_basic"
        : methods.includes("private_key_jwt") &&
            !as.token_endpoint_auth_signing_alg_values_supported?.length
          ? "token_endpoint_auth_signing_alg_values_supported"
          : undefined;
    return {
      answer: "yes",
      note: missing
        ? `The grant is listed. The MCP extension for it also asks for ${missing}.`
        : "The grant is listed, with the metadata that the MCP extension for it asks for.",
    };
  },
  "enterprise-managed": ({ authorization_grant_profiles_supported: p }: AuthorizationServer) =>
    p
      ? { answer: p.includes(ID_JAG) ? "yes" : "no", note: `Grant profiles: ${list(p)}.` }
      : { answer: "not-stated", note: "The metadata lists no grant profiles." },
  "dpop-issued": ({ dpop_signing_alg_values_supported: algs }: AuthorizationServer) =>
    algs
      ? { answer: algs.length > 0 ? "yes" : "no", note: `DPoP algorithms: ${list(algs)}.` }
      : { answer: "not-stated", note: "The metadata lists no DPoP algorithms." },
  "dpop-accepted": (prm: ProtectedResource) => {
    const algs = prm.dpop_signing_alg_values_supported;
    if (prm.dpop_bound_access_tokens_required)
      return {
        answer: "yes",
        note: `The metadata says that every token must be bound.${algs ? ` DPoP algorithms: ${list(algs)}.` : ""}`,
      };
    if (!algs) return { answer: "not-stated", note: "The metadata lists no DPoP algorithms." };
    return algs.length > 0
      ? { answer: "yes", note: `The metadata does not require it. DPoP algorithms: ${list(algs)}.` }
      : { answer: "no", note: "The list of DPoP algorithms is empty." };
  },
  "token-in-query": ({ bearer_methods_supported: methods }: ProtectedResource) =>
    methods
      ? {
          answer: methods.includes("query") ? "yes" : "no",
          note: `Ways to send a token: ${list(methods)}.`,
        }
      : { answer: "not-stated", note: "The metadata does not say how to send a token." },
  links: (prm: ProtectedResource) => {
    const links = [
      { label: "documentation", url: prm.resource_documentation },
      { label: "policy on the use of data", url: prm.resource_policy_uri },
      { label: "terms of service", url: prm.resource_tos_uri },
    ].filter((l): l is { label: string; url: string } => l.url !== undefined);
    return links.length > 0
      ? { answer: "yes", note: "", links }
      : { answer: "not-stated", note: "The metadata links to none of them." };
  },
  "server-card": (card: Declared<"server-card">) => ({
    answer: "yes",
    note: card.supportedProtocolVersions
      ? `For MCP revisions ${list(card.supportedProtocolVersions)}.`
      : "It names no MCP revisions.",
  }),
  "ai-catalog": ({ serverCards: n }: Declared<"ai-catalog">) => ({
    answer: "yes",
    note: n === undefined ? "" : `It lists ${n} MCP ${n === 1 ? "server" : "servers"}.`,
  }),
};

/** An answer that says the document is not there: a definite HTTP answer, not a failure on the way. */
const isAbsent = (answer: string) => /^HTTP (2\d\d|4(?!08|25|29)\d\d)\b/.test(answer);

/** The answer to one fact from the document it is read from. */
export function readFact(fact: Fact, doc: SurfaceDocument): FactReading {
  const reader = READERS[fact.id] as ((declares: unknown) => FactReading) | undefined;
  if (!reader) throw new Error(`no reader for the fact "${fact.id}"`);
  if (!doc.declares)
    return fact.fields.length === 0 && isAbsent(doc.answer)
      ? { answer: "no", note: `Not published at its address: ${doc.answer}.` }
      : { answer: "not-read", note: `${doc.answer}.` };
  const malformed = fact.fields.filter((f) => doc.malformed?.includes(f));
  if (malformed.length > 0)
    return {
      answer: "not-read",
      note: `${malformed.join(", ")} is not in the form the standard gives it.`,
    };
  return reader(doc.declares);
}

export interface FactRow extends FactReading {
  fact: Fact;
  /** Where the answer was read, or looked for. */
  url: string;
}

/** What one party declares: the MCP server, or one of its authorization servers. */
export interface FactGroup {
  /** The issuer, for an authorization server. */
  issuer?: string;
  /** Set instead of rows when the document they would be read from was not found. */
  missing?: { url: string; answer: string };
  rows: FactRow[];
}

/**
 * The facts of a record by party, the MCP server first, then each authorization server in the order
 * the server names them. A metadata document that was not found gives one line, not a row per fact.
 */
export function factGroups(facts: readonly Fact[], record: Surface): FactGroup[] {
  const rowsOf = (doc: SurfaceDocument): FactRow[] =>
    facts
      .filter((f) => f.document === doc.kind)
      .map((fact) => ({ fact, url: doc.url, ...readFact(fact, doc) }));
  const missing = (doc: SurfaceDocument) => ({ url: doc.url, answer: doc.answer });
  const server: FactGroup = { rows: [] };
  const groups: FactGroup[] = [server];
  for (const doc of record.documents) {
    if (doc.kind === "authorization-server")
      groups.push(
        doc.declares
          ? { issuer: doc.issuer, rows: rowsOf(doc) }
          : { issuer: doc.issuer, rows: [], missing: missing(doc) },
      );
    else if (doc.kind === "protected-resource" && !doc.declares) server.missing = missing(doc);
    else server.rows.push(...rowsOf(doc));
  }
  return groups;
}
