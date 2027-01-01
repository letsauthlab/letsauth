import { z } from "zod";
import { citationSchema } from "./scenario";

/**
 * The documents a surface record can hold (022), in the order a scan reads them. A fact is read
 * from exactly one of them.
 */
export const documentKind = z.enum([
  "protected-resource",
  "authorization-server",
  "server-card",
  "ai-catalog",
]);
export type DocumentKind = z.infer<typeof documentKind>;

/** Where a fact is read: one of those documents, or what the server answered over MCP (023). */
export const factSource = z.enum([...documentKind.options, "mcp"]);
export type FactSource = z.infer<typeof factSource>;

/**
 * A question about a server that has an answer but no right one (022): no level, no status, never
 * counted. The answer is worked out from the newest surface record by `src/lib/facts.ts`.
 */
export const factSchema = z.object({
  id: z.string().regex(/^[a-z]+(-[a-z]+)*$/, "kebab-case fact id expected, e.g. refresh-tokens"),
  name: z.string().min(1),
  /** One sentence: what the answer means for someone who connects a client. */
  about: z.string().min(1),
  document: factSource,
  /** The fields the answer is read from; empty when the document itself is the answer. */
  fields: z.array(z.string().min(1)),
  cites: citationSchema,
});
export type Fact = z.infer<typeof factSchema>;
