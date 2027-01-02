/**
 * What the anonymous probe may send, and how much of it (spec 024). Pure: the scanner page reads
 * the numbers from here, and the channel (`mcp-channel.ts`) enforces them.
 */

/** The revision the probe speaks first, and the one it offers a server that does not know it. */
export const CURRENT_REVISION = "2026-07-28";
export const EARLIER_REVISION = "2025-11-25";

/**
 * Every MCP method the scanner can send. None of them calls a tool, fetches a prompt or reads a
 * resource, and a method that is not here cannot be sent.
 */
export const MCP_METHODS = [
  "server/discover",
  "initialize",
  "notifications/initialized",
  "tools/list",
  "prompts/list",
  "resources/list",
  "subscriptions/listen",
] as const;
export type McpMethod = (typeof MCP_METHODS)[number];

/** The most requests one server gets in one probe, a followed redirect included. */
export const MAX_MESSAGES = 14;
/** The most pages of the tool list that are read. */
export const MAX_PAGES = 5;
/** The most that is read of one answer, and for how long. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
export const MAX_ANSWER_MS = 10_000;
