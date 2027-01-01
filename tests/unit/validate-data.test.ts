import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const tsx = join(root, "node_modules/.bin/tsx");

function run(script: string, args: string[], cwd = root) {
  return spawnSync(tsx, [join(root, script), ...args], { cwd, encoding: "utf8" });
}

describe("scripts/validate-data.ts", () => {
  const result = run("scripts/validate-data.ts", [join(root, "tests/fixtures/bad-data")]);

  it("exits non-zero on a bad dataset", () => {
    expect(result.status).not.toBe(0);
  });

  it("names file, index and field for a missing evidence (SC-005)", () => {
    expect(result.stderr).toMatch(/observations\/stripe\.yaml\[1\]\.evidence: required/);
  });

  it("names the field of a class statement without evidence (009 FR-001)", () => {
    expect(result.stderr).toMatch(/servers\/stripe\.yaml\.auth\.evidence: /);
  });

  it("names the feature field for an unknown feature id", () => {
    expect(result.stderr).toMatch(/observations\/stripe\.yaml\[2\]\.feature: .*mcp\.as\.nope/);
  });

  it("names the field for a dangling, self or unexplained relation (FR-011)", () => {
    expect(result.stderr).toMatch(/relations\.yaml\[0\]\.to: spec "nope" does not exist/);
    expect(result.stderr).toMatch(/relations\.yaml\[1\]\.to: must differ from "from"/);
    expect(result.stderr).toMatch(/relations\.yaml\[2\]\.note: required for a "competes-with"/);
  });

  it("names file and field for a broken scenario (003 FR-002)", () => {
    expect(result.stderr).toMatch(
      /scenarios\/broken\.yaml\.features\[0\]: feature "mcp\.as\.nope"/,
    );
    expect(result.stderr).toMatch(/scenarios\/broken\.yaml\.steps\[1\]\.to: actor "nobody"/);
    expect(result.stderr).toMatch(
      /scenarios\/broken\.yaml\.steps\[1\]\.cites: revision ".*1999-01-01"/,
    );
    expect(result.stderr).toMatch(/toggles\[0\]\.replaces\.missing: step "missing" does not exist/);
    expect(result.stderr).toMatch(/replaces\.missing\[0\]\.id: step id "ask" collides/);
  });

  it("names both ends of a replay that does not point back (005, rule 8)", () => {
    expect(result.stderr).toMatch(
      /vulnerabilities\/orphan\.yaml\.features\[0\]: feature "mcp\.as\.nope"/,
    );
    expect(result.stderr).toMatch(
      /vulnerabilities\/orphan\.yaml\.scenario: no toggle of scenario "broken" names vulnerability "orphan"/,
    );
    expect(result.stderr).toMatch(
      /toggles\[0\]\.vulnerability: vulnerability "nope" does not exist/,
    );
  });

  it("names a fact with a dangling citation or a field no record keeps (022)", () => {
    expect(result.stderr).toMatch(/facts\.yaml\[0\]\.cites: revision "rfc8414@rfc"/);
    expect(result.stderr).toMatch(
      /facts\.yaml\[1\]\.fields\[0\]: "revocation_endpoint" is not recorded for a protected-resource/,
    );
  });

  it("names what does not fit inside a surface record (022, rule 9)", () => {
    const at = String.raw`surfaces\/stripe\.yaml\[0\]\.documents`;
    expect(result.stderr).toMatch(new RegExp(`${at}\\[1\\]\\.issuer: .*other.* is not named`));
    expect(result.stderr).toMatch(new RegExp(`${at}\\[1\\]\\.url: .*"other\\.example\\.com"`));
    expect(result.stderr).toMatch(new RegExp(`${at}\\[2\\]\\.url: .*"mcp\\.stripe\\.com"`));
    expect(result.stderr).toMatch(new RegExp(`${at}\\[2\\]\\.malformed: needs a document`));
  });

  it("refuses a field outside the list and a set that is not sorted (022)", () => {
    expect(result.stderr).toMatch(/surfaces\/stripe\.yaml\[1\].*declares: .*resource_name/);
    expect(result.stderr).toMatch(/bearer_methods_supported: must be sorted/);
  });

  it("passes on the real data", () => {
    const ok = run("scripts/validate-data.ts", []);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/data ok/);
  });
});

describe("scripts/check-observations-append-only.ts", () => {
  it("covers surface records too (022)", () => {
    const dir = mkdtempSync(join(tmpdir(), "append-only-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    mkdirSync(join(dir, "data/surfaces"), { recursive: true });
    const file = join(dir, "data/surfaces/stripe.yaml");
    writeFileSync(file, "- server: stripe\n  endpoint: https://a.example/\n");
    git("add", ".");
    git("-c", "user.email=t@example.org", "-c", "user.name=t", "commit", "-q", "-m", "seed");
    writeFileSync(file, "- server: stripe\n  endpoint: https://b.example/\n");
    const changed = run("scripts/check-observations-append-only.ts", ["HEAD"], dir);
    expect(changed.status).not.toBe(0);
    expect(changed.stderr).toMatch(
      /surfaces\/stripe\.yaml\[0\]: existing record changed or removed/,
    );
  });

  it("fails naming the changed entry index", () => {
    const dir = mkdtempSync(join(tmpdir(), "append-only-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.org");
    git("config", "user.name", "t");
    mkdirSync(join(dir, "data/observations"), { recursive: true });
    const file = join(dir, "data/observations/stripe.yaml");
    const original = readFileSync(
      join(root, "tests/fixtures/bad-data/observations/stripe.yaml"),
      "utf8",
    );
    writeFileSync(file, original);
    git("add", ".");
    git("commit", "-q", "-m", "seed");
    const ok = run("scripts/check-observations-append-only.ts", ["HEAD"], dir);
    expect(ok.status, ok.stderr).toBe(0);

    writeFileSync(
      file,
      original.replace(
        "observedBy: test\n  evidence: https://example.org/ok\n- server",
        "observedBy: edited\n  evidence: https://example.org/ok\n- server",
      ),
    );
    const changed = run("scripts/check-observations-append-only.ts", ["HEAD"], dir);
    expect(changed.status).not.toBe(0);
    expect(changed.stderr).toMatch(/stripe\.yaml\[0\]: existing observation changed or removed/);

    writeFileSync(
      file,
      `${original}- server: stripe\n  feature: x.y\n  revision: { spec: s, revision: "1" }\n  status: unknown\n  method: manual\n  observedAt: "2026-10-14T00:00:00Z"\n  observedBy: t\n  evidence: n\n`,
    );
    const appended = run("scripts/check-observations-append-only.ts", ["HEAD"], dir);
    expect(appended.status, appended.stderr).toBe(0);
  });
});
