import type { AuthClass, Server, Surface } from "../schema";
import { authOf, type ClassView } from "./classes";
import type { Dataset } from "./data";

/** The newest surface record of a server (022), or undefined when it has none. */
export function newestSurface(
  data: Pick<Dataset, "surfaces">,
  serverId: string,
): Surface | undefined {
  let newest: Surface | undefined;
  for (const s of data.surfaces) {
    if (s.server !== serverId) continue;
    // a later entry of the same time wins, as the file is only ever extended at its end
    if (!newest || Date.parse(s.observedAt) >= Date.parse(newest.observedAt)) newest = s;
  }
  return newest;
}

/** The auth class the pages show for each server: what its file states, else what a scan saw (022). */
export const authIn =
  (data: Pick<Dataset, "surfaces">) =>
  (server: Server): ClassView<AuthClass> =>
    authOf(server, newestSurface(data, server.id));
