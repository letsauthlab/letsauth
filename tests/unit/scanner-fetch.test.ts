import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentRevision } from "@/lib/atlas";
import { getDataset } from "@/lib/data";
import { runChecks } from "@/scanner/checks";
import { isTransient, nodeFetcher, recordingFetcher } from "@/scanner/fetch";
import { guardUrl } from "@/scanner/guard";
import { probe } from "@/scanner/probe";
import { passiveFeatures } from "@/scanner/report";
import { pinnedRequest } from "@/scanner/transport";

vi.mock("@/scanner/transport", () => ({ pinnedRequest: vi.fn() }));
const request = vi.mocked(pinnedRequest);
const url = "https://mcp.example.com/mcp";
afterEach(() => vi.resetAllMocks());

describe("bounded fetch failures", () => {
  it.each(["json", "challenge", "challenge-post"] as const)(
    "records a 429 as uncertainty in %s mode",
    async (mode) => {
      request.mockResolvedValue(new Response(null, { status: 429 }));
      const live = await nodeFetcher()(url, mode);
      const recorded = await recordingFetcher({
        target: url,
        responses: { [url]: { status: 429 } },
      })(url, mode);
      for (const result of [live, recorded])
        expect(result).toMatchObject({ kind: "error", status: 429, error: "rate-limit" });
    },
  );
  it.each([
    new DOMException("expired", "TimeoutError"),
    Object.assign(new Error("reset"), { code: "ECONNRESET" }),
  ])("records stream failure after headers without throwing", async (error) => {
    request.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(c) {
            c.error(error);
          },
        }),
        { status: 200 },
      ),
    );
    expect(await nodeFetcher()(url)).toMatchObject({
      kind: "error",
      status: 200,
      error: error.name === "TimeoutError" ? "timeout" : "connection",
    });
  });
  it("continues to the root discovery fallback when the path response body breaks", async () => {
    request
      .mockResolvedValueOnce(new Response(null, { status: 404 })) // robots.txt
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error("reset"));
            },
          }),
        ),
      )
      .mockResolvedValueOnce(Response.json({ resource: new URL(url).origin }))
      .mockResolvedValue(new Response(null, { status: 401 }));
    const result = await probe(url, { fetcher: nodeFetcher() });
    expect(result.prm?.location).toBe("root");
    expect(result.requests[1]).toMatchObject({ status: 200, error: "connection" });
  });
  it("rejects a redirect after DNS changes to a private address", async () => {
    request.mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "/metadata" } }),
    );
    const fetcher = nodeFetcher({ guard: (u) => guardUrl(u, async () => ["127.0.0.1"]) });
    expect(await fetcher(url)).toMatchObject({ kind: "error", error: "redirect" });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("cancels a body that exceeds the cap", async () => {
    request.mockResolvedValue(new Response("12345"));
    expect(await nodeFetcher({ maxBytes: 4 })(url)).toMatchObject({
      kind: "error",
      error: "too-large",
    });
  });
});

it("keeps AS-dependent checks unknown when every discovery candidate is rate limited", async () => {
  const fetcher = recordingFetcher({
    target: url,
    responses: {
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": {
        body: { resource: url, authorization_servers: ["https://auth.example.com"] },
      },
      "https://auth.example.com/.well-known/oauth-authorization-server": { status: 429 },
      "https://auth.example.com/.well-known/openid-configuration": { status: 429 },
    },
  });
  const result = await probe(url, { fetcher });
  const data = getDataset();
  const checks = runChecks(result, passiveFeatures(data, currentRevision(data).id));
  expect(result.asOutcome).toBe("error");
  for (const check of checks.filter((c) => c.feature.id.startsWith("mcp.as.")))
    expect(check.outcome.status).toBe("unknown");
});

describe("reading robots.txt (spec 028, RFC 9309 §2.3)", () => {
  const file = "https://mcp.example.com/robots.txt";
  const redirect = (to?: string) =>
    new Response(null, { status: 302, headers: to ? { Location: to } : {} });
  const read = () => nodeFetcher({ guard: async () => ({ ok: true, url: "" }) })(file, "robots");

  it("asks once, without credentials, and takes the text whatever its type", async () => {
    request.mockResolvedValue(new Response("User-agent: *\nDisallow: /mcp\n"));
    expect(await read()).toMatchObject({
      url: file,
      kind: "found",
      status: 200,
      text: "User-agent: *\nDisallow: /mcp\n",
    });
    expect(request).toHaveBeenCalledTimes(1);
    const sent = request.mock.calls[0]?.[1];
    expect(sent?.method).toBe("GET");
    expect(Object.keys(sent?.headers ?? {})).toEqual(["Accept", "User-Agent"]);
  });

  it.each([401, 403, 404, 410])("takes HTTP %i for no file", async (status) => {
    request.mockResolvedValue(new Response(null, { status }));
    expect(await read()).toMatchObject({ kind: "absent", status });
  });

  it.each([
    [429, "rate-limit"],
    [500, "server-error"],
    [503, "server-error"],
  ])("takes HTTP %i for a file it could not reach", async (status, error) => {
    request.mockResolvedValue(new Response(null, { status }));
    expect(await read()).toMatchObject({ kind: "error", status, error });
  });

  it("follows five redirects, also to another host, and takes a sixth for no file", async () => {
    for (let i = 0; i < 5; i += 1)
      request.mockResolvedValueOnce(redirect(`https://h${i}.example/r`));
    request.mockResolvedValueOnce(new Response("User-agent: *"));
    expect(await read()).toMatchObject({ kind: "found", url: "https://h4.example/r" });
    request.mockReset();
    request.mockImplementation(async () => redirect("/again"));
    expect(await read()).toMatchObject({ kind: "absent", status: 302 });
    expect(request).toHaveBeenCalledTimes(6);
  });

  it("takes a redirect without a usable target for no file", async () => {
    for (const to of [undefined, "https://"]) {
      request.mockResolvedValueOnce(redirect(to));
      expect(await read()).toMatchObject({ kind: "absent", status: 302 });
    }
  });

  it("never follows a redirect to plain http or to an address the transport refuses", async () => {
    request.mockResolvedValueOnce(redirect("http://mcp.example.com/robots.txt"));
    expect(await read()).toMatchObject({ kind: "error", error: "redirect" });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(redirect("https://intern.example/robots.txt"));
    request.mockRejectedValueOnce(Object.assign(new Error("not public"), { code: "REFUSED" }));
    expect(await read()).toMatchObject({ kind: "error", error: "refused" });
  });

  const text = "User-agent: *\nDisallow: /mcp\n";
  const sent = (body: Uint8Array | string, encoding: string) =>
    request.mockResolvedValue(
      new Response(body as BodyInit, { headers: { "Content-Encoding": encoding } }),
    );

  it.each([
    ["gzip", gzipSync(text)],
    ["br", brotliCompressSync(text)],
    ["deflate", deflateSync(text)],
    ["zstd", zstdCompressSync(text)],
    ["aws-chunked,gzip", gzipSync(text)],
    ["utf-8", text],
    ["aws-chunked", text],
  ])("reads the rules when they come with Content-Encoding %s, unasked", async (encoding, body) => {
    sent(body, encoding);
    expect(await read()).toMatchObject({ kind: "found", text });
  });

  it("cuts what a small compressed file unpacks to", async () => {
    sent(gzipSync(`${text}${"# x\n".repeat(20_000_000)}`), "gzip");
    const { text: got = "" } = await read();
    expect(got.startsWith(text)).toBe(true);
    expect(got.length).toBeLessThanOrEqual(512 * 1024);
  });

  it("takes a broken compressed file for a failure on the way, not for no rules", async () => {
    sent("\x1f\x8bbroken", "gzip");
    expect(isTransient(await read())).toBe(true);
  });

  it("leaves the query out of a redirect target it quotes", async () => {
    request.mockResolvedValueOnce(redirect("http://mcp.example.com/login?rid=8f3a"));
    expect((await read()).detail).toBe("not followed to http://mcp.example.com/login");
  });

  it("reads a file over 512 KiB up to its last whole line", async () => {
    const line = `# ${"x".repeat(1021)}\n`; // 1024 bytes
    const start = "User-agent: *\nDisallow: /a\n";
    // the limit falls behind "Disallow: /" of the last line, which alone would close the host
    const pad = "#".repeat(1024 - start.length - "Disallow: /".length - 1);
    const text = `${start}${line.repeat(511)}${pad}\nDisallow: /private\n`;
    request.mockResolvedValue(new Response(text));
    const { text: got = "" } = await read();
    expect(text.slice(0, 512 * 1024).endsWith("\nDisallow: /")).toBe(true);
    expect(got.startsWith(start)).toBe(true);
    expect(got.endsWith(`${pad}\n`)).toBe(true);
  });
});

it("does not follow a redirect that robots.txt disallows (spec 028)", async () => {
  request.mockResolvedValue(
    new Response(null, { status: 302, headers: { Location: "/hidden?t=1" } }),
  );
  const answer = await nodeFetcher()(url, "json", (next) =>
    next.includes("/hidden") ? 'robots.txt: "Disallow: /hidden" for letsauth-scanner' : undefined,
  );
  expect(answer).toEqual({
    url,
    kind: "error",
    status: 302,
    error: "redirect",
    detail:
      'not followed to https://mcp.example.com/hidden: robots.txt: "Disallow: /hidden" for letsauth-scanner',
    withheld: true,
  });
  expect(request).toHaveBeenCalledTimes(1);
});
