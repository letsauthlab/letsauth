/**
 * Fails when an existing observation or surface record (022) was changed or removed between a base
 * ref and the working tree. Both are append-only (constitution IV).
 *
 * Usage: tsx scripts/check-observations-append-only.ts [baseRef]   (default: origin/main)
 */

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const base = process.argv[2] ?? "origin/main";
const dirs = ["data/observations", "data/surfaces"];

function entriesOf(text: string): string[] {
  const list = parse(text);
  if (!Array.isArray(list)) return [];
  return list.map((e) => createHash("sha256").update(JSON.stringify(e)).digest("hex"));
}

function git(cmd: string): string {
  return execSync(`git ${cmd}`, { encoding: "utf8" });
}

const baseFiles = git(`ls-tree -r --name-only ${base} -- ${dirs.join(" ")}`)
  .split("\n")
  .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"));

const problems: string[] = [];
for (const file of baseFiles) {
  const before = entriesOf(git(`show ${base}:${file}`));
  let after: string[];
  try {
    after = entriesOf(readFileSync(file, "utf8"));
  } catch {
    problems.push(`${file}: file removed; its entries are append-only`);
    continue;
  }
  const remaining = new Set(after);
  before.forEach((hash, i) => {
    if (!remaining.has(hash)) {
      problems.push(
        `${file}[${i}]: existing ${file.startsWith("data/surfaces") ? "record" : "observation"} changed or removed; append a new entry instead`,
      );
    }
  });
}

if (problems.length > 0) {
  console.error(`append-only check failed against ${base}:`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`append-only ok: ${baseFiles.length} file(s) checked against ${base}`);
