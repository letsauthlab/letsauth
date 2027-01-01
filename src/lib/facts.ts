import type { Fact, McpTool, MetadataSurface, ProtocolSurface, SurfaceDocument } from "../schema";

/**
 * The answers to the facts (specs 022 and 023), worked out from what a server declared. An answer is not a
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
  /** The answer itself where it is more than a yes: `2026-07-28`, `34 tools` (023). */
  words?: string;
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

/** One reader per fact read from a document; a test holds them and `data/facts.yaml` together. */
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
  url?: string;
  /** The MCP method whose answer it was read from (023). */
  request?: string;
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
export function factGroups(facts: readonly Fact[], record: MetadataSurface): FactGroup[] {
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

const plural = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;
/** In decimal units, as browsers and the network panel show them. */
const size = (bytes: number) =>
  bytes < 1000 ? plural(bytes, "byte") : `${Math.round(bytes / 1000).toLocaleString("en")} kB`;
const both = new Intl.ListFormat("en-GB", { type: "conjunction" });

type Capabilities = NonNullable<NonNullable<ProtocolSurface["declares"]>["capabilities"]>;

/** A tool that says it only reads, or that it may destroy something; else its hints are silent. */
export function toolHint(tool: McpTool): "reads" | "may-destroy" | undefined {
  // the specification gives destructiveHint a meaning only for a tool that is not read-only
  if (tool.annotations?.readOnlyHint) return "reads";
  return tool.annotations?.destructiveHint ? "may-destroy" : undefined;
}

interface McpReading extends FactReading {
  request: string;
}

/** The request in which the server said who it is, whichever revision it speaks. */
const introduction = (record: ProtocolSurface) =>
  record.requests.find(
    // an error may come with HTTP 200 as well, and the answer then says so after it
    (r) => (r.method === "server/discover" || r.method === "initialize") && r.answer === "HTTP 200",
  )?.method ?? "server/discover";

/**
 * Why nobody knows who may read the tools: the answer to the list, unless that asked for a sign-in and
 * another way in was left open.
 */
const reason = ({ requests }: ProtocolSurface): string => {
  const list = requests.find((r) => r.method === "tools/list");
  const other = requests
    .filter((r) => r.method !== "tools/list" && !/^HTTP (200|202|401)$/.test(r.answer))
    .at(-1);
  return list?.answer === "HTTP 401" && other
    ? `${list.answer}, and ${other.method}: ${other.answer}`
    : (list?.answer ?? "not asked");
};

const fromDeclared =
  (read: (declares: NonNullable<ProtocolSurface["declares"]>) => FactReading) =>
  (record: ProtocolSurface): McpReading | undefined =>
    record.declares && { ...read(record.declares), request: introduction(record) };

const fromCapabilities = (read: (capabilities: Capabilities) => FactReading) =>
  fromDeclared(({ capabilities }) =>
    capabilities
      ? read(capabilities)
      : { answer: "not-stated", note: "The server named no capabilities." },
  );

const fromTools =
  (read: (tools: readonly McpTool[]) => FactReading) =>
  (record: ProtocolSurface): McpReading | undefined =>
    record.tools && { ...read(record.tools), request: "tools/list" };

/**
 * One reader per fact read from an answer over MCP (023). Undefined means that the answer it would
 * be read from is not there: nobody can count the tools of a list that asks for a sign-in.
 */
export const MCP_READERS: Record<string, (record: ProtocolSurface) => McpReading | undefined> = {
  "protocol-revisions": fromDeclared(({ supportedVersions: all, protocolVersion: one }) => {
    if (all?.length)
      return { answer: "yes", words: all[all.length - 1], note: `It speaks ${list(all)}.` };
    return one
      ? {
          answer: "yes",
          words: one,
          note: "The server chose this one in the handshake. It may speak others.",
        }
      : { answer: "not-stated", note: "The server named no revision." };
  }),
  capabilities: fromCapabilities((c) => {
    const names = (["tools", "resources", "prompts", "completions", "logging", "tasks"] as const)
      .filter((name) => c[name])
      .map(String);
    return names.length > 0
      ? { answer: "yes", note: `The server declares ${both.format(names)}.` }
      : { answer: "no", words: "None", note: "The server declares no capability." };
  }),
  "change-notices": fromCapabilities((c) => {
    const flags = [
      { of: "the tools", on: c.tools?.listChanged },
      { of: "the resources", on: c.resources?.listChanged },
      { of: "a single resource", on: c.resources?.subscribe },
      { of: "the prompts", on: c.prompts?.listChanged },
    ];
    const on = flags.filter((f) => f.on).map((f) => f.of);
    if (on.length > 0) return { answer: "yes", note: `For ${both.format(on)}.` };
    return flags.some((f) => f.on === false)
      ? { answer: "no", note: "The server says that it sends none." }
      : { answer: "not-stated", note: "The capabilities do not mention any." };
  }),
  extensions: fromCapabilities(({ extensions: ids }) =>
    ids?.length
      ? { answer: "yes", note: `${list(ids)}.` }
      : { answer: "not-stated", note: "The capabilities name no extension." },
  ),
  instructions: fromDeclared(({ instructionsLength: n }) =>
    n
      ? { answer: "yes", words: plural(n, "character"), note: "The atlas does not copy the text." }
      : { answer: "not-stated", note: "The server sent none." },
  ),
  "tools-visible": (record) => {
    const access = record.lists?.tools?.access;
    if (!access) return undefined;
    const answer = reason(record);
    const request = "tools/list";
    switch (access) {
      case "open":
        return {
          answer: "yes",
          words: "Yes",
          note: "The server lists them to anyone. With an account the list may be longer, and calling a tool may need one.",
          request,
        };
      case "empty":
        return { answer: "no", words: "No", note: "The list is there, but it is empty.", request };
      case "sign-in":
        return {
          answer: "no",
          words: "No",
          note: `The server asks for a sign-in: ${answer}.`,
          request,
        };
      case "unknown":
        return { answer: "not-read", note: `${answer}.`, request };
    }
  },
  "tools-size": ({ lists, toolsLeftOut }) => {
    const tools = lists?.tools;
    if (tools?.access !== "open") return undefined;
    const pages = tools.pages > 1 ? `, in ${tools.pages} pages` : "";
    const left = toolsLeftOut
      ? ` ${toolsLeftOut} left out below: the name has another form than the specification recommends, or is used twice.`
      : "";
    // the list goes on after the pages that were read, so this is the least it has (024)
    const more = tools.more ? " The list goes on after that." : "";
    return {
      answer: "yes",
      words: `${tools.more ? "At least " : ""}${plural(tools.count, "tool")}`,
      note: `${size(tools.bytes)}${pages}.${more}${left}`,
      request: "tools/list",
    };
  },
  "tool-hints": fromTools((tools) => {
    const reads = tools.filter((t) => toolHint(t) === "reads").length;
    const destroys = tools.filter((t) => toolHint(t) === "may-destroy").length;
    const hinted = tools.filter(
      (t) =>
        t.annotations?.readOnlyHint !== undefined || t.annotations?.destructiveHint !== undefined,
    ).length;
    return hinted > 0
      ? {
          answer: "yes",
          words: `${hinted} of ${tools.length}`,
          note: `${reads} only ${reads === 1 ? "reads" : "read"}, ${destroys} may destroy something.`,
        }
      : { answer: "not-stated", note: "No tool has one. A client then has to expect anything." };
  }),
  "tool-results": fromTools((tools) => {
    const n = tools.filter((t) => t.outputSchema).length;
    return n > 0
      ? { answer: "yes", words: `${n} of ${tools.length}`, note: "With an outputSchema." }
      : { answer: "not-stated", note: "No tool has an outputSchema." };
  }),
};

/** The facts read from what a server answered over MCP; one that cannot be read is left out. */
export function mcpFactRows(facts: readonly Fact[], record: ProtocolSurface): FactRow[] {
  return facts.flatMap((fact): FactRow[] => {
    if (fact.document !== "mcp") return [];
    const reader = MCP_READERS[fact.id];
    if (!reader) throw new Error(`no reader for the fact "${fact.id}"`);
    const reading = reader(record);
    if (!reading) return [];
    const malformed = fact.fields.filter((f) => record.malformed?.includes(f));
    return [
      malformed.length > 0
        ? {
            fact,
            request: reading.request,
            answer: "not-read",
            note: `${malformed.join(", ")} is not in the form the specification gives it.`,
          }
        : { fact, ...reading },
    ];
  });
}
