import { expect, test } from "@playwright/test";
import {
  currentCell,
  currentRevision,
  featureInRevision,
  featureShare,
  matrixRows,
} from "../../src/lib/atlas";
import { resolveCitation } from "../../src/lib/citations";
import { getDataset } from "../../src/lib/data";
import { expectNoSeriousA11yViolations, hideNightlyData } from "./helpers";

const data = getDataset();
const revision = currentRevision(data);
const feature = data.features.find((f) => f.id === "mcp.as.dcr");
if (!feature) throw new Error("mcp.as.dcr missing from the seed data");
const entry = featureInRevision(feature, revision.id);
const share = featureShare(data, feature.id, revision.id);

test.describe("feature page (US3)", () => {
  test("cites the revision document and section (FR-005, SC-002)", async ({ page }) => {
    await page.goto(`/mcp/features/${feature.id}/`);
    const cite = page.locator('[aria-labelledby="definition"] cite a');
    if (!entry) throw new Error("mcp.as.dcr is not in the current revision");
    // the page of the specification that the section names first (023)
    await expect(cite).toHaveAttribute("href", resolveCitation(data, entry).url);
    await expect(cite).toHaveText(entry?.section ?? "");
    await expect(page.locator('[aria-labelledby="definition"] .level')).toHaveText(
      entry?.level ?? "",
    );
  });

  test("share excludes unknown and not-applicable and shows both counts", async ({ page }) => {
    await page.goto(`/mcp/features/${feature.id}/`);
    const known = share.supported + share.partial + share.unsupported;
    const line = page.locator(".share-line");
    if (share.share === null) {
      await expect(line).toContainText("No server has been observed yet");
    } else {
      await expect(line).toContainText(`${Math.round(share.share * 100)}%`);
      await expect(line).toContainText(`of the ${known} server`);
    }
    await expect(line).toContainText(
      `${share.unknown} unknown and ${share.notApplicable} not applicable`,
    );
  });

  test("server lists per status match the matrix column", async ({ page }) => {
    await page.goto(`/mcp/features/${feature.id}/`);
    const expected = new Map<string, string[]>();
    for (const server of matrixRows(data)) {
      const status = currentCell(data, server, feature, revision.id).status;
      expected.set(status, [...(expected.get(status) ?? []), server.name]);
    }
    for (const [status, names] of expected) {
      const list = page.locator(`[aria-labelledby="list-${status}"] li`);
      await expect(list).toHaveCount(names.length);
      expect(await list.allTextContents()).toEqual(names);
    }
  });

  test("a requirement of the core protocol says that the matrix does not show it (023)", async ({
    page,
  }) => {
    await page.goto("/mcp/features/mcp.tools.list-changed/");
    await expect(page.locator("[data-outside-matrix]")).toContainText("Not shown in the matrix");
    await expect(page.locator(".crumbs")).toContainText("Model Context Protocol");
    await expect(page.locator('[aria-labelledby="levels"] tbody tr')).toHaveCount(2);
    await expect(page.locator('[aria-labelledby="levels"] tbody th a')).toHaveCount(0);
    await expect(page.locator("#ledger")).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  });

  test("has no horizontal page scroll at 320px (016 WP4)", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/mcp/features/${feature.id}/`);
    const [scroll, inner] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ]);
    expect(scroll).toBeLessThanOrEqual(inner ?? 0);
  });

  test("has no serious accessibility violations and looks right", async ({ page }) => {
    await page.goto(`/mcp/features/${feature.id}/`);
    await expectNoSeriousA11yViolations(page);
    await hideNightlyData(page);
    await expect(page).toHaveScreenshot("feature.png");
  });
});
