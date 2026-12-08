/**
 * Browser plane — semantic control of the runtime's browser.
 *
 * The browser lives inside the runtime, so `snapshot`/`evaluate`/actions run
 * without a network hop, and `runtime.fork()` produces identical logged-in
 * sessions. Actions are element-first: pass a ref from `snapshot()` (`"e3"`)
 * or a `{by, value}` selector; the runtime resolves, checks actionability,
 * dispatches, and waits for the page to settle before returning. Coordinates
 * work too when the surface isn't an element (canvas, WebGL).
 */

import { GravixLayerInvalidArgumentError } from '../../core/errors.js';
import { asRecord, bool, num, str } from '../../core/parse.js';
import { iterSSEJson } from '../../core/sse.js';
import type { RequestOptions } from '../../core/transport.js';
import { SERVICES } from '../../core/url.js';
import { assertRuntimeId } from '../../core/validate.js';
import { APIResource } from '../resource.js';
import { parsePresence, type Presence } from './display.js';

/** Percent-encode one URL path segment — caller-supplied ids (browser,
 * target, download) must never carry `/`, `?` or `#` into a path. */
function seg(id: string): string {
  return encodeURIComponent(id);
}

/** One page/frame in the browser. */
export interface BrowserTargetInfo {
  readonly targetId: string;
  readonly url: string;
  readonly title: string;
  readonly type: string;
  readonly active: boolean;
  readonly loading: boolean;
  /** Owning context — empty for the default context. */
  readonly contextId?: string;
}

/** A browser session. */
export interface BrowserInfo {
  readonly browserId: string;
  readonly engine: string;
  readonly version: string;
  readonly headless: boolean;
  readonly state: string;
  readonly targets: readonly BrowserTargetInfo[];
  /** Live-view takeover mode: `shared` | `human` | `agent`. Status only. */
  readonly controlMode?: string;
  /** Live-view presence roster — viewers plus the agent pointer slot. */
  readonly viewers?: readonly Presence[];
}

/** One interactable element in a snapshot digest. */
export interface SnapshotElement {
  readonly ref: string;
  readonly tag: string;
  readonly role: string;
  readonly name: string;
  readonly rect: { x: number; y: number; w: number; h: number };
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly href: string;
  readonly inputType: string;
  readonly text: string;
}

/** The element digest — the model's ground truth for targeting. */
export interface BrowserSnapshot {
  readonly url: string;
  readonly title: string;
  readonly viewport: { width: number; height: number };
  readonly rev: string;
  readonly elements: readonly SnapshotElement[];
}

/** Per-field outcome of a `fill_form` batch entry. */
export interface FieldResult {
  /** Index into the request's fields array. */
  readonly field: number;
  readonly ok: boolean;
  /** Resolution or actionability failure detail when `ok` is false. */
  readonly error: string;
}

/** Result of a mutating action. */
export interface ActionResult {
  readonly ok: boolean;
  readonly navigated: boolean;
  readonly settled: boolean;
  readonly url: string;
  /** @deprecated Actionability failures are `409` errors naming the failed
   * check; this field stays on the wire for compatibility and is always
   * empty on success. */
  readonly reason: string;
  /** What stopped a multi-step input early (`dialog`) — empty when the
   * batch ran to completion. */
  readonly interruptedBy?: string;
  /** Steps completed of `progressTotal` before an interruption. */
  readonly progress?: number;
  readonly progressTotal?: number;
  /** Per-field outcomes of a `fill_form` batch. */
  readonly fieldResults?: FieldResult[];
  /** The exactly-once command handle (the idempotency key) — set when the
   * action ran with one. */
  readonly commandId?: string;
  /** Execution state — `running` for an accepted async action, `done` /
   * `error` terminal. Undefined on a synchronous success for backward
   * compatibility with pre-async callers. */
  readonly state?: string;
}

/** A download entry. */
export interface BrowserDownload {
  readonly id: string;
  readonly filename: string;
  readonly path: string;
  readonly bytes: number;
  readonly state: string;
  readonly mime: string;
  readonly url: string;
}

/**
 * An element target: a ref string, `{x, y}` coords, or the full selector.
 * `by` is `ref`|`css`|`role`|`text`|`xpath`|`coords`|`frame`; `pierce`
 * crosses shadow DOM; `inner` nests the element inside a `frame` target.
 */
export type ElementTarget =
  | string
  | { x: number; y: number }
  | {
      /** `label` resolves through `<label>` control forwarding and
       * aria-label(ledby); `text` matches the innermost element carrying the
       * string, never a container echoing it. `css`/`text`/`label`/
       * `placeholder`/`alt`/`title`/`testid` accept `attrs.nth` (0-based,
       * document order) to pick a later match instead of the first.
       * `testid` matching is always exact. */
      by:
        | 'ref'
        | 'css'
        | 'role'
        | 'text'
        | 'xpath'
        | 'label'
        | 'placeholder'
        | 'alt'
        | 'title'
        | 'testid'
        | 'coords'
        | 'frame';
      value?: string;
      attrs?: Record<string, string>;
      exact?: boolean;
      inner?: ElementTarget;
      pierce?: boolean;
    };

/**
 * Coherent device persona — user agent, client hints, platform, locale,
 * timezone, geolocation and mobile applied consistently as a set.
 */
export interface BrowserFingerprint {
  userAgent?: string;
  platform?: string;
  uaFullVersion?: string;
  locale?: string;
  timezoneId?: string;
  geolocationLat?: number;
  geolocationLon?: number;
  geolocationAccuracy?: number;
  mobile?: boolean;
  /** Hardware coherence block — generated personas draw these as one
   * correlated tuple; explicit claims override per field. */
  screenWidth?: number;
  screenHeight?: number;
  devicePixelRatio?: number;
  hardwareConcurrency?: number;
  deviceMemoryGb?: number;
  webglVendor?: string;
  webglRenderer?: string;
  colorDepth?: number;
}

/** Options for {@link RuntimeBrowser.open}. */
export interface BrowserOpenOptions extends RequestOptions {
  engine?: 'chromium' | 'firefox';
  /** Default false — the window is on the runtime's display. */
  headless?: boolean;
  profileDir?: string;
  args?: string[];
  url?: string;
  /** `"handoff"` transfers live control to a human when a captcha is detected. */
  captchaPolicy?: 'handoff';
  /** Arms autonomous captcha solving for the browser's lifetime. The key is
   * a vault secret reference — never the key material itself. Either a vendor
   * preset or an explicit endpoint. */
  captchaSolver?: { keySecretRef: string; vendor?: string; endpoint?: string };
  /** Coherent device persona for the default context. */
  fingerprint?: BrowserFingerprint;
  /** Resource-type blocklist for the browser's lifetime — values from
   * `image|media|font|stylesheet`. Proxied egress is metered bandwidth, so
   * dropping heavy passive resource classes is the largest cost lever a
   * session has. */
  blockResources?: string[];
  /** HTTP message-signatures identity: when set, every outbound request
   * carries verifiable automation-identity signature headers. The URL is
   * where the deployment publishes its key directory. */
  signAgentUrl?: string;
  /** ed25519 signing seed (base64, 32 bytes). Empty means ephemeral — a
   * keypair is generated for the browser's lifetime and the public key is
   * reported on the browser info for directory publication. */
  signKeySeed?: string;
  /** Persona seed — any nonempty string deterministically generates a
   * coherent device persona. Same seed, same persona; explicit fingerprint
   * fields win over generated values. */
  persona?: string;
  /** Install the automation-surface hygiene init script on every document. */
  stealth?: boolean;
  /** Comma-separated main-frame navigation allowlist — empty = unrestricted. */
  allowedDomains?: string;
  /** Accept invalid certificates — test environments only, never production. */
  ignoreCertErrors?: boolean;
  /** Operator key-value labels attached to the browser. */
  metadata?: Record<string, string>;
}

/** Options for {@link RuntimeBrowser.navigate}. */
export interface NavigateOptions extends RequestOptions {
  targetId?: string;
  /** `load` (default), `domcontentloaded`, `commit`, `networkidle`. */
  waitUntil?: 'load' | 'domcontentloaded' | 'commit' | 'networkidle';
  timeoutMs?: number;
}

/** Options for {@link RuntimeBrowser.screenshot}. */
export interface BrowserScreenshotOptions extends RequestOptions {
  targetId?: string;
  format?: 'png' | 'jpeg';
  /** Capture the scrollable page, not just the viewport. */
  fullPage?: boolean;
  /** Clip to an element's box. */
  element?: ElementTarget;
  /** JPEG quality 0–100 — ignored for PNG. */
  quality?: number;
  /** Block until pixel-stable before capturing. */
  waitStableMs?: number;
  timeoutMs?: number;
}

/** Shared shape for element-action options. */
export interface ActionOptions extends RequestOptions {
  targetId?: string;
  /** Wait for the page to settle after the action (default true). */
  settle?: boolean;
  settleTimeoutMs?: number;
  /** Skip the actionability gate. */
  force?: boolean;
  /** Exactly-once key, scoped to the browser. A duplicate delivery — same
   * key, same browser, within the retention window — returns the original
   * command's outcome instead of re-executing; retried with different
   * parameters the key fails loudly. */
  idempotencyKey?: string;
  /** Execution mode — presence-tracked: leave undefined for synchronous
   * behavior; explicit `false` returns after acceptance with state
   * `running` and the outcome is collected through `actionStatus`.
   * Requires an `idempotencyKey` — async without idempotency is
   * retry-unsafe. */
  wait?: boolean;
  /** Bound on target resolution (ms). */
  targetTimeoutMs?: number;
}

function fingerprintBody(f: BrowserFingerprint): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (f.userAgent !== undefined) out['user_agent'] = f.userAgent;
  if (f.platform !== undefined) out['platform'] = f.platform;
  if (f.uaFullVersion !== undefined) out['ua_full_version'] = f.uaFullVersion;
  if (f.locale !== undefined) out['locale'] = f.locale;
  if (f.timezoneId !== undefined) out['timezone_id'] = f.timezoneId;
  if (f.geolocationLat !== undefined) out['geolocation_lat'] = f.geolocationLat;
  if (f.geolocationLon !== undefined) out['geolocation_lon'] = f.geolocationLon;
  if (f.geolocationAccuracy !== undefined) out['geolocation_accuracy'] = f.geolocationAccuracy;
  if (f.mobile !== undefined) out['mobile'] = f.mobile;
  if (f.screenWidth !== undefined) out['screen_width'] = f.screenWidth;
  if (f.screenHeight !== undefined) out['screen_height'] = f.screenHeight;
  if (f.devicePixelRatio !== undefined) out['device_pixel_ratio'] = f.devicePixelRatio;
  if (f.hardwareConcurrency !== undefined) out['hardware_concurrency'] = f.hardwareConcurrency;
  if (f.deviceMemoryGb !== undefined) out['device_memory_gb'] = f.deviceMemoryGb;
  if (f.webglVendor !== undefined) out['webgl_vendor'] = f.webglVendor;
  if (f.webglRenderer !== undefined) out['webgl_renderer'] = f.webglRenderer;
  if (f.colorDepth !== undefined) out['color_depth'] = f.colorDepth;
  return out;
}

function normTarget(t: ElementTarget | undefined): unknown {
  if (t === undefined) return undefined;
  if (typeof t === 'string') return { by: 'ref', value: t };
  if (typeof t === 'object' && 'x' in t && 'y' in t) {
    return { by: 'coords', attrs: { x: String(t.x), y: String(t.y) } };
  }
  return t;
}

/** One browser event from the `events` stream. */
export interface BrowserEvent {
  /** Monotonic sequence — resume strictly after it via `since`/`Last-Event-ID`. */
  readonly seq: number;
  readonly kind: string;
  readonly targetId: string;
  /** Event time in microseconds since epoch. */
  readonly usec: number;
  readonly detail: Record<string, unknown>;
}

/** An isolated browser context (separate cookie/storage jars). */
export interface BrowserContext {
  readonly contextId: string;
  readonly proxy: string;
  readonly targetCount: number;
  readonly createdUsec: number;
}

function parseBrowserEvent(v: unknown): BrowserEvent {
  const r = asRecord(v);
  return {
    seq: num(r, 'seq'),
    kind: str(r, 'kind'),
    targetId: str(r, 'target_id'),
    usec: num(r, 'usec'),
    detail: asRecord(r.detail ?? {}),
  };
}

function parseContext(v: unknown): BrowserContext {
  const r = asRecord(v);
  return {
    contextId: str(r, 'context_id'),
    proxy: r.proxy == null ? '' : str(r, 'proxy'),
    targetCount: r.target_count == null ? 0 : num(r, 'target_count'),
    createdUsec: r.created_usec == null ? 0 : num(r, 'created_usec'),
  };
}

function parseTargetInfo(v: unknown): BrowserTargetInfo {
  const r = asRecord(v);
  return {
    targetId: str(r, 'target_id'),
    url: str(r, 'url'),
    title: str(r, 'title'),
    type: str(r, 'type'),
    active: bool(r, 'active'),
    loading: bool(r, 'loading'),
    contextId: r.context_id == null ? undefined : str(r, 'context_id'),
  };
}

function parseInfo(v: unknown): BrowserInfo {
  const r = asRecord(v);
  const targets = Array.isArray(r.targets) ? r.targets.map(parseTargetInfo) : [];
  return {
    browserId: str(r, 'browser_id'),
    engine: str(r, 'engine'),
    version: str(r, 'version'),
    headless: bool(r, 'headless'),
    state: str(r, 'state'),
    targets,
    controlMode: r.control_mode == null ? undefined : str(r, 'control_mode'),
    viewers: Array.isArray(r.viewers) ? r.viewers.map(parsePresence) : undefined,
  };
}

function parseAction(v: unknown): ActionResult {
  const r = asRecord(v);
  const results = Array.isArray(r.field_results) ? r.field_results : undefined;
  return {
    ok: bool(r, 'ok'),
    navigated: bool(r, 'navigated'),
    settled: bool(r, 'settled'),
    url: str(r, 'url'),
    reason: str(r, 'reason'),
    ...(r.interrupted_by ? { interruptedBy: str(r, 'interrupted_by') } : {}),
    ...(typeof r.progress === 'number' && r.progress > 0 ? { progress: num(r, 'progress') } : {}),
    ...(typeof r.progress_total === 'number' && r.progress_total > 0
      ? { progressTotal: num(r, 'progress_total') }
      : {}),
    ...(results?.length
      ? {
          fieldResults: results.map((f) => {
            const fr = asRecord(f);
            return { field: num(fr, 'field'), ok: bool(fr, 'ok'), error: str(fr, 'error') };
          }),
        }
      : {}),
    ...(r.command_id ? { commandId: str(r, 'command_id') } : {}),
    ...(r.state ? { state: str(r, 'state') } : {}),
  };
}

function parseDownload(v: unknown): BrowserDownload {
  const r = asRecord(v);
  return {
    id: str(r, 'id'),
    filename: str(r, 'filename'),
    path: str(r, 'path'),
    bytes: num(r, 'bytes'),
    state: str(r, 'state'),
    mime: str(r, 'mime'),
    url: str(r, 'url'),
  };
}

/** `client.runtime.browser` — the semantic plane. */
/**
 * Semantic browser control — lifecycle, navigation, actions, contexts,
 * downloads, recordings, and the async-execution control plane.
 *
 * Design note — the `POST .../browser/{bid}/mcp` endpoint is deliberately
 * not exposed here. That route is a protocol adaptation of the browser tool
 * surface for MCP-native clients (agent runtimes speaking JSON-RPC), not a
 * capability: every one of its tools maps 1:1 onto operations this resource
 * already exposes in typed, first-class form. Calling through it would give
 * SDK users strictly less — untyped JSON-RPC envelopes instead of typed
 * methods, presence semantics, and validation. SDKs model capabilities, not
 * protocol bindings. A raw passthrough for users building MCP gateways is a
 * documented deferred decision, not an oversight.
 */
export class RuntimeBrowser extends APIResource {
  /** The default browser per runtime — opened on first `goto`/`ensure` use. */
  private readonly defaultBrowser = new Map<string, string>();

  /** The runtime's default browser — auto-opens on first use. */
  private async ensure(runtimeId: string): Promise<string> {
    let bid = this.defaultBrowser.get(runtimeId);
    if (!bid) {
      bid = (await this.open(runtimeId)).browserId;
      this.defaultBrowser.set(runtimeId, bid);
    }
    return bid;
  }

  /** Auto-opens a browser if needed and navigates it — the simple path. */
  async goto(
    runtimeId: string,
    url: string,
    options: NavigateOptions = {},
  ): ReturnType<RuntimeBrowser['navigate']> {
    assertRuntimeId(runtimeId);
    const bid = await this.ensure(runtimeId);
    try {
      return await this.navigate(runtimeId, bid, url, options);
    } catch (e) {
      // A remembered browser that died is a dead cache entry — evict,
      // reopen, retry once.
      if ((e as { status?: number }).status !== 404 || this.defaultBrowser.get(runtimeId) !== bid)
        throw e;
      this.defaultBrowser.delete(runtimeId);
      return this.navigate(runtimeId, await this.ensure(runtimeId), url, options);
    }
  }

  // -- lifecycle ---------------------------------------------------------------

  /** Open a browser. Headed by default — the window is on the runtime's display. */
  async open(runtimeId: string, options: BrowserOpenOptions = {}): Promise<BrowserInfo> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      profileDir,
      engine,
      headless,
      captchaPolicy,
      captchaSolver,
      fingerprint,
      blockResources,
      signAgentUrl,
      signKeySeed,
      persona,
      stealth,
      allowedDomains,
      ignoreCertErrors,
      metadata,
      ...rest
    } = options;
    return parseInfo(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/browser/open`,
          service: SERVICES.agents,
          body: {
            ...rest,
            engine: engine ?? 'chromium',
            headless: headless ?? false,
            profile_dir: profileDir,
            ...(captchaPolicy ? { captcha_policy: captchaPolicy } : {}),
            ...(captchaSolver
              ? {
                  captcha_solver: {
                    key_secret_ref: captchaSolver.keySecretRef,
                    ...(captchaSolver.vendor ? { vendor: captchaSolver.vendor } : {}),
                    ...(captchaSolver.endpoint ? { endpoint: captchaSolver.endpoint } : {}),
                  },
                }
              : {}),
            ...(fingerprint ? { fingerprint: fingerprintBody(fingerprint) } : {}),
            ...(blockResources?.length ? { block_resources: blockResources } : {}),
            ...(signAgentUrl ? { sign_agent_url: signAgentUrl } : {}),
            ...(signKeySeed ? { sign_key_seed: signKeySeed } : {}),
            ...(persona ? { persona } : {}),
            ...(stealth ? { stealth: true } : {}),
            ...(allowedDomains ? { allowed_domains: allowedDomains } : {}),
            ...(ignoreCertErrors ? { ignore_cert_errors: true } : {}),
            ...(metadata ? { metadata } : {}),
          },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Close a browser session. */
  async close(runtimeId: string, browserId: string, options: RequestOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    if (this.defaultBrowser.get(runtimeId) === browserId) {
      this.defaultBrowser.delete(runtimeId);
    }
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/close`,
      service: SERVICES.agents,
      options,
    });
  }

  /** List the runtime's browsers. */
  async list(runtimeId: string, options: RequestOptions = {}): Promise<BrowserInfo[]> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/browser`,
        service: SERVICES.agents,
        options,
      }),
    );
    return Array.isArray(r.browsers) ? r.browsers.map(parseInfo) : [];
  }

  /** Browser status (`{browser_id, state, targets}`). */
  async status(
    runtimeId: string,
    browserId: string,
    options: RequestOptions = {},
  ): Promise<BrowserInfo> {
    assertRuntimeId(runtimeId);
    return parseInfo(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `runtime/${runtimeId}/browser/${seg(browserId)}/status`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  // -- navigation ---------------------------------------------------------------

  /** Navigate a target; returns once the page settles. */
  async navigate(
    runtimeId: string,
    browserId: string,
    url: string,
    options: NavigateOptions = {},
  ): Promise<{ url: string; title: string; status: number; navigated: boolean; settled: boolean }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, targetId, waitUntil, timeoutMs } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/navigate`,
        service: SERVICES.agents,
        body: {
          target_id: targetId ?? '',
          url,
          wait_until: waitUntil ?? 'load',
          timeout_ms: timeoutMs,
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return {
      url: str(r, 'url'),
      title: str(r, 'title'),
      status: num(r, 'status'),
      navigated: bool(r, 'navigated'),
      settled: bool(r, 'settled'),
    };
  }

  /** History back/forward/reload — and `activate` to bring a tab to front. */
  async command(
    runtimeId: string,
    browserId: string,
    verb: 'back' | 'forward' | 'reload' | 'activate',
    targetId = '',
    options: RequestOptions = {},
  ): Promise<BrowserTargetInfo> {
    assertRuntimeId(runtimeId);
    return parseTargetInfo(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/browser/${seg(browserId)}/${seg(verb)}`,
          service: SERVICES.agents,
          body: { target_id: targetId, verb },
          options,
        }),
      ),
    );
  }

  async back(runtimeId: string, browserId: string, targetId = '', options: RequestOptions = {}) {
    return this.command(runtimeId, browserId, 'back', targetId, options);
  }

  async forward(runtimeId: string, browserId: string, targetId = '', options: RequestOptions = {}) {
    return this.command(runtimeId, browserId, 'forward', targetId, options);
  }

  async reload(runtimeId: string, browserId: string, targetId = '', options: RequestOptions = {}) {
    return this.command(runtimeId, browserId, 'reload', targetId, options);
  }

  async activate(
    runtimeId: string,
    browserId: string,
    targetId: string,
    options: RequestOptions = {},
  ) {
    return this.command(runtimeId, browserId, 'activate', targetId, options);
  }

  // -- observation ---------------------------------------------------------------

  /** Page screenshot — viewport default, `fullPage` or `element` scoped. Base64 data. */
  async screenshot(
    runtimeId: string,
    browserId: string,
    options: BrowserScreenshotOptions = {},
  ): Promise<{ data: string; format: string; width: number; height: number }> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      targetId,
      format,
      fullPage,
      element,
      quality,
      waitStableMs,
      timeoutMs,
    } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/screenshot`,
        service: SERVICES.agents,
        body: {
          target_id: targetId ?? '',
          format: format ?? 'png',
          full_page: fullPage ?? false,
          quality,
          element: normTarget(element),
          wait_stable_ms: waitStableMs,
          timeout_ms: timeoutMs,
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return {
      data: str(r, 'data'),
      format: str(r, 'format'),
      width: num(r, 'width'),
      height: num(r, 'height'),
    };
  }

  /** Interactable-element digest — feed this to the model for targeting. */
  async snapshot(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      targetId?: string;
      viewportOnly?: boolean;
      diff?: string;
      filterRole?: string;
      filterName?: string;
    } = {},
  ): Promise<BrowserSnapshot> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      targetId,
      viewportOnly,
      diff,
      filterRole,
      filterName,
    } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/snapshot`,
        service: SERVICES.agents,
        body: {
          target_id: targetId ?? '',
          viewport_only: viewportOnly ?? true,
          diff: diff ?? '',
          filter_role: filterRole ?? '',
          filter_name: filterName ?? '',
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    const vp = asRecord(r.viewport);
    const elements = Array.isArray(r.elements)
      ? r.elements.map((e) => {
          const el = asRecord(e);
          const rect = asRecord(el.rect);
          return {
            ref: str(el, 'ref'),
            tag: str(el, 'tag'),
            role: str(el, 'role'),
            name: str(el, 'name'),
            rect: { x: num(rect, 'x'), y: num(rect, 'y'), w: num(rect, 'w'), h: num(rect, 'h') },
            enabled: bool(el, 'enabled'),
            visible: bool(el, 'visible'),
            href: str(el, 'href'),
            inputType: str(el, 'input_type'),
            text: str(el, 'text'),
          };
        })
      : [];
    return {
      url: str(r, 'url'),
      title: str(r, 'title'),
      viewport: { width: num(vp, 'width'), height: num(vp, 'height') },
      rev: str(r, 'rev'),
      elements,
    };
  }

  /** The escape hatch: run JavaScript in the page. */
  async evaluate(
    runtimeId: string,
    browserId: string,
    expression: string,
    options: RequestOptions & {
      targetId?: string;
      awaitPromise?: boolean;
      timeoutMs?: number;
      /** `isolated` (default) or `main` — the JavaScript world to run in. */
      world?: 'isolated' | 'main';
    } = {},
  ): Promise<{ value: unknown; error: string; isError: boolean }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, targetId, awaitPromise, timeoutMs, world } =
      options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/evaluate`,
        service: SERVICES.agents,
        body: {
          target_id: targetId ?? '',
          expression,
          await_promise: awaitPromise ?? true,
          timeout_ms: timeoutMs ?? 30_000,
          world: world ?? 'isolated',
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    // `value` arrives as parsed JSON — numbers/objects/booleans pass through.
    return { value: r['value'], error: str(r, 'error'), isError: bool(r, 'is_error') };
  }

  // -- actions ---------------------------------------------------------------

  private async act(
    runtimeId: string,
    browserId: string,
    verb: string,
    body: Record<string, unknown>,
    options: ActionOptions,
  ): Promise<ActionResult> {
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      targetId,
      settle,
      settleTimeoutMs,
      force,
      targetTimeoutMs,
      idempotencyKey,
      wait,
    } = options;
    if (wait === false && !idempotencyKey) {
      throw new GravixLayerInvalidArgumentError(
        'wait: false requires an idempotencyKey — async execution without ' +
          'idempotency is retry-unsafe: a retried action would execute twice.',
      );
    }
    return parseAction(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/browser/${seg(browserId)}/actions/${seg(verb)}`,
          service: SERVICES.agents,
          body: {
            ...body,
            verb,
            target_id: targetId ?? '',
            settle: settle ?? true,
            settle_timeout_ms: settleTimeoutMs,
            force: force ?? false,
            target_timeout_ms: targetTimeoutMs,
            // Presence-tracked: absent stays absent so the server keeps
            // legacy synchronous behavior.
            ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
            ...(wait !== undefined ? { wait } : {}),
          },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Click an element (ref/selector/coords) — resolve, actionability, dispatch, settle. */
  async click(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions & { button?: 'left' | 'right' | 'middle'; clickCount?: number } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { button, clickCount, ...rest } = options;
    return this.act(
      runtimeId,
      browserId,
      'click',
      { target: normTarget(target), button: button ?? 'left', click_count: clickCount ?? 1 },
      rest,
    );
  }

  /** Double-click an element. */
  async dblclick(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions & { button?: 'left' | 'right' | 'middle' } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { button, ...rest } = options;
    return this.act(
      runtimeId,
      browserId,
      'dblclick',
      { target: normTarget(target), button: button ?? 'left' },
      rest,
    );
  }

  /** Move the pointer onto an element (triggers :hover / tooltips). */
  async hover(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(runtimeId, browserId, 'hover', { target: normTarget(target) }, options);
  }

  /** Clear + insert text. `secretRef` types from the secrets store — the value
   *  never crosses the client. */
  async fill(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions & { text?: string; secretRef?: string; totpSeed?: string } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { text, secretRef, totpSeed, ...rest } = options;
    return this.act(
      runtimeId,
      browserId,
      'fill',
      {
        target: normTarget(target),
        ...(secretRef ? { secret_ref: secretRef } : { text: text ?? '' }),
        // RFC 6238 seed — the code is derived at the point of use and never
        // appears in any response, event, or log.
        ...(totpSeed ? { totp_seed: totpSeed } : {}),
      },
      rest,
    );
  }

  /** Type text into an element. */
  async type(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    text: string,
    options: ActionOptions & { delayMs?: number } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { delayMs, ...rest } = options;
    return this.act(
      runtimeId,
      browserId,
      'type',
      { target: normTarget(target), text, delay_ms: delayMs },
      rest,
    );
  }

  /** Press a named key. */
  async press(
    runtimeId: string,
    browserId: string,
    key: string,
    options: ActionOptions & { target?: ElementTarget } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { target, ...rest } = options;
    return this.act(runtimeId, browserId, 'press', { key, target: normTarget(target) }, rest);
  }

  /** Press a chord. */
  async hotkey(
    runtimeId: string,
    browserId: string,
    keys: string[],
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(runtimeId, browserId, 'hotkey', { keys }, options);
  }

  /** Scroll — page-level, or the element's box when targeted. */
  async scroll(
    runtimeId: string,
    browserId: string,
    options: ActionOptions & { target?: ElementTarget; dx?: number; dy?: number } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { target, dx, dy, ...rest } = options;
    return this.act(
      runtimeId,
      browserId,
      'scroll',
      { target: normTarget(target), dx: dx ?? 0, dy: dy ?? 0 },
      rest,
    );
  }

  // -- dialogs / downloads / pdf / view ---------------------------------------------------------------

  /** Answer a pending alert/confirm/prompt (`promptText` fills prompt
   *  dialogs). `autoDismiss: true` instead restores auto-dismiss policy and
   *  clears any pending dialog. */
  async dialog(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      accept?: boolean;
      promptText?: string;
      autoDismiss?: boolean;
      targetId?: string;
    } = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, accept, promptText, autoDismiss, targetId } =
      options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/dialog`,
      service: SERVICES.agents,
      body: {
        target_id: targetId ?? '',
        accept: accept ?? true,
        prompt_text: promptText ?? '',
        auto_dismiss: autoDismiss ?? false,
      },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** List targets, or open one (`url` non-empty → new tab). */
  async targets(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { url?: string; activate?: boolean; contextId?: string } = {},
  ): Promise<{ targetId: string; targets: readonly BrowserTargetInfo[] }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, url, activate, contextId } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/targets`,
        service: SERVICES.agents,
        body: {
          url: url ?? '',
          activate: activate ?? true,
          ...(contextId !== undefined ? { context_id: contextId } : {}),
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return {
      targetId: str(r, 'target_id'),
      targets: Array.isArray(r.targets) ? r.targets.map(parseTargetInfo) : [],
    };
  }

  /** List downloads; `waitName` blocks until that file lands. */
  async downloads(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      waitName?: string;
      timeoutMs?: number;
      /** Substring match on filename/url — empty = all. */
      filter?: string;
      /** `in_progress` | `completed` | `canceled` — empty = all. */
      state?: 'in_progress' | 'completed' | 'canceled';
      /** Pagination page size — 0 = all. */
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<BrowserDownload[]> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      waitName,
      timeoutMs,
      filter,
      state,
      limit,
      offset,
    } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/downloads`,
        service: SERVICES.agents,
        body: {
          wait_name: waitName ?? '',
          timeout_ms: timeoutMs ?? 0,
          ...(filter ? { filter } : {}),
          ...(state ? { state } : {}),
          ...(limit ? { limit } : {}),
          ...(offset ? { offset } : {}),
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return Array.isArray(r.downloads) ? r.downloads.map(parseDownload) : [];
  }

  /** Get a download's bytes (base64 in `data`). `wantChecksum` includes the file's SHA-256. */
  async download(
    runtimeId: string,
    browserId: string,
    downloadId: string,
    options: RequestOptions & { metaOnly?: boolean; wantChecksum?: boolean } = {},
  ): Promise<{ entry: BrowserDownload | null; data: string | null; sha256: string | null }> {
    assertRuntimeId(runtimeId);
    const { metaOnly, wantChecksum, ...rest } = options;
    const qs = [
      ...(metaOnly ? ['meta_only=true'] : []),
      ...(wantChecksum ? ['want_checksum=true'] : []),
    ];
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/downloads/${seg(downloadId)}${qs.length ? `?${qs.join('&')}` : ''}`,
        service: SERVICES.agents,
        options: rest,
      }),
    );
    return {
      entry: r.entry ? parseDownload(r.entry) : null,
      data: typeof r.data === 'string' ? r.data : null,
      sha256: typeof r.sha256 === 'string' ? r.sha256 : null,
    };
  }

  /** Render a target to PDF (invoices, reports). Base64 data. */
  async pdf(
    runtimeId: string,
    browserId: string,
    targetId: string,
    options: RequestOptions & {
      landscape?: boolean;
      printBackground?: boolean;
      pageRanges?: string;
      paperWidthIn?: number;
      paperHeightIn?: number;
      marginsIn?: { top?: number; bottom?: number; left?: number; right?: number };
    } = {},
  ): Promise<{ data: string; format: string }> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      landscape,
      printBackground,
      pageRanges,
      paperWidthIn,
      paperHeightIn,
      marginsIn,
    } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/targets/${seg(targetId)}/pdf`,
        service: SERVICES.agents,
        body: {
          landscape: landscape ?? false,
          print_background: printBackground ?? true,
          page_ranges: pageRanges ?? '',
          paper_width_in: paperWidthIn ?? 0,
          paper_height_in: paperHeightIn ?? 0,
          margin_top_in: marginsIn?.top ?? 0,
          margin_bottom_in: marginsIn?.bottom ?? 0,
          margin_left_in: marginsIn?.left ?? 0,
          margin_right_in: marginsIn?.right ?? 0,
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return { data: str(r, 'data'), format: str(r, 'format') };
  }

  /**
   * Live view endpoint — headed streams the display socket, headless the page
   * screencast. `browserUrl` carries a fresh auth token — every call mints
   * one, so repeat calls always return a working link (each mint invalidates
   * the previous token; already-open viewers keep their live sockets).
   * `rotateToken` is accepted but no longer needed. `role: 'watch'` mints a
   * view-only link: `viewToken`/`watchUrl` carry a `vt=` capability that
   * sees frames but can never inject input. Headed browsers ride the
   * display's token-gated feed, where `vt=` is required.
   */
  async view(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      targetId?: string;
      fps?: number;
      quality?: number;
      role?: 'control' | 'watch';
      rotateToken?: boolean;
    } = {},
  ): Promise<{
    url: string;
    browserUrl: string;
    /** `browserUrl` with the role token composed in — ready to open. */
    watchUrl: string;
    port: number;
    viewToken?: string;
    expiresAt?: string;
  }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, targetId, role, rotateToken, ...rest } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/view`,
        service: SERVICES.agents,
        body: {
          target_id: targetId ?? '',
          rotate_token: rotateToken,
          ...(role ? { role } : {}),
          ...rest,
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    const browserUrl = str(r, 'browser_url');
    // `vt=` on the WS upgrade carries the minted role — compose it so a
    // shared URL can never arrive un-tokened. Headed feeds require it;
    // headless feeds assert the role when present (absent = control).
    const viewToken = typeof r.view_token === 'string' && r.view_token ? r.view_token : undefined;
    return {
      url: str(r, 'url'),
      browserUrl,
      watchUrl:
        viewToken && browserUrl
          ? `${browserUrl}${browserUrl.includes('?') ? '&' : '?'}vt=${viewToken}`
          : browserUrl,
      port: num(r, 'port'),
      viewToken,
      expiresAt: typeof r.expires_at === 'string' ? r.expires_at : undefined,
    };
  }

  /**
   * Set the live-view takeover mode — same contract as the display plane:
   * `shared` (both sides may drive), `human` (only the human viewer; agent
   * `Action` calls reject with a precondition error), or `agent` (viewer
   * input is dropped). A human operator takes over with `human` and hands
   * back with `shared`/`agent`.
   */
  async viewControl(
    runtimeId: string,
    browserId: string,
    mode: 'shared' | 'human' | 'agent',
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/view/control`,
      service: SERVICES.agents,
      body: { mode },
      options,
    });
  }

  /**
   * Stream browser events (page lifecycle, console, network, dialogs) as
   * server-sent events. `since`/`lastEventId` resume strictly after a
   * sequence number; `waitMs` bounds each long-poll page (server default
   * 25s, max 30s — pages chain without replay or drops).
   */
  async *events(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { since?: number; lastEventId?: string; waitMs?: number } = {},
  ): AsyncGenerator<BrowserEvent, void, undefined> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, since, lastEventId, waitMs } = options;
    const query: Record<string, string | number> = {};
    if (since !== undefined) query.since = since;
    if (waitMs !== undefined) query.wait_ms = waitMs;
    const headers: Record<string, string> = {};
    if (lastEventId !== undefined) headers['Last-Event-ID'] = lastEventId;

    const stream = await this.http.requestStream({
      method: 'GET',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/events`,
      service: SERVICES.agents,
      query,
      options: { signal, requestTimeoutMs, maxRetries, headers },
    });

    for await (const payload of iterSSEJson<Record<string, unknown>>(stream)) {
      yield parseBrowserEvent(payload);
    }
  }

  /**
   * Open an isolated browser context (separate cookie/storage jars) → its
   * `contextId`. `proxy` is a proxy server URL; `storageState` seeds the
   * context in the Playwright-compatible `{cookies, origins}` shape.
   */
  async contextCreate(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      proxy?: string;
      storageState?: Record<string, unknown>;
      /** Upstream proxy username. */
      proxyUsername?: string;
      /** Provider secret name holding the proxy password — resolved server-side. */
      proxyPasswordSecretRef?: string;
      /** Per-context device persona. */
      fingerprint?: BrowserFingerprint;
    } = {},
  ): Promise<BrowserContext> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      proxy,
      storageState,
      proxyUsername,
      proxyPasswordSecretRef,
      fingerprint,
    } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/context`,
        service: SERVICES.agents,
        body: {
          ...(proxy ? { proxy } : {}),
          ...(storageState !== undefined ? { storage_state: storageState } : {}),
          ...(proxyUsername ? { proxy_username: proxyUsername } : {}),
          ...(proxyPasswordSecretRef ? { proxy_password_secret_ref: proxyPasswordSecretRef } : {}),
          ...(fingerprint ? { fingerprint: fingerprintBody(fingerprint) } : {}),
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return parseContext(r);
  }

  /** List the browser's live contexts. */
  async contexts(
    runtimeId: string,
    browserId: string,
    options: RequestOptions = {},
  ): Promise<readonly BrowserContext[]> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/contexts`,
        service: SERVICES.agents,
        options,
      }),
    );
    const list = r.contexts;
    return Array.isArray(list) ? list.map(parseContext) : [];
  }

  /** Close an isolated context (the default context cannot be deleted). */
  async contextDelete(
    runtimeId: string,
    browserId: string,
    contextId: string,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'DELETE',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/context/${seg(contextId)}`,
      service: SERVICES.agents,
      options,
    });
  }

  /**
   * Export cookies + storage for a context in the Playwright-compatible
   * `{cookies, origins}` shape. An empty `contextId` (the default)
   * addresses the default context.
   */
  async storageExport(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { contextId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, contextId } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/storage/export`,
        service: SERVICES.agents,
        body: { context_id: contextId ?? '' },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return asRecord(r.storage_state ?? r);
  }

  /** Import a previously exported `{cookies, origins}` storage state. */
  async storageImport(
    runtimeId: string,
    browserId: string,
    storageState: Record<string, unknown>,
    options: RequestOptions & { contextId?: string } = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, contextId } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/storage/import`,
      service: SERVICES.agents,
      body: { context_id: contextId ?? '', storage_state: storageState },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  // -- form + advanced verbs ---------------------------------------------------

  /** Pick a `<select>` option by value, label text, or index. */
  async select(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    option: string,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(
      runtimeId,
      browserId,
      'select',
      { target: normTarget(target), option },
      options,
    );
  }

  /** Check a checkbox/radio — a real click, only when state differs. */
  async check(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(runtimeId, browserId, 'check', { target: normTarget(target) }, options);
  }

  /** Uncheck a checkbox — no-op when already unchecked. */
  async uncheck(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(runtimeId, browserId, 'uncheck', { target: normTarget(target) }, options);
  }

  /** Move DOM focus onto an element. */
  async focus(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(runtimeId, browserId, 'focus', { target: normTarget(target) }, options);
  }

  /** Remove DOM focus from an element. */
  async blur(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(runtimeId, browserId, 'blur', { target: normTarget(target) }, options);
  }

  /** Scroll an element into the viewport (nearest block/inline). */
  async scrollIntoView(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(
      runtimeId,
      browserId,
      'scroll_into_view',
      { target: normTarget(target) },
      options,
    );
  }

  /** Drag `target` onto `dropTarget` — stepped pointer move so intermediate
   * `dragover` handlers fire. */
  async dragTo(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    dropTarget: ElementTarget,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(
      runtimeId,
      browserId,
      'drag_to',
      { target: normTarget(target), drop_target: normTarget(dropTarget) },
      options,
    );
  }

  /** Set files on a `<input type=file>` element. `paths` are guest paths —
   * ship customer files first via the files API `write`. */
  async upload(
    runtimeId: string,
    browserId: string,
    target: ElementTarget,
    paths: readonly string[],
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    return this.act(
      runtimeId,
      browserId,
      'upload',
      { target: normTarget(target), paths: [...paths] },
      options,
    );
  }

  // -- emulation, network, auth ------------------------------------------------

  /** Apply emulation overrides to a target — viewport `{width, height,
   * scale}`, `geolocation` `{latitude, longitude, accuracy?}`, `timezone`
   * (IANA), `locale` (also sets accept-language), `userAgent`, `touch`,
   * `colorScheme` (`light`/`dark`). Only carried keys override; they persist
   * across target re-attach. */
  async emulate(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      targetId?: string;
      viewport?: { width: number; height: number; scale?: number };
      geolocation?: { latitude: number; longitude: number; accuracy?: number };
      timezone?: string;
      locale?: string;
      userAgent?: string;
      mobile?: boolean;
      touch?: boolean;
      colorScheme?: 'light' | 'dark';
      contextId?: string;
      clear?: boolean;
    } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      targetId,
      viewport,
      geolocation,
      timezone,
      locale,
      userAgent,
      mobile,
      touch,
      colorScheme,
      contextId,
      clear,
    } = options;
    const body: Record<string, unknown> = {};
    if (targetId) body.target_id = targetId;
    if (contextId) body.context_id = contextId;
    if (viewport !== undefined) {
      if (viewport.width) body.width = viewport.width;
      if (viewport.height) body.height = viewport.height;
      if (viewport.scale) body.device_scale_factor = viewport.scale;
    }
    if (geolocation !== undefined) {
      if (geolocation.latitude !== undefined) body.geolocation_lat = geolocation.latitude;
      if (geolocation.longitude !== undefined) body.geolocation_lon = geolocation.longitude;
      if (geolocation.accuracy !== undefined) body.geolocation_accuracy = geolocation.accuracy;
    }
    if (timezone) body.timezone_id = timezone;
    if (locale) body.locale = locale;
    if (userAgent) body.user_agent = userAgent;
    if (mobile !== undefined) body.mobile = mobile;
    if (touch !== undefined) body.touch = touch;
    if (colorScheme) body.color_scheme = colorScheme;
    if (clear) body.clear = true;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/emulate`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Install request-interception rules — each `{url_pattern, action:
   * "continue"|"block"|"mock", resource_type?, mock_status?, mock_headers?,
   * mock_body_b64?}`. Matching runs in the runtime; the network tap stays
   * off while no rules exist. */
  async intercept(
    runtimeId: string,
    browserId: string,
    rules: readonly Record<string, unknown>[],
    options: RequestOptions & { targetId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, targetId } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/intercept`,
        service: SERVICES.agents,
        body: { target_id: targetId ?? '', rules: [...rules] },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Remove interception rules — `ruleIds` for specific rules, empty clears all. */
  async interceptClear(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { ruleIds?: readonly string[]; targetId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, ruleIds, targetId } = options;
    const body: Record<string, unknown> = {};
    if (ruleIds && ruleIds.length) body.rule_ids = [...ruleIds];
    if (targetId) body.target_id = targetId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/intercept/clear`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Answer HTTP basic/digest challenges in-page. `secretRef` resolves the
   * password server-side; `clear` disarms the handler. */
  async auth(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & {
      username?: string;
      password?: string;
      secretRef?: string;
      clear?: boolean;
      targetId?: string;
    } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, username, password, secretRef, clear, targetId } =
      options;
    const body: Record<string, unknown> = {};
    if (username) body.username = username;
    if (secretRef) body.secret_ref = secretRef;
    else if (password) body.password = password;
    if (clear) body.clear = true;
    if (targetId) body.target_id = targetId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/auth`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  // -- extensions + CDP --------------------------------------------------------

  /** Hot-load an unpacked extension from a guest directory → `{extension_id}`. */
  async extensionLoad(
    runtimeId: string,
    browserId: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/extensions/load`,
        service: SERVICES.agents,
        body: { path },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Unload an extension by the id `extensionLoad` returned. */
  async extensionUnload(
    runtimeId: string,
    browserId: string,
    extensionId: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/extensions/unload`,
        service: SERVICES.agents,
        body: { extension_id: extensionId },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Start a tokened CDP WebSocket bridge → `{port, path, token}` — the
   * attach point for external drivers. Raw protocol semantics: the bridge
   * bypasses targeting/actionability. */
  async cdpEndpoint(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { port?: number; token?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, port, token } = options;
    const body: Record<string, unknown> = {};
    if (port) body.port = port;
    if (token) body.token = token;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/cdp_endpoint`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Tear down the CDP bridge. */
  async cdpEndpointStop(
    runtimeId: string,
    browserId: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/cdp_endpoint/stop`,
        service: SERVICES.agents,
        body: {},
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Start a tokened WebDriver-BiDi WebSocket endpoint → `{port, path, token}`
   * — the attach point for BiDi-speaking drivers. Same endpoint mechanics as
   * `cdpEndpoint`: token-gated, loopback on the runtime. */
  async bidiEndpoint(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { port?: number; token?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, port, token } = options;
    const body: Record<string, unknown> = {};
    if (port) body.port = port;
    if (token) body.token = token;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/bidi_endpoint`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Tear down the BiDi endpoint. */
  async bidiEndpointStop(
    runtimeId: string,
    browserId: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/bidi_endpoint/stop`,
        service: SERVICES.agents,
        body: {},
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Block until the browser's control mode becomes `mode` → `{mode}`. The
   * wait half of the human-handoff loop: a captcha handoff or an operator
   * taking control pauses agent input; this call is how the driver learns
   * the operator finished. `timeoutMs` 0 uses the server default (120s,
   * capped 1h); a timeout returns the live mode rather than an error. */
  async waitControl(
    runtimeId: string,
    browserId: string,
    mode: 'shared' | 'human' | 'agent',
    options: RequestOptions & { timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, timeoutMs } = options;
    const body: Record<string, unknown> = { mode };
    if (timeoutMs) body.timeout_ms = timeoutMs;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/wait_control`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Inject a solver-issued challenge token into the detected captcha widget
   * → `{injected, callback_fired, provider}`. Obtain the token from your
   * solver service for the sitekey/provider carried on the `captcha` event;
   * tokens are short-lived secrets and never appear in any response. Unknown
   * providers are refused — use the human-handoff loop (`waitControl`)
   * instead. */
  async captchaSolve(
    runtimeId: string,
    browserId: string,
    token: string,
    options: RequestOptions & { targetId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, targetId } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/captcha_solve`,
        service: SERVICES.agents,
        body: { token, target_id: targetId ?? '' },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Poll or block for an async command's outcome — the companion to actions
   * run with `wait: false`. `waitMs` 0 is a non-blocking poll; otherwise the
   * call long-polls to terminal state or the deadline. Returns the same
   * shape the action itself returns, with `state` running|done|error. */
  async actionStatus(
    runtimeId: string,
    browserId: string,
    commandId: string,
    options: RequestOptions & { waitMs?: number } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, waitMs } = options;
    const body: Record<string, unknown> = { command_id: commandId };
    if (waitMs) body.wait_ms = waitMs;
    return parseAction(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/browser/${seg(browserId)}/action_status`,
          service: SERVICES.agents,
          body,
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Cooperatively cancel a running command — the terminal record reads
   * `state` canceled with honest partial progress. Canceling a finished
   * command replays its terminal outcome; unknown handles error. */
  async actionCancel(
    runtimeId: string,
    browserId: string,
    commandId: string,
    options: RequestOptions & { graceMs?: number } = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, graceMs } = options;
    const body: Record<string, unknown> = { command_id: commandId };
    if (graceMs) body.grace_ms = graceMs;
    return parseAction(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/browser/${seg(browserId)}/action_cancel`,
          service: SERVICES.agents,
          body,
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** HTTP GET through the browser's own network stack — the browser's TLS
   * fingerprint, the context's cookie jar, and the proxy chain apply exactly
   * as they do to navigation. */
  async fetch(
    runtimeId: string,
    browserId: string,
    url: string,
    options: RequestOptions & {
      targetId?: string;
      timeoutMs?: number;
      maxBytes?: number;
      disableCache?: boolean;
    } = {},
  ): Promise<{
    success: boolean;
    status: number;
    headers: Record<string, string>;
    bodyBase64: string;
    truncated: boolean;
    error: string;
    bytesTotal: number;
  }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, targetId, timeoutMs, maxBytes, disableCache } =
      options;
    const body: Record<string, unknown> = { method: 'GET', url, target_id: targetId ?? '' };
    if (timeoutMs) body.timeout_ms = timeoutMs;
    if (maxBytes) body.max_bytes = maxBytes;
    if (disableCache) body.disable_cache = true;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/fetch`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return {
      success: r.success === true,
      status: typeof r.status === 'number' ? r.status : 0,
      headers: (r.headers as Record<string, string>) ?? {},
      bodyBase64: typeof r.body_base64 === 'string' ? r.body_base64 : '',
      truncated: r.truncated === true,
      error: typeof r.error === 'string' ? r.error : '',
      bytesTotal: typeof r.bytes_total === 'number' ? r.bytes_total : 0,
    };
  }

  /** Set declarative human-handoff triggers — kind is `captcha`, `dialog`,
   * `url`, or `selector`; `pattern` carries the url substring or css selector
   * for those kinds. The first match flips control to human and disarms
   * (one-shot). Replace semantics; an empty array clears. */
  async pauseRules(
    runtimeId: string,
    browserId: string,
    rules: Array<{ kind: 'captcha' | 'dialog' | 'url' | 'selector'; pattern?: string }>,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/browser/${seg(browserId)}/pause_rules`,
      service: SERVICES.agents,
      body: { rules },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Fill many fields in one call — every field resolved, actionability-gated,
   * and filled sharing a single settle. Each entry: `{target, text?,
   * secretValue?, allowedOrigins?, totpSeed?}`. Per-field outcomes ride
   * `field_results` in the response — one bad field does not block the rest;
   * a dialog interruption stops the batch honestly with partial progress. */
  async fillForm(
    runtimeId: string,
    browserId: string,
    fields: Array<{
      target: ElementTarget;
      text?: string;
      secretValue?: boolean;
      allowedOrigins?: string[];
      totpSeed?: string;
    }>,
    options: ActionOptions = {},
  ): Promise<ActionResult> {
    assertRuntimeId(runtimeId);
    const built = fields.map((f) => ({
      target: normTarget(f.target),
      ...(f.text !== undefined ? { text: f.text } : {}),
      ...(f.secretValue !== undefined ? { secret_value: f.secretValue } : {}),
      ...(f.allowedOrigins ? { allowed_origins: f.allowedOrigins } : {}),
      ...(f.totpSeed ? { totp_seed: f.totpSeed } : {}),
    }));
    return this.act(runtimeId, browserId, 'fill_form', { fields: built }, options);
  }

  // -- approvals ----------------------------------------------------------------

  /** Ask an operator for approval — parks until resolved or `timeoutMs`
   * lapses → `{approval_id, resolved, approved?}`. Resolve from another
   * call, or watch `approval_request` events. */
  async approvalRequest(
    runtimeId: string,
    browserId: string,
    message: string,
    options: RequestOptions & { timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, timeoutMs } = options;
    const body: Record<string, unknown> = { message };
    if (timeoutMs) body.timeout_ms = timeoutMs;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/approvals`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Resolve a pending approval — the parked `approvalRequest` wakes with
   * the answer. */
  async approvalResolve(
    runtimeId: string,
    browserId: string,
    approvalId: string,
    approved: boolean,
    options: RequestOptions & { note?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, note } = options;
    const body: Record<string, unknown> = { approved };
    if (note) body.note = note;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/approvals/${seg(approvalId)}/resolve`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  // -- reads: content + cookies --------------------------------------------------

  /** Serialized page content — rendered HTML by default, `format` selects
   * the extraction. */
  async content(
    runtimeId: string,
    browserId: string,
    targetId: string = '',
    options: RequestOptions & { format?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, format } = options;
    const body: Record<string, unknown> = { target_id: targetId };
    if (format) body.format = format;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/content`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** List the context's cookies — empty `contextId` is the default context. */
  async cookies(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { contextId?: string; url?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, contextId, url } = options;
    const body: Record<string, unknown> = {};
    if (contextId) body.context_id = contextId;
    if (url) body.url = url;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/cookies`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Set one cookie — `url` scopes it, `attrs` carries domain/path/secure/
   * expiry fields. */
  async setCookie(
    runtimeId: string,
    browserId: string,
    name: string,
    value: string,
    options: RequestOptions & {
      url?: string;
      contextId?: string;
      attrs?: Record<string, unknown>;
    } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, url, contextId, attrs } = options;
    const body: Record<string, unknown> = { op: 'set', name, value };
    if (url) body.url = url;
    if (contextId) body.context_id = contextId;
    if (attrs) body.attrs = attrs;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/cookies`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Delete one cookie by name (`url` scopes the match). */
  async deleteCookie(
    runtimeId: string,
    browserId: string,
    name: string,
    options: RequestOptions & { url?: string; contextId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, url, contextId } = options;
    const body: Record<string, unknown> = { op: 'delete', name };
    if (url) body.url = url;
    if (contextId) body.context_id = contextId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/cookies`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Clear every cookie in the context. */
  async clearCookies(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { contextId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, contextId } = options;
    const body: Record<string, unknown> = { op: 'clear' };
    if (contextId) body.context_id = contextId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/cookies`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  // -- downloads, recording, profile, replay, fork -------------------------------

  /** Drop a download record; `deleteFile` also removes the guest file. */
  async downloadDelete(
    runtimeId: string,
    browserId: string,
    downloadId: string,
    options: RequestOptions & { deleteFile?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, deleteFile } = options;
    const suffix = deleteFile ? '?delete_file=true' : '';
    return asRecord(
      await this.http.request({
        method: 'DELETE',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/downloads/${seg(downloadId)}${suffix}`,
        service: SERVICES.agents,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Start a per-target video recording (works headless) → recording handle. */
  async recordingStart(
    runtimeId: string,
    browserId: string,
    targetId: string,
    options: RequestOptions & { fps?: number; quality?: number; format?: 'mp4' | 'hls' } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, fps, quality, format } = options;
    const body: Record<string, unknown> = {};
    if (fps) body.fps = fps;
    if (quality) body.quality = quality;
    // Fixed for the recording's life — mp4 is the single-file archival form,
    // hls the keyframe-aligned segment package for streaming playback.
    if (format) body.format = format;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/targets/${seg(targetId)}/recording/start`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Stop a target recording → sealed artifact metadata. */
  async recordingStop(
    runtimeId: string,
    browserId: string,
    targetId: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/targets/${seg(targetId)}/recording/stop`,
        service: SERVICES.agents,
        body: {},
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Copy a finished recording's artifacts into `destDir` (guest path). */
  async recordingExport(
    runtimeId: string,
    browserId: string,
    recordingId: string,
    destDir: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/recordings/export`,
        service: SERVICES.agents,
        body: { recording_id: recordingId, dest_dir: destDir },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Quiesce and tar the browser's profile (cookies, storage, prefs —
   * durable auth) → `destPath`. */
  async profileExport(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { destPath?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, destPath } = options;
    const body: Record<string, unknown> = {};
    if (destPath) body.dest_path = destPath;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/profile/export`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Respawn the browser against a previously exported profile tar. */
  async profileImport(
    runtimeId: string,
    browserId: string,
    archivePath: string,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries } = options;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/profile/import`,
        service: SERVICES.agents,
        body: { archive_path: archivePath },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Replay recorded action steps with per-step effect checks — `steps` are
   * `{action, expect_*?}` entries; `stopOnFail` halts on the first failed
   * check. */
  async replay(
    runtimeId: string,
    browserId: string,
    steps: readonly Record<string, unknown>[],
    options: RequestOptions & {
      stopOnFail?: boolean;
      stepTimeoutMs?: number;
      targetId?: string;
    } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, stopOnFail, stepTimeoutMs, targetId } = options;
    const body: Record<string, unknown> = { steps: [...steps], stop_on_fail: stopOnFail ?? false };
    if (stepTimeoutMs) body.step_timeout_ms = stepTimeoutMs;
    if (targetId) body.target_id = targetId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/replay`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }

  /** Fork the page into a cohort of identical targets (1–8) for best-of-N
   * runs → `{target_ids: [...]}`. */
  async fork(
    runtimeId: string,
    browserId: string,
    options: RequestOptions & { count?: number; url?: string; targetId?: string } = {},
  ): Promise<Record<string, unknown>> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, count, url, targetId } = options;
    const body: Record<string, unknown> = { count: count ?? 1 };
    if (url) body.url = url;
    if (targetId) body.target_id = targetId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/browser/${seg(browserId)}/fork`,
        service: SERVICES.agents,
        body,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
  }
}
