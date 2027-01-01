import { describe, expect, it } from "vitest";
import { getDataset } from "@/lib/data";
import { answerLabel, type FactAnswer, factGroups, READERS, readFact } from "@/lib/facts";
import { latestScan, requestLadder } from "@/lib/scanner";
import { newestSurface } from "@/lib/surfaces";
import type { MetadataSurface, SurfaceDocument } from "@/schema";

const data = getDataset();

const answer = (
  id: string,
  declares: Record<string, unknown> | undefined,
  more: { answer?: string; malformed?: string[] } = {},
) => {
  const fact = data.facts.find((f) => f.id === id);
  if (!fact) throw new Error(`no fact ${id}`);
  const doc = { kind: fact.document, url: "https://a.example/", answer: "HTTP 200", ...more };
  return readFact(fact, (declares ? { ...doc, declares } : doc) as SurfaceDocument);
};

describe("facts (spec 022)", () => {
  it("have exactly one reader each", () => {
    const ids = data.facts.filter((f) => f.document !== "mcp").map((f) => f.id);
    expect(Object.keys(READERS).sort()).toEqual(ids.sort());
  });

  it("read each answer from the fields, and a missing field as not stated", () => {
    const cases: [string, Record<string, unknown>, FactAnswer][] = [
      ["public-clients", { token_endpoint_auth_methods_supported: ["none"] }, "yes"],
      ["public-clients", { token_endpoint_auth_methods_supported: ["client_secret_post"] }, "no"],
      ["public-clients", {}, "not-stated"],
      ["refresh-tokens", { grant_types_supported: ["refresh_token"] }, "yes"],
      ["refresh-tokens", { grant_types_supported: ["authorization_code"] }, "no"],
      ["refresh-tokens", {}, "not-stated"],
      ["revocation", { revocation_endpoint: "https://a.example/revoke" }, "yes"],
      ["revocation", {}, "not-stated"],
      ["client-credentials", { grant_types_supported: ["authorization_code"] }, "no"],
      ["client-credentials", {}, "not-stated"],
      [
        "enterprise-managed",
        {
          authorization_grant_profiles_supported: ["urn:ietf:params:oauth:grant-profile:id-jag"],
        },
        "yes",
      ],
      ["enterprise-managed", { authorization_grant_profiles_supported: ["x"] }, "no"],
      ["enterprise-managed", {}, "not-stated"],
      ["dpop-issued", { dpop_signing_alg_values_supported: ["ES256"] }, "yes"],
      ["dpop-issued", {}, "not-stated"],
      ["dpop-accepted", { dpop_bound_access_tokens_required: true }, "yes"],
      ["dpop-accepted", { dpop_signing_alg_values_supported: ["ES256"] }, "yes"],
      ["dpop-accepted", { dpop_bound_access_tokens_required: false }, "not-stated"],
      ["token-in-query", { bearer_methods_supported: ["header", "query"] }, "yes"],
      ["token-in-query", { bearer_methods_supported: ["header"] }, "no"],
      ["token-in-query", {}, "not-stated"],
      ["links", { resource_documentation: "https://a.example/docs" }, "yes"],
      ["links", {}, "not-stated"],
      ["server-card", { name: "com.example/mcp" }, "yes"],
      ["ai-catalog", { specVersion: "1.0", serverCards: 2 }, "yes"],
    ];
    for (const [id, declares, expected] of cases)
      expect(answer(id, declares).answer, `${id} ${JSON.stringify(declares)}`).toBe(expected);
  });

  it("are worded as what the server declares, never as if they had been tested", () => {
    for (const fact of data.facts) {
      const looked = fact.fields.length === 0;
      expect(answerLabel(fact, "yes")).toBe(looked ? "Found" : "Declared");
      expect(answerLabel(fact, "no")).toBe(looked ? "Not found" : "Declared as not offered");
      expect(answerLabel(fact, "not-stated")).toBe("Not stated");
      expect(answerLabel(fact, "not-read")).toBe("Not read");
    }
    const bound = answer("dpop-accepted", {
      dpop_bound_access_tokens_required: true,
      dpop_signing_alg_values_supported: ["ES256"],
    });
    expect(bound.note).toBe(
      "The metadata says that every token must be bound. DPoP algorithms: ES256.",
    );
  });

  it("say what the client credentials extension would still miss", () => {
    const grant = { grant_types_supported: ["client_credentials"] };
    const note = (more: Record<string, unknown>) =>
      answer("client-credentials", { ...grant, ...more }).note;
    expect(note({})).toContain("token_endpoint_auth_methods_supported");
    expect(note({ token_endpoint_auth_methods_supported: ["private_key_jwt"] })).toContain(
      "token_endpoint_auth_signing_alg_values_supported",
    );
    expect(note({ token_endpoint_auth_methods_supported: ["client_secret_basic"] })).toContain(
      "with the metadata",
    );
  });

  it("keep apart: not there, not reached, and not readable", () => {
    expect(answer("server-card", undefined, { answer: "HTTP 404" }).answer).toBe("no");
    for (const failure of ["HTTP 503", "HTTP 429", "timeout", "not requested (robots.txt: x)"])
      expect(answer("server-card", undefined, { answer: failure }).answer, failure).toBe(
        "not-read",
      );
    const odd = answer("refresh-tokens", {}, { malformed: ["grant_types_supported"] });
    expect(odd.answer).toBe("not-read");
    expect(odd.note).toContain("grant_types_supported is not in the form");
  });
});

const record = (
  documents: SurfaceDocument[],
  observedAt = "2027-01-04T02:17:00Z",
): MetadataSurface => ({
  server: "x",
  view: "anonymous",
  endpoint: "https://mcp.example.com/mcp",
  method: "passive-scan",
  observedAt,
  observedBy: "scanner@0.5.0",
  auth: {
    class: "none",
    evidence:
      "https://mcp.example.com/mcp — HTTP 200; answered without credentials (GET HTTP 405, POST HTTP 200)",
  },
  documents,
});

describe("the facts of a record by party (spec 022)", () => {
  const url = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";

  it("gives each authorization server its own group, in the server's order", () => {
    const groups = factGroups(
      data.facts,
      record([
        { kind: "protected-resource", url, answer: "HTTP 200", declares: {} },
        ...["https://b.example", "https://a.example"].map(
          (issuer): SurfaceDocument => ({
            kind: "authorization-server",
            issuer,
            url: `${issuer}/x`,
            answer: issuer.includes("a.") ? "HTTP 404" : "HTTP 200",
            ...(issuer.includes("a.") ? {} : { declares: {} }),
          }),
        ),
      ]),
    );
    expect(groups.map((g) => g.issuer)).toEqual([
      undefined,
      "https://b.example",
      "https://a.example",
    ]);
    expect(groups[1]?.rows.map((r) => r.fact.id)).toContain("refresh-tokens");
    expect(groups[2]).toMatchObject({ rows: [], missing: { answer: "HTTP 404" } });
  });

  it("names missing resource metadata once, and still shows the card", () => {
    const [group, ...rest] = factGroups(
      data.facts,
      record([
        { kind: "protected-resource", url, answer: "HTTP 404" },
        {
          kind: "server-card",
          url: "https://mcp.example.com/mcp/server-card",
          answer: "HTTP 404",
        },
      ]),
    );
    expect(rest).toEqual([]);
    expect(group?.missing?.answer).toBe("HTTP 404");
    expect(group?.rows.map((r) => [r.fact.id, r.answer])).toEqual([["server-card", "no"]]);
  });

  it("takes the newest record, and the later one of two with the same time", () => {
    const [a, b, c] = ["2027-01-11T02:17:00Z", "2027-01-04T02:17:00Z", "2027-01-11T02:17:00Z"].map(
      (at, i) => ({ ...record([], at), observedBy: `scanner@0.0.${i}` }),
    ) as [MetadataSurface, MetadataSurface, MetadataSurface];
    expect(newestSurface({ surfaces: [a, b] }, "x")).toBe(a);
    expect(newestSurface({ surfaces: [a, b, c] }, "x")).toBe(c);
    expect(newestSurface({ surfaces: [a] }, "y")).toBeUndefined();
  });

  it("lists the requests behind a server without OAuth, which has no observation of the scanner", () => {
    const server = data.servers.find((s) => s.auth?.class === "none");
    if (!server) throw new Error("no server without sign-in");
    const surface = {
      ...record([
        { kind: "protected-resource", url, answer: "HTTP 404" },
        {
          kind: "ai-catalog",
          url: "https://mcp.example.com/.well-known/ai-catalog.json",
          answer: "HTTP 200",
          declares: { specVersion: "1.0", serverCards: 1 },
        },
      ]),
      server: server.id,
    };
    const view = latestScan(
      { ...data, observations: [], surfaces: [surface] },
      { ...server, url: "https://mcp.example.com/mcp" },
    );
    expect(view.scanned).toBe(true);
    expect(view.summary.state).toBe("no-oauth");
    expect(requestLadder(view).map((l) => `${l.method} ${l.answer} ${l.read.join("+")}`)).toEqual([
      "GET HTTP 404 status",
      "GET HTTP 405 status+WWW-Authenticate",
      "POST HTTP 200 status+WWW-Authenticate",
      "GET HTTP 200 specVersion+serverCards",
    ]);
  });
});
