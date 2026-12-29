/**
 * The GravixLayer client.
 *
 * One object, constructed once, that owns configuration and hands every
 * resource the same transport. Create it at module scope and reuse it: each
 * instance keeps its connections warm, and building a new one per request
 * throws that away.
 */

import { isBrowser, readEnv, readEnvOr } from './core/env.js';
import { GravixLayerInvalidArgumentError } from './core/errors.js';
import { createPooledFetch } from './core/http.js';
import { maybeEnableFromEnv } from './core/telemetry.js';
import { Transport, type FetchLike, type RequestOptions } from './core/transport.js';
import { fetchDispatch, type Dispatch } from './core/wire.js';
import { buildListEndpoint, SERVICES } from './core/url.js';
import { Agents } from './resources/agents.js';
import { Identity } from './resources/identity.js';
import { NetworkPolicies } from './resources/network-policies.js';
import { Domains } from './resources/domains.js';
import { Storage } from './resources/storage.js';
import type { ClientContext } from './resources/resource.js';
import { Runtimes } from './resources/runtimes/runtimes.js';
import { Snapshots } from './resources/snapshots.js';
import { Templates } from './resources/templates.js';
import { VERSION } from './version.js';

/** Where the API lives when no base URL is configured. */
const DEFAULT_BASE_URL = 'https://api.gravixlayer.ai';

/**
 * Region names are lowercase hyphenated segments in every cloud naming
 * scheme the platform uses. The shape is enforced only on the derivation
 * path, where the name interpolates into the endpoint authority and must
 * never carry URL-significant bytes — custom deployments with an explicit
 * base URL bypass derivation entirely.
 */
const REGION_SHAPE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * The SDK endpoint contract: an explicit base URL wins; a supplied region
 * derives `https://api.<region>.gravixlayer.ai` so transport and placement
 * can never disagree; otherwise the well-known endpoint, whose creates
 * carry no region and let the server resolve the platform default — the
 * default lives in exactly one place, never client-side.
 */
function resolveEndpoint(region: string, explicitUrl: string | undefined): string {
  if (explicitUrl) return explicitUrl;
  if (region) {
    if (!REGION_SHAPE.test(region)) {
      throw new GravixLayerInvalidArgumentError(
        '`region` must be a lowercase region name such as "us-central-1" — ' +
          'it interpolates into the endpoint authority.',
      );
    }
    return `https://api.${region}.gravixlayer.ai`;
  }
  return DEFAULT_BASE_URL;
}

/** Default request timeout in milliseconds. */
const DEFAULT_TIMEOUT_MS = 60_000;

/** Default number of retries for transient failures. */
const DEFAULT_MAX_RETRIES = 3;

/** Configuration accepted by {@link GravixLayer}. */
export interface ClientOptions {
  /**
   * API key.
   *
   * Defaults to the `GRAVIXLAYER_API_KEY` environment variable.
   */
  apiKey?: string;
  /**
   * API base URL.
   *
   * Defaults to the `GRAVIXLAYER_BASE_URL` environment variable, then to the
   * public endpoint.
   */
  baseUrl?: string;
  /**
   * Cloud used when a call does not name one.
   *
   * Applied to runtime creates and template builds. Defaults to
   * `GRAVIXLAYER_CLOUD`, then `gravix`.
   */
  cloud?: string;
  /**
   * Region used when a call does not name one.
   *
   * Supplied — here or through `GRAVIXLAYER_REGION` — the endpoint derives
   * from it (`https://api.<region>.gravixlayer.ai`) unless an explicit
   * `baseUrl` is set, and creates carry it. Omitted, creates carry no
   * region and the server resolves the platform default.
   */
  region?: string;
  /** Request timeout in milliseconds. Defaults to 60000. `0` disables it. */
  timeout?: number;
  /**
   * How many times to retry a transient failure.
   *
   * Applies to connection errors and to 429, 502, 503, and 504 responses, with
   * exponential backoff and jitter. HTTP 403 (quota or permission) is not
   * retried. Defaults to 3.
   */
  maxRetries?: number;
  /** Extra headers sent with every request. */
  defaultHeaders?: Record<string, string>;
  /**
   * Replacement for the global `fetch`.
   *
   * Useful for a custom agent, a proxy, or deterministic tests. When omitted
   * on Node, the SDK multiplexes requests over a small HTTP/2 session pool
   * per origin (or an HTTP/1.1 keep-alive pool when
   * {@link ClientOptions.http2} is false). Closing the client destroys those
   * sockets immediately so the process can exit.
   */
  fetch?: FetchLike;
  /**
   * Use HTTP/2 multiplexing on Node.
   *
   * Defaults to `true`: a small HTTP/2 session pool per origin, shared
   * across client instances, that spreads bursts over several connections
   * while a quiet client keeps one. Falls back to HTTP/1.1 keep-alive when
   * an origin does not offer HTTP/2. Pass `false` to always use HTTP/1.1
   * keep-alive. Ignored when a custom `fetch` is supplied.
   */
  http2?: boolean;
  /**
   * Permit construction in a browser.
   *
   * Off by default: a browser build ships its API key to every visitor. Route
   * calls through your own backend instead, and only set this when the key is
   * genuinely not a secret.
   */
  dangerouslyAllowBrowser?: boolean;
}

/**
 * Client for the GravixLayer API.
 *
 * @example
 * ```ts
 * import { GravixLayer } from 'gravixlayer';
 *
 * const client = new GravixLayer(); // platform-default placement, well-known endpoint
 * const eu = new GravixLayer({ region: "eu-west-1" }); // endpoint and placement both eu-west-1
 *
 * const sandbox = await client.runtime.create(); // defaults to template="base-small"
 * const result = await sandbox.runCode('print("hello")');
 * console.log(result.stdout);
 * await sandbox.kill();
 * ```
 */
export class GravixLayer implements ClientContext {
  /** Isolated virtual machines that run code on demand. */
  readonly runtime: Runtimes;
  /** Reusable runtime images. */
  readonly templates: Templates;
  /** Saved runtime states that new runtimes can start from. */
  readonly snapshots: Snapshots;
  /** Long-running services with their own public URLs. */
  readonly agents: Agents;
  /** Secret providers, under `client.identity.providers`. */
  readonly identity: Identity;
  /** Rules governing what a runtime may reach on the network. */
  readonly networkPolicies: NetworkPolicies;
  /** Custom domains: verification challenges and hostname routes. */
  readonly domains: Domains;
  /** Buckets and runtime mounts. */
  readonly storage: Storage;

  /** The configured HTTP engine. Shared by every resource. */
  readonly transport: Transport;
  /** API base URL, without a trailing slash. */
  readonly baseUrl: string;
  /**
   * Cloud for runtime and template placement. Supplied, creates carry it.
   * Empty, creates carry none and the server resolves the platform default
   * — same contract as region.
   */
  readonly cloud: string;
  /**
   * Region for placement and routing. Supplied, the endpoint derives from
   * it and creates carry it. Empty, the client keeps the well-known endpoint,
   * sends no region, and the server resolves the platform default.
   */
  readonly region: string;
  /** Default request timeout in milliseconds. */
  readonly timeout: number;
  /** Default retry budget. */
  readonly maxRetries: number;

  constructor(options: ClientOptions = {}) {
    if (isBrowser() && !options.dangerouslyAllowBrowser) {
      throw new GravixLayerInvalidArgumentError(
        'Refusing to run in a browser, because doing so exposes your API key to every visitor. ' +
          'Call the API from your own server instead. If the key is not a secret in your ' +
          'deployment, pass `dangerouslyAllowBrowser: true`.',
      );
    }

    const apiKey = options.apiKey ?? readEnv('GRAVIXLAYER_API_KEY');
    if (!apiKey) {
      throw new GravixLayerInvalidArgumentError(
        'An API key is required. Pass `apiKey`, or set the GRAVIXLAYER_API_KEY environment variable.',
      );
    }

    // Cloud follows the region contract exactly: carried when the caller
    // chose one, omitted otherwise — the server resolves the platform
    // default placement in exactly one place, never client-side.
    this.cloud = (options.cloud ?? readEnvOr('GRAVIXLAYER_CLOUD', '')).trim();
    // Region is a routing decision, not a label — supplied, the endpoint
    // derives from it; omitted, creates carry no region and the server
    // resolves the platform default. See resolveEndpoint.
    this.region = (options.region ?? readEnvOr('GRAVIXLAYER_REGION', '')).trim();

    const explicitUrl = options.baseUrl ?? readEnv('GRAVIXLAYER_BASE_URL');
    const baseUrl = resolveEndpoint(this.region, explicitUrl)
      .trim()
      .replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new GravixLayerInvalidArgumentError(
        `The base URL must start with http:// or https://. Received ${JSON.stringify(baseUrl)}.`,
      );
    }

    this.baseUrl = baseUrl;
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;

    if (this.timeout < 0) {
      throw new GravixLayerInvalidArgumentError(
        '`timeout` must be 0 or more milliseconds, where 0 disables the timeout.',
      );
    }
    if (!Number.isInteger(this.maxRetries) || this.maxRetries < 0) {
      throw new GravixLayerInvalidArgumentError('`maxRetries` must be an integer of 0 or more.');
    }

    let fetchImpl = options.fetch;
    let dispatchImpl: Dispatch | undefined;
    let preconnect: ((origin?: string) => Promise<void>) | undefined;
    let closePool: (() => Promise<void>) | undefined;
    if (!fetchImpl) {
      if (typeof globalThis.fetch !== 'function') {
        throw new GravixLayerInvalidArgumentError(
          'This runtime has no global fetch. Use Node 20 or newer, or pass a `fetch` implementation.',
        );
      }
      // Resolving the API host while the transport loads overlaps the module
      // initialization instead of sitting inside the first request. A URL
      // that fails to parse just skips the lookup.
      let poolOrigin: string | undefined;
      try {
        poolOrigin = new URL(baseUrl).origin;
      } catch {
        poolOrigin = undefined;
      }
      const pooled = createPooledFetch({
        http2: options.http2 !== false,
        origin: poolOrigin,
      });
      fetchImpl = pooled.fetch;
      dispatchImpl = pooled.dispatch;
      preconnect = (origin) => pooled.preconnect(origin);
      closePool = () => pooled.close();
    }
    // A caller-supplied fetch still drives API calls, through an adapter.
    dispatchImpl ??= fetchDispatch(fetchImpl);

    // Tracing stays off unless the environment asks for it, so a plain client
    // never starts an exporter on its own.
    maybeEnableFromEnv();

    this.transport = new Transport({
      baseUrl: this.baseUrl,
      apiKey,
      timeout: this.timeout,
      maxRetries: this.maxRetries,
      defaultHeaders: {
        authorization: `Bearer ${apiKey}`,
        'user-agent': `gravixlayer-ts/${VERSION}`,
        accept: 'application/json',
        ...lowercaseKeys(options.defaultHeaders ?? {}),
      },
      fetch: fetchImpl,
      dispatch: dispatchImpl,
      preconnect,
      close: closePool,
    });

    this.runtime = new Runtimes(this);
    this.templates = new Templates(this);
    this.snapshots = new Snapshots(this);
    this.agents = new Agents(this);
    this.identity = new Identity(this);
    this.networkPolicies = new NetworkPolicies(this);
    this.domains = new Domains(this);
    this.storage = new Storage(this);
  }

  /**
   * Open connections to the API ahead of the first real request.
   *
   * Loads native HTTP bindings, opens every pooled HTTP/2 session, then sends
   * one small authenticated request so TCP, TLS, and the pooled connections
   * are already ready when latency matters. Most useful right before issuing
   * several requests at once.
   *
   * Throws the same errors any request would, which makes it a cheap way to
   * verify credentials at startup.
   */
  async connect(options: RequestOptions = {}): Promise<void> {
    await this.transport.preconnect();
    await this.transport.requestVoid({
      method: 'GET',
      path: buildListEndpoint('runtime', { limit: 1, offset: 0 }),
      service: SERVICES.agents,
      options,
    });
  }

  /**
   * @deprecated Use {@link connect} — same behavior, clearer name.
   */
  async warmup(options: RequestOptions = {}): Promise<void> {
    return this.connect(options);
  }

  /**
   * Drain pooled HTTP connections so the process can exit.
   *
   * Keep-alive sockets and HTTP/2 sessions are destroyed immediately rather
   * than waiting for a graceful shutdown, which would otherwise keep Node
   * running after the last request. Idle pooled sockets are also unref'd, so a
   * short-lived process can exit even if `close()` is skipped. Safe to call
   * more than once. After this, further requests on this instance fail. No-op
   * when a custom `fetch` was supplied.
   */
  async close(): Promise<void> {
    await this.transport.close();
  }
}

/** Lower-case header names so caller overrides replace the defaults. */
function lowercaseKeys(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = value;
  return out;
}
