import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

/** Fails on serious or critical axe violations (WCAG 2.2 AA tags). */
export async function expectNoSeriousA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`),
  ).toEqual([]);
}

/**
 * Waits until the island has taken over the matrix. Not `expect(…).toBeAttached()`: when its first
 * look comes too early, Playwright describes the whole page for its report, and on a phone, before
 * the island runs, the hidden columns make that take seconds on a table this long. The page is
 * blocked meanwhile, so the check used up its own time limit.
 */
export async function matrixReady(page: Page): Promise<void> {
  await page.locator("#matrix[data-enhanced]").waitFor({ state: "attached", timeout: 5000 });
}

/**
 * Moves an element to a whole pixel before a screenshot of it alone. Table rows have fractional
 * heights, so what stands below the matrix moves by part of a pixel with every server added, and
 * the height of its screenshot then changes by one.
 */
export async function onWholePixel(locator: Locator): Promise<void> {
  await locator.evaluate((el: HTMLElement) => {
    const top = el.getBoundingClientRect().top + window.scrollY;
    el.style.position = "relative";
    el.style.top = `${Math.ceil(top) - top}px`;
  });
}

/**
 * Screenshots guard the design, not the nightly data: before one, blank what a scanner pull
 * request changes, so those pull requests never need new baselines. That is every
 * `[data-nightly]` text and the matrix field behind a page's head.
 */
export async function hideNightlyData(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-nightly]")) {
      el.textContent = "0";
      el.classList.remove("muted");
    }
    for (const el of document.querySelectorAll<SVGElement>(".matrix-field"))
      el.style.visibility = "hidden";
  });
}

/**
 * Asserts that, with reduced motion requested, the element is visible and already in its end
 * state: no animation or transition on it or inside it is running (plan 016, section 3.5).
 * When a page is already open, it is reloaded so it loads under reduced motion from the start.
 */
export async function expectEndStateUnderReducedMotion(page: Page, selector: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  if (page.url() !== "about:blank") await page.reload();
  const element = page.locator(selector).first();
  await expect(element).toBeVisible();
  const running = await element.evaluate((el) =>
    el
      .getAnimations({ subtree: true })
      .filter((a) => a.playState === "running")
      .map((a) => {
        const name =
          a instanceof CSSAnimation
            ? a.animationName
            : a instanceof CSSTransition
              ? a.transitionProperty
              : a.id;
        return name || a.constructor.name;
      }),
  );
  expect(running, `running animations or transitions in ${selector}`).toEqual([]);
}
