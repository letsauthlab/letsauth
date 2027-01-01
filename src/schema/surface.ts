import { z } from "zod";
import { observationMethod } from "./observation";
import { authClass } from "./server";
import { httpsUrl, isoDateTime, kebabId } from "./spec";

/**
 * What a server declares about itself on one day (022). The values are the publisher's, under the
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

export const surfaceSchema = z.strictObject({
  server: kebabId,
  /** Who was asking: `anonymous` is a client without credentials. */
  view: z.enum(["anonymous"]),
  /** The address scanned, which is the server file's `url` on that day. */
  endpoint: httpsUrl,
  method: observationMethod,
  observedAt: isoDateTime,
  observedBy: z.string().min(1),
  /** How the server signs clients in, as far as this scan can tell. */
  auth: z.strictObject({ class: authClass, evidence: z.string().min(1).max(300) }),
  documents: z.array(surfaceDocumentSchema).min(1),
});
export type Surface = z.infer<typeof surfaceSchema>;
