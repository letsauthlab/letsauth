import type { AuthClass, MetadataSurface, ProtocolSurface, Server, Surface } from "../schema";
import { authOf, type ClassView } from "./classes";
import type { Dataset } from "./data";

/**
 * The newest record of one kind, or undefined when the server has none. The two kinds come from
 * different scans on different days, so neither replaces the other (023).
 */
function newestOf<M extends Surface["method"]>(
  data: Pick<Dataset, "surfaces">,
  serverId: string,
  method: M,
): Extract<Surface, { method: M }> | undefined {
  let newest: Surface | undefined;
  for (const s of data.surfaces) {
    if (s.server !== serverId || s.method !== method) continue;
    // a later entry of the same time wins, as the file is only ever extended at its end
    if (!newest || Date.parse(s.observedAt) >= Date.parse(newest.observedAt)) newest = s;
  }
  return newest as Extract<Surface, { method: M }> | undefined;
}

/** The newest record of a server's public metadata (022). */
export const newestSurface = (
  data: Pick<Dataset, "surfaces">,
  serverId: string,
): MetadataSurface | undefined => newestOf(data, serverId, "passive-scan");

/** The newest record of what a server answered over MCP (023). */
export const newestProtocolSurface = (
  data: Pick<Dataset, "surfaces">,
  serverId: string,
): ProtocolSurface | undefined => newestOf(data, serverId, "active-scan");

/** The auth class the pages show for each server: what its file states, else what a scan saw (022). */
export const authIn =
  (data: Pick<Dataset, "surfaces">) =>
  (server: Server): ClassView<AuthClass> =>
    authOf(server, newestSurface(data, server.id));
