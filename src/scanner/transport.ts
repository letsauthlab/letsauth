import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { defaultResolver, guardUrl, type Resolver } from "./guard";

/**
 * How long one address may take to accept the connection before the next one is tried. Node
 * applies this only to hosts with several addresses and defaults to 250 ms, less than one lost
 * packet costs (the first retransmission comes after a second), so such a host failed where a
 * host with one address had the whole request timeout.
 */
export const ADDRESS_ATTEMPT_MS = 2_500;

export interface RequestOptions {
  method: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  /** A message of the anonymous probe (024); no other request has one. */
  body?: string;
}

/** Resolve once per hop. The socket uses only these validated addresses, never a second lookup. */
export async function pinnedRequest(
  input: string,
  { body, ...options }: RequestOptions,
  resolve: Resolver = defaultResolver,
): Promise<Response> {
  let addresses: string[] = [];
  const guarded = await guardUrl(input, async (host) => {
    addresses = await resolve(host);
    return addresses;
  });
  if (!guarded.ok)
    throw Object.assign(new Error(guarded.reason), {
      code: guarded.unresolved ? "UNRESOLVED" : "REFUSED",
    });
  options.signal.throwIfAborted();
  const lookup: LookupFunction = (_host, opts, callback) => {
    const answers = addresses.map((address) => ({ address, family: isIP(address) }));
    if (opts.all) callback(null, answers);
    else {
      const first = answers[0];
      if (!first) return callback(new Error("No validated DNS address"), "", 0);
      callback(null, first.address, first.family);
    }
  };
  return new Promise((resolveResponse, reject) => {
    // Keep the original hostname for Host, SNI and certificate verification. No pooled sockets
    // can bypass this hop's DNS validation. Redirects are handled by the caller.
    const request = https.request(
      guarded.url,
      {
        ...options,
        headers: { ...options.headers, "Accept-Encoding": "identity" },
        agent: false,
        lookup,
        // passed on to net.connect; the type of https.request does not list it
        ...{ autoSelectFamilyAttemptTimeout: ADDRESS_ATTEMPT_MS },
      },
      (incoming) => {
        try {
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) for (const part of value) headers.append(name, part);
            else if (value !== undefined) headers.set(name, value);
          }
          const status = incoming.statusCode ?? 502;
          // Response forbids bodies on these statuses, even an empty stream.
          const body = [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming);
          if (body === null) incoming.resume();
          resolveResponse(
            new Response(body as ReadableStream<Uint8Array> | null, { status, headers }),
          );
        } catch (error) {
          incoming.destroy();
          reject(error);
        }
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}
