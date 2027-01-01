/**
 * The scanner's identity. Bump SCANNER_VERSION when what it requests, judges or writes changes.
 * When that is a check's logic or evidence format, raise CHECKS_SINCE to the same version: the
 * append rule (observations.ts) re-observes every cell written by an older one.
 */
export const SCANNER_NAME = "letsauth-scanner";
export const SCANNER_VERSION = "0.6.0";
/** The oldest version whose checks judge and word a cell as this one does. */
export const CHECKS_SINCE = "0.4.0";
/** The same for the checks of the anonymous probe (024), which judge other requirements. */
export const PROBE_CHECKS_SINCE = "0.6.0";
export const SCANNER_ID = `${SCANNER_NAME}/${SCANNER_VERSION}`;
/** The `observedBy` value on every observation the scanner writes. */
export const OBSERVER = `scanner@${SCANNER_VERSION}`;
/** The page that explains the scanner and how to opt out. */
export const SCANNER_PAGE = "https://letsauth.eu/mcp/scanner/";
/** Names the project and links to that page. */
export const USER_AGENT = `${SCANNER_ID} (+${SCANNER_PAGE})`;

/** Whether the checks have changed since the version that wrote an observation. */
export function checkedBefore(observedBy: string, since = CHECKS_SINCE): boolean {
  const parts = (v: string) =>
    v
      .replace(/^scanner@/, "")
      .split(".")
      .map(Number);
  const [a, b] = [parts(observedBy), parts(since)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return !((a[i] ?? 0) > (b[i] ?? 0));
  return false;
}
