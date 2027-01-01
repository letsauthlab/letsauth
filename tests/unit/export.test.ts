import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { currentRevision, matrixFor } from "@/lib/atlas";
import { getDataset } from "@/lib/data";
import { buildExport, buildServerExport } from "@/lib/export";
import {
  factSchema,
  featureSchema,
  observationSchema,
  type Surface,
  serverSchema,
  specSchema,
  surfaceSchema,
} from "@/schema";

const exportSchema = z.object({
  version: z.literal(1),
  generatedAt: z.iso.datetime(),
  license: z.string().min(1),
  spec: z.object({
    id: z.string(),
    name: z.string(),
    currentRevision: z.string(),
    revisions: specSchema.shape.revisions,
  }),
  features: z.array(featureSchema),
  servers: z.array(serverSchema),
  cells: z.array(
    z.object({
      server: z.string(),
      feature: z.string(),
      revision: z.string(),
      status: observationSchema.shape.status,
      derived: z.boolean(),
    }),
  ),
  observations: z.array(observationSchema.extend({ revision: z.string() })),
  facts: z.array(factSchema),
  surfaces: z.array(surfaceSchema),
});

const data = getDataset();
const current = currentRevision(data);

describe("data.json export (FR-013)", () => {
  const out = buildExport(data, "2026-10-13T00:00:00Z");

  it("validates against the schemas", () => {
    const parsed = exportSchema.safeParse(out);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    expect(out.license).toBe("CC BY 4.0");
  });

  it("cells equal matrixFor(currentRevision)", () => {
    const matrix = matrixFor(data, current.id);
    expect(out.cells.length).toBe(matrix.cells.size);
    for (const cell of out.cells) {
      const expected = matrix.cells.get(`${cell.server}|${cell.feature}`);
      expect(expected).toBeDefined();
      expect(cell.status).toBe(expected?.status);
      expect(cell.derived).toBe(expected?.derived);
      expect(cell.revision).toBe(current.id);
    }
  });

  it("omits withdrawn servers everywhere", () => {
    const withdrawn = new Set(data.servers.filter((s) => s.withdrawn).map((s) => s.id));
    for (const s of out.servers) expect(withdrawn.has(s.id)).toBe(false);
    for (const c of out.cells) expect(withdrawn.has(c.server)).toBe(false);
    for (const o of out.observations) expect(withdrawn.has(o.server)).toBe(false);
  });

  it("matches the built file when dist/ exists", () => {
    const built = resolve(__dirname, "../../dist/mcp/data.json");
    if (!existsSync(built)) return;
    const file = JSON.parse(readFileSync(built, "utf8"));
    expect(exportSchema.safeParse(file).success).toBe(true);
    expect(file.cells).toEqual(out.cells);
    expect(file.servers.length).toBe(out.servers.length);
  });
});

describe("what servers declare, in the exports (spec 022)", () => {
  const [listed, gone] = data.servers.filter((s) => !s.withdrawn);
  if (!listed || !gone) throw new Error("two servers needed");
  const record = (server: { id: string; url: string }): Surface => ({
    server: server.id,
    view: "anonymous",
    endpoint: server.url,
    method: "passive-scan",
    observedAt: "2027-01-04T02:20:00Z",
    observedBy: "scanner@0.5.0",
    auth: { class: "unknown", evidence: `${server.url} — HTTP 404; nothing found` },
    documents: [
      {
        kind: "protected-resource",
        url: new URL("/.well-known/oauth-protected-resource", server.url).href,
        answer: "HTTP 404",
      },
    ],
  });
  const withRecords = {
    ...data,
    servers: data.servers.map((s) =>
      s.id === gone.id ? { ...s, withdrawn: { at: "2027-01-05", reason: "asked to leave" } } : s,
    ),
    surfaces: [record(listed), record(gone)],
  };

  it("carries the facts and the records of listed servers", () => {
    const out = buildExport(withRecords, "2027-01-04T03:00:00Z");
    expect(exportSchema.shape.surfaces.parse(out.surfaces)).toEqual([record(listed)]);
    expect(out.facts).toEqual(data.facts);
  });

  it("restricts the records to the server of a per-server file", () => {
    const out = buildServerExport(withRecords, listed.id, "2027-01-04T03:00:00Z");
    expect(out.surfaces).toEqual([record(listed)]);
    expect(out.facts).toEqual(data.facts);
  });
});

describe("per-server export", () => {
  it("restricts to one server across every revision", () => {
    const first = data.servers.find((s) => !s.withdrawn);
    if (!first) throw new Error("no server");
    const out = buildServerExport(data, first.id, "2026-10-13T00:00:00Z");
    expect(out.server.id).toBe(first.id);
    for (const c of out.cells) expect(c.server).toBe(first.id);
    for (const o of out.observations) expect(o.server).toBe(first.id);
    const revisions = new Set(out.cells.map((c) => c.revision));
    expect(revisions.size).toBe(out.spec.revisions.length);
  });
});
