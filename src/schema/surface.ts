import { z } from "zod";
import type { FactSource } from "./fact";
import { authClass } from "./server";
import { httpsUrl, isoDateTime, kebabId } from "./spec";

/**
 * What a server declares about itself on one day (022, 023). The values are the publisher's, under the
 * names the standards give them; what they mean is worked out by `src/lib/facts.ts`. They come from
 * a third party, so every field has a narrow form, and anything else is named in `malformed`
 * instead of being copied.
 */

/** A registered name or algorithm: `refresh_token`, `urn:ietf:params:…`, `ES256`. */
const token = z.string().regex(/^[\x21-\x7e]{1,200}$/, "a name without spaces expected");
const link = z.url({ protocol: /^https?$/ }).max(500);
/** A set: sorted, without repeats, so the same answer is always the same record. */
const set = <T extends z.ZodType<string>>(item: T) =>
  z
    .array(item)
    .max(50)
    .refine((list) => list.every((v, i) => i === 0 || (list[i - 1] as string) < v), {
      message: "must be sorted and without repeats",
    });

/** The fields kept of each document. A field that is not here is not recorded. */
export const declaredFields = {
  "protected-resource": z.strictObject({
    /** In the server's own order: the first is the one the requirement cells judge. */
    authorization_servers: z.array(link).max(50).optional(),
    bearer_methods_supported: set(token).optional(),
    dpop_bound_access_tokens_required: z.boolean().optional(),
    dpop_signing_alg_values_supported: set(token).optional(),
    resource_documentation: link.optional(),
    resource_policy_uri: link.optional(),
    resource_tos_uri: link.optional(),
  }),
  "authorization-server": z.strictObject({
    authorization_grant_profiles_supported: set(token).optional(),
    dpop_signing_alg_values_supported: set(token).optional(),
    grant_types_supported: set(token).optional(),
    revocation_endpoint: link.optional(),
    token_endpoint_auth_methods_supported: set(token).optional(),
    token_endpoint_auth_signing_alg_values_supported: set(token).optional(),
  }),
  "server-card": z.strictObject({
    name: token.optional(),
    /** The ids in `remotes[].extensionsInfo`. */
    extensions: set(token).optional(),
    /** The addresses in `remotes[].url`. */
    remotes: set(token).optional(),
    /** The revisions in `remotes[].supportedProtocolVersions`. */
    supportedProtocolVersions: set(token).optional(),
  }),
  "ai-catalog": z.strictObject({
    specVersion: token.optional(),
    /** How many entries are MCP Server Cards. */
    serverCards: z.int().nonnegative().optional(),
  }),
} as const;

const common = {
  /** Where it was read, or the last place it was looked for. An `http` address is never read. */
  url: link,
  /** The answer in words, as in an observation's evidence: `HTTP 200`, `HTTP 404`, `timeout`. */
  answer: z.string().min(1).max(300),
  /** Fields that are there in a form the standard does not give them. */
  malformed: set(token).optional(),
};

/** One document the scan looked for. `declares` is there only when it was found. */
export const surfaceDocumentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("protected-resource"),
    ...common,
    declares: declaredFields["protected-resource"].optional(),
  }),
  z.strictObject({
    kind: z.literal("authorization-server"),
    /** The issuer as the resource metadata names it. */
    issuer: link,
    ...common,
    declares: declaredFields["authorization-server"].optional(),
  }),
  z.strictObject({
    kind: z.literal("server-card"),
    ...common,
    declares: declaredFields["server-card"].optional(),
  }),
  z.strictObject({
    kind: z.literal("ai-catalog"),
    ...common,
    declares: declaredFields["ai-catalog"].optional(),
  }),
]);
export type SurfaceDocument = z.infer<typeof surfaceDocumentSchema>;

/** What both kinds of record say about the scan itself. */
const scan = {
  server: kebabId,
  /** Who was asking: `anonymous` is a client without credentials. */
  view: z.enum(["anonymous"]),
  /** The address scanned, which is the server file's `url` on that day. */
  endpoint: httpsUrl,
  observedAt: isoDateTime,
  observedBy: z.string().min(1),
};

/** The public metadata of a server (022), read without sending it a protocol message. */
export const metadataSurfaceSchema = z.strictObject({
  ...scan,
  method: z.literal("passive-scan"),
  /** How the server signs clients in, as far as this scan can tell. */
  auth: z.strictObject({ class: authClass, evidence: z.string().min(1).max(300) }),
  documents: z.array(surfaceDocumentSchema).min(1),
});
export type MetadataSurface = z.infer<typeof metadataSurfaceSchema>;

const listChanged = z.boolean().optional();
const offered = z.strictObject({});

/** What a server says about itself in `server/discover`, or in `initialize` before 2026-07-28. */
export const mcpDeclared = z.strictObject({
  /** Every revision it speaks (`server/discover`). */
  supportedVersions: set(token).optional(),
  /** The one revision it chose (`initialize`). */
  protocolVersion: token.optional(),
  /** An empty object says that the server offers it, as in the specification. */
  capabilities: z
    .strictObject({
      tools: z.strictObject({ listChanged }).optional(),
      resources: z.strictObject({ listChanged, subscribe: z.boolean().optional() }).optional(),
      prompts: z.strictObject({ listChanged }).optional(),
      completions: offered.optional(),
      logging: offered.optional(),
      tasks: offered.optional(),
      /** The ids only, not their settings. */
      extensions: set(token).optional(),
    })
    .optional(),
  /** Characters of `instructions`; the text itself is not kept. */
  instructionsLength: z.int().positive().optional(),
});

/** Who may read a list, and how long it is when anyone may. */
export const mcpList = z.discriminatedUnion("access", [
  z.strictObject({
    access: z.literal("open"),
    count: z.int().positive(),
    pages: z.int().positive(),
    /** Of the answers as JSON, before any compression. */
    bytes: z.int().positive(),
    /** The list goes on after the pages that were read (024), so `count` is the least it has. */
    more: z.literal(true).optional(),
  }),
  z.strictObject({ access: z.literal("empty") }),
  /** A 401, or a 403 with a `WWW-Authenticate` header (024). */
  z.strictObject({ access: z.literal("sign-in") }),
  /** Anything else; the answer to the request says what. A bare 403 is often a filter against bots. */
  z.strictObject({ access: z.literal("unknown") }),
]);
export type McpList = z.infer<typeof mcpList>;

/** The form the specification recommends. A name in another form is counted, never copied. */
export const toolName = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/, "a tool name expected");

/** One tool: its name, the vendor's hints and a digest. Its texts and schemas are not kept. */
export const mcpTool = z.strictObject({
  name: toolName,
  /** The start of a SHA-256 over the tool's definition; says that a tool changed, not how. */
  digest: z.string().regex(/^[0-9a-f]{16}$/, "16 hexadecimal digits expected"),
  /** There when the tool has one. */
  title: z.literal(true).optional(),
  icons: z.literal(true).optional(),
  outputSchema: z.literal(true).optional(),
  annotations: z
    .strictObject({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      idempotentHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
    })
    .optional(),
});
export type McpTool = z.infer<typeof mcpTool>;

/** What a server answered over MCP (023), from a scan that sends protocol messages (024). */
export const protocolSurfaceSchema = z
  .strictObject({
    ...scan,
    method: z.literal("active-scan"),
    /**
     * Each method sent and the answer to it in words: `HTTP 200`, `HTTP 401`, `timeout`. Where one
     * was sent more than once, the answer that decided.
     */
    requests: z
      .array(
        z.strictObject({
          method: z.string().regex(/^[a-z]+(\/[a-z]+)*$/, "an MCP method expected"),
          answer: z.string().min(1).max(300),
        }),
      )
      .min(1),
    /** Missing when the server did not say who it is to this client. */
    declares: mcpDeclared.optional(),
    /** Fields that are there in a form the specification does not give them. */
    malformed: set(token).optional(),
    /** The lists that were asked for. */
    lists: z
      .strictObject({
        tools: mcpList.optional(),
        resources: mcpList.optional(),
        prompts: mcpList.optional(),
      })
      .optional(),
    /** The tools of an open list, by name. */
    tools: z.array(mcpTool).max(5000).optional(),
    /** Tools of that list that are not in `tools`: a name in another form, or one used twice. */
    toolsLeftOut: z.int().positive().optional(),
  })
  .superRefine((record, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    const methods = record.requests.map((r) => r.method);
    if (new Set(methods).size < methods.length) issue("requests", "one line per method");
    const list = record.lists?.tools;
    const names = record.tools?.map((t) => t.name) ?? [];
    if (!names.every((n, i) => i === 0 || (names[i - 1] as string) < n))
      issue("tools", "must be sorted by name and without repeats");
    if (list?.access !== "open") {
      if (record.tools || record.toolsLeftOut) issue("tools", "needs an open tool list");
    } else if (names.length + (record.toolsLeftOut ?? 0) !== list.count) {
      issue(
        "tools",
        `${names.length} tools and ${record.toolsLeftOut ?? 0} left out, but the list has ${list.count}`,
      );
    }
  });
export type ProtocolSurface = z.infer<typeof protocolSurfaceSchema>;

/** A record is one or the other, told apart by `method`; each kind has its own newest one. */
export const surfaceSchema = z.discriminatedUnion("method", [
  metadataSurfaceSchema,
  protocolSurfaceSchema,
]);
export type Surface = z.infer<typeof surfaceSchema>;

/** The fields a fact can be read from, by source. */
export const factFields: Record<FactSource, readonly string[]> = {
  "protected-resource": Object.keys(declaredFields["protected-resource"].shape),
  "authorization-server": Object.keys(declaredFields["authorization-server"].shape),
  "server-card": Object.keys(declaredFields["server-card"].shape),
  "ai-catalog": Object.keys(declaredFields["ai-catalog"].shape),
  mcp: [...Object.keys(mcpDeclared.shape), "lists", "tools"],
};
