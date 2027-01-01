import { Ajv, type Options } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import draft6 from "ajv/dist/refs/json-schema-draft-06.json" with { type: "json" };
import { toolName } from "../schema";
import { isObject } from "./fetch";

/**
 * What the specification asks of each tool in a list (spec 024): a name clients can use, a valid
 * input schema, valid header parameters. Each function looks at one definition and says whether it
 * holds; none of them keeps or quotes a text of it.
 */

/** "other" where the scanner cannot tell, or the rule does not apply to the tool. */
export type Holds = "yes" | "no" | "other";

// Only the schema of the schema is compiled, never one a server sent: a server's schema is data here,
// and no `$ref` in it is followed. Formats stay unchecked, as the meta-schemas only recommend them.
const options: Options = { strict: false, validateFormats: false, logger: false };
const draft7 = new Ajv(options);
draft7.addMetaSchema(draft6);
const DIALECTS: Record<string, { validateSchema: (schema: object) => unknown }> = {
  "https://json-schema.org/draft/2020-12/schema": new Ajv2020(options),
  "https://json-schema.org/draft/2019-09/schema": new Ajv2019(options),
  "http://json-schema.org/draft-07/schema": draft7,
  "http://json-schema.org/draft-06/schema": draft7,
};
const DEFAULT_DIALECT = "https://json-schema.org/draft/2020-12/schema";

/**
 * A valid JSON Schema object under the dialect it names, 2020-12 when it names none, whose root is
 * of type `object`, as the definition of a tool requires. "other": a dialect the scanner does not know.
 */
export function hasValidSchema(tool: unknown): Holds {
  const schema = isObject(tool) ? tool.inputSchema : undefined;
  if (!isObject(schema) || schema.type !== "object") return "no";
  const { $schema: named = DEFAULT_DIALECT } = schema;
  if (typeof named !== "string") return "no";
  const id = named.replace(/#$/, "");
  const dialect = Object.hasOwn(DIALECTS, id) ? DIALECTS[id] : undefined;
  if (!dialect) return "other";
  return dialect.validateSchema({ ...schema, $schema: named }) === true ? "yes" : "no";
}

const HEADER = "x-mcp-header";
/** RFC 9110 §5.6.2 */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const PRIMITIVE: ReadonlySet<unknown> = new Set(["string", "integer", "boolean"]);
/** Keywords that hold schemas by name, and those that hold one or a list of them. */
const NAMED = ["patternProperties", "dependentSchemas", "dependencies", "$defs", "definitions"];
const NESTED = [
  ...["items", "prefixItems", "additionalItems", "unevaluatedItems", "contains"],
  ...["additionalProperties", "unevaluatedProperties", "propertyNames", "contentSchema"],
  ...["allOf", "anyOf", "oneOf", "not", "if", "then", "else"],
];

/**
 * Whether every `x-mcp-header` of a tool keeps the rules (Tools › x-mcp-header): a name that is an
 * HTTP token and used once, on a string, integer or boolean parameter that a chain of `properties`
 * leads to. "other" when the tool has none.
 */
export function hasValidHeaders(tool: unknown): Holds {
  const names = new Set<string>();
  let used = false;
  let valid = true;
  const visit = (schema: unknown, parameter: boolean, reachable: boolean): void => {
    if (!isObject(schema)) return;
    if (HEADER in schema) {
      used = true;
      const name = schema[HEADER];
      const good =
        parameter && typeof name === "string" && TOKEN.test(name) && PRIMITIVE.has(schema.type);
      if (!good || names.has(name.toLowerCase())) valid = false;
      else names.add(name.toLowerCase());
    }
    const { properties } = schema;
    if (isObject(properties))
      for (const child of Object.values(properties)) visit(child, reachable, reachable);
    for (const key of NAMED) {
      const group = schema[key];
      if (isObject(group)) for (const child of Object.values(group)) visit(child, false, false);
    }
    for (const key of NESTED) for (const child of [schema[key]].flat()) visit(child, false, false);
  };
  visit(isObject(tool) ? tool.inputSchema : undefined, false, true);
  return used ? (valid ? "yes" : "no") : "other";
}

const nameOf = (tool: unknown): string | undefined =>
  isObject(tool) && typeof tool.name === "string" ? tool.name : undefined;

/** For each tool of a list: its name has the recommended form and no other tool has it. */
export function usableNames(tools: readonly unknown[]): Holds[] {
  const seen = new Map<string, number>();
  for (const tool of tools) {
    const name = nameOf(tool);
    if (name !== undefined) seen.set(name, (seen.get(name) ?? 0) + 1);
  }
  return tools.map((tool) => {
    const name = nameOf(tool);
    return name !== undefined && toolName.safeParse(name).success && seen.get(name) === 1
      ? "yes"
      : "no";
  });
}

/** How the same page of a list compares with an earlier reading of it, by the names alone. */
export function orderOf(before: readonly unknown[], after: readonly unknown[]) {
  const names = [before, after].map((list) => list.map((tool) => nameOf(tool) ?? ""));
  const [a, b] = names.map((list) => JSON.stringify(list));
  if (a === b) return "same";
  const [x, y] = names.map((list) => JSON.stringify([...list].sort()));
  return x === y ? "moved" : "changed";
}
