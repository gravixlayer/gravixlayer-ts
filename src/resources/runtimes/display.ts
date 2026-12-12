/**
 * Display plane — pixel-level control of the runtime's screen.
 *
 * The display is the virtual monitor every headed surface shares — browser
 * windows, file dialogs, native UI. Use it for the work the browser plane
 * cannot see (OS dialogs, canvas, WebGL, non-browser apps) and for
 * `screenshot` when pixels are the answer.
 */

import { writeStreamToFile } from '../../core/fs.js';
import { asRecord, bool, num, str } from '../../core/parse.js';
import type { RequestOptions } from '../../core/transport.js';
import { SERVICES } from '../../core/url.js';
import { assertRuntimeId } from '../../core/validate.js';
import { APIResource } from '../resource.js';

/** Caller-supplied IDs can never alter the request path. */
function seg(id: string): string {
  return encodeURIComponent(id);
}

/** One participant in a live-view presence roster — a connected viewer
 * or the agent's own pointer (`id === "_agent"`). Identity is
 * self-asserted display metadata, never an auth input. */
export interface Presence {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  /** The platform agent's pointer or an agent-flagged viewer. */
  readonly agent: boolean;
  readonly x: number;
  readonly y: number;
  readonly pressed: boolean;
}

/** Current display state. */
export interface DisplayStatus {
  readonly enabled: boolean;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly display: string;
  readonly wm: string;
  /** Live-view takeover mode: `shared` | `human` | `agent`. */
  readonly controlMode?: string;
  /** Who is on the live view — viewers plus the agent pointer slot. */
  readonly viewers?: readonly Presence[];
}

/** Live display geometry — follows resizes, unlike the enable-time config. */
export interface DisplayInfo {
  readonly enabled: boolean;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly dpi: number;
  readonly display: string;
  readonly attached: boolean;
  /** Live-view takeover mode: `shared` | `human` | `agent`. */
  readonly controlMode?: string;
}

/** Live pointer position. */
export interface PointerPosition {
  readonly x: number;
  readonly y: number;
}

/** A captured frame. `data` is base64. */
export interface DisplayScreenshot {
  readonly data: string;
  readonly format: string;
  readonly width: number;
  readonly height: number;
  /** Applied downscale factor (1 = full resolution). */
  readonly scale: number;
  /** Frame revision — feed back as `ifRev` to skip unchanged shots. */
  readonly rev: number;
  /** True when `ifRev` matched the current frame — `data` is empty. */
  readonly unchanged: boolean;
}

/** Options for {@link RuntimeDisplay.enable}. */
export interface DisplayEnableOptions extends RequestOptions {
  width?: number;
  height?: number;
  depth?: number;
  wm?: string;
  /** Display name to use, e.g. `:0`. */
  display?: string;
  /**
   * `auto` (default) attaches to the session's display when the image
   * ships one and spawns a virtual display otherwise; `spawn` forces a
   * new virtual display; `attach` requires a session display.
   */
  mode?: 'auto' | 'spawn' | 'attach';
  /** Dots-per-inch; `0`/omitted keeps the server default (96). */
  dpi?: number;
}

/** Options for {@link RuntimeDisplay.screenshot}. */
export interface DisplayScreenshotOptions extends RequestOptions {
  /** `png` (default), `jpeg` or `webp`. */
  format?: 'png' | 'jpeg' | 'webp';
  /** Crop region `{x, y, w, h}`. */
  region?: { x: number; y: number; w: number; h: number };
  /** JPEG/WebP quality 1–100. */
  quality?: number;
  /** Downscale percentage. */
  scalePct?: number;
  /** Fit inside `maxWidth`×`maxHeight` preserving aspect. */
  maxWidth?: number;
  maxHeight?: number;
  /** Composite the pointer into the shot. */
  cursor?: boolean;
  /**
   * Skip encode+transfer when the frame is unchanged — pass a previous
   * reply's `rev`; `unchanged` is then true and `data` empty.
   */
  ifRev?: number;
  /** Block until the framebuffer is pixel-stable this long. */
  waitStableMs?: number;
  timeoutMs?: number;
}

/**
 * One input action inside {@link RuntimeDisplay.act}. Either the nested
 * shape — `{ kind: 'click', mouse: { x, y, button } }`,
 * `{ kind: 'type', key: { text } }` — or the flat per-verb body the input
 * methods take — `{ kind: 'click', x, y, button, clickCount }`. `kind`
 * decides which sub-message flat fields fill. `{ kind: 'wait', ms }`
 * (or `durationMs`) pauses the batch for a fixed interval.
 */
export interface DisplayAction {
  readonly kind: string;
  readonly mouse?: Record<string, unknown>;
  /** Key name — the flat wire form (`"escape"`, `"ctrl+c"`) or a nested body. */
  readonly key?: string | Record<string, unknown>;
  readonly coordinateSpace?: 'display' | 'screenshot';
  /**
   * A `type` action may carry `secretRef` instead of literal text — the
   * secret resolves server-side against the runtime's attached secrets and
   * the value never crosses the client or appears in any recording.
   */
  readonly [field: string]: unknown;
}

/** Options for {@link RuntimeDisplay.act}. */
export interface ActOptions extends RequestOptions {
  /** Inputs applied in order before settling. */
  actions: DisplayAction[];
  /** Extra quiet time required after the last observed change. */
  settleMs?: number;
  /** Overall budget for actions + settle. */
  timeoutMs?: number;
  /**
   * Observation shot — screenshot options in wire form
   * (`format`, `region`, `quality`, `scale_pct`, `max_width`,
   * `max_height`, `cursor`, `if_rev`). Omit for no image.
   */
  observe?: Record<string, unknown>;
  /**
   * Semantic observation — accessibility-tree options in wire form
   * (`scope`, `app`, `pid`, `max_depth`, `limit`, `visible_only`,
   * `roles`, `name`, `diff`, `rev`). Pass to fuse the tree into the
   * same round trip as the pixels — one observation, both halves.
   */
  a11y?: Record<string, unknown>;
}

/** Result of {@link RuntimeDisplay.act} — one agent step. */
export interface ActResult {
  /** The screen settled within the budget. */
  readonly settled: boolean;
  /** Frame revision at observation time — feed back via `observe.if_rev`. */
  readonly rev: number;
  readonly screenshot?: DisplayScreenshot;
  /** Present when `a11y` options were passed — the tree digest at observation time. */
  readonly a11y?: Record<string, unknown>;
}

/** Window ops accepted by {@link RuntimeDisplay.windowOp}. */
export type WindowOp =
  | 'focus'
  | 'close'
  | 'raise'
  | 'lower'
  | 'move'
  | 'resize'
  | 'maximize'
  | 'unmaximize'
  | 'minimize'
  | 'fullscreen'
  | 'unfullscreen';

/** A top-level window. */
export interface DisplayWindow {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly title: string;
  readonly windowClass: string;
  readonly instance: string;
  readonly desktop: number;
  readonly focused: boolean;
  readonly states: string[];
}

/** An installed application (freedesktop entry). */
export interface DisplayApp {
  readonly id: string;
  readonly name: string;
  readonly exec: string;
  readonly icon: string;
  readonly categories: string[];
}

/** Result of {@link RuntimeDisplay.launchApp} / {@link RuntimeDisplay.open}. */
export interface LaunchResult {
  readonly pid: number;
  /** Set when `waitWindow` resolved a new top-level window. */
  readonly windowId?: number;
  readonly app: string;
  readonly mime: string;
}

/** Pointer button. */
export type MouseButton = 'left' | 'right' | 'middle';

/** Options shared by pointer actions. */
export interface PointerOptions extends RequestOptions {
  /** Held modifiers during the action (`['ctrl']`, …). */
  modifiers?: string[];
  /**
   * `screenshot` maps coordinates in delivered pixels back to display
   * space — use after a fitted `screenshot({ maxWidth, maxHeight })`.
   */
  coordinateSpace?: 'display' | 'screenshot';
}

/** Options for {@link RuntimeDisplay.click}. */
export interface ClickOptions extends PointerOptions {
  /** 2 = double-click. */
  clickCount?: number;
}

/** Options for {@link RuntimeDisplay.drag}. */
export interface DragOptions extends PointerOptions {
  /** Drag start — defaults to the current pointer position. */
  from?: { x: number; y: number };
  /** Interpolation steps (0 = direct). */
  steps?: number;
  /** Total drag time. */
  durationMs?: number;
}

/** Options for {@link RuntimeDisplay.type}. */
export interface TypeOptions extends RequestOptions {
  /** Per-keystroke delay. */
  delayMs?: number;
  /**
   * `paste` stages the text on the clipboard and sends ctrl+v — faster
   * and lossless for large blocks. Default types keystrokes.
   */
  mode?: 'keys' | 'paste';
  /**
   * Name of a runtime-attached secret typed without entering the caller's
   * context — pass instead of text, never alongside it.
   */
  secretRef?: string;
}

/** One accessibility element in a desktop a11y snapshot. */
export interface A11yElement {
  /** Snapshot-stable ref (e.g. `d3`) usable with `a11yAction`. */
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly value: string;
  /** Screen-space bounds in display pixels. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** State names such as `enabled`, `showing`, `visible`, `focused`. */
  readonly states: readonly string[];
  /** Action names this element supports (e.g. `press`, `set_value`). */
  readonly actions: readonly string[];
  /** Parent element's ref — `''` for application roots. */
  readonly parent: string;
  /** Owning application name. */
  readonly app: string;
  /** Owning application's process id. */
  readonly pid: number;
  /** Tree depth below the scope root (0 = root). */
  readonly depth: number;
}

/** Result of an a11y snapshot or find query. */
export interface A11ySnapshot {
  /** Monotonic snapshot revision — pass back via `rev` + `diff` for deltas. */
  readonly rev: number;
  readonly elements: readonly A11yElement[];
  /** The element cap was hit before the scope was exhausted. */
  readonly truncated: boolean;
}

/** Outcome of an accessibility action on an element ref. */
export interface A11yActionResult {
  readonly ok: boolean;
  /** Snapshot revision after the action settled. */
  readonly rev: number;
  /** Whether the resulting damage/stability wait completed. */
  readonly settled: boolean;
}

/** Options for `a11ySnapshot`. */
export interface A11ySnapshotOptions extends RequestOptions {
  /** `''`/`'full'` every app; `'app'` one app (see `app`/`pid`); `'focus'` the focused subtree. */
  readonly scope?: 'full' | 'app' | 'focus' | '';
  /** `scope:'app'` — case-insensitive application name match. */
  readonly app?: string;
  /** `scope:'app'` — owning process id. */
  readonly pid?: number;
  /** Depth bound below the scope root (server default 6). */
  readonly maxDepth?: number;
  /** Element cap (server default 500). */
  readonly limit?: number;
  /** Keep only showing+visible elements (server default true). */
  readonly visibleOnly?: boolean;
  /** Keep only these roles (e.g. `['push button', 'entry']`). */
  readonly roles?: readonly string[];
  /** Case-insensitive accessible-name substring filter. */
  readonly name?: string;
  /** Delta mode: only elements changed since `rev` (or last-known tree when `rev` is unset). */
  readonly diff?: boolean;
  /** Revision to diff against — requires `diff: true`. */
  readonly rev?: number;
}

/** Options for `a11yFind`. */
export interface A11yFindOptions extends RequestOptions {
  /** Role filter — `''`/omitted matches any. */
  readonly role?: string;
  /** Case-insensitive name substring — `''`/omitted matches any. */
  readonly name?: string;
  /** Scope the search under this element ref — omitted searches the whole tree. */
  readonly ref?: string;
  /** Result cap (server default 50). */
  readonly max?: number;
}

/** Options for `a11yAction`. */
export interface A11yActionOptions extends RequestOptions {
  /** `invoke`: named action (e.g. `'press'`); falls back to `actionIndex`. */
  readonly action?: string;
  /** `invoke`: index fallback when `action` is omitted. */
  readonly actionIndex?: number;
  /** `type`/`set_value` text payload. */
  readonly text?: string;
  /** `set_value` numeric payload. */
  readonly value?: number;
  /** Damage-settle bound in ms (server default 1500). */
  readonly timeoutMs?: number;
}

/** A display recording's metadata (progress merges live while recording). */
export interface DisplayRecording {
  readonly recId: string;
  /** `recording` | `stopped` | `aborted`. */
  readonly status: string;
  /** Window the capture is scoped to — `0` means the whole display. */
  readonly windowId: number;
  /** Captured components: `video`, `input`, `window`, `app`. */
  readonly include: readonly string[];
  /** fMP4 path on the guest — `''` when video capture is off. */
  readonly path: string;
  /** Trajectory JSONL path on the guest — readable through the files plane. */
  readonly trajectoryPath: string;
  /** Video bytes on disk so far. */
  readonly bytes: number;
  readonly startedMs: number;
  readonly stoppedMs: number;
  readonly durationMs: number;
  /** Named marks stamped via `recordMark`. */
  readonly marks: readonly string[];
  /** Fork lineage — parent recording and its duration at the seam. */
  readonly parentRec: string;
  readonly parentMs: number;
}

/** A durable recording archive — evidence retained past the runtime's lifetime. */
export interface RecordingArchive {
  readonly archiveId: string;
  readonly runtimeId: string;
  readonly recId: string;
  readonly format: string;
  readonly videoBytes: number;
  readonly trajectoryBytes: number;
  readonly durationMs: number;
  readonly createdAt: number;
}

/** Options for `recordStart`. */
export interface RecordStartOptions extends RequestOptions {
  /** Scope capture to one window's rect — `0`/omitted records the whole display. */
  readonly windowId?: number;
  /** Components to capture — `video`, `input`, `window`, `app`; omitted records everything. */
  readonly include?: readonly string[];
  /** Optional caller tag kept in the recording's metadata. */
  readonly label?: string;
  /**
   * Guest directory recording artifacts land in — must be absolute.
   * Omitted uses the platform default.
   */
  readonly dir?: string;
}

function parseElement(v: unknown): A11yElement {
  const r = asRecord(v);
  return {
    ref: str(r, 'ref'),
    role: str(r, 'role'),
    name: str(r, 'name'),
    value: r.value == null ? '' : str(r, 'value'),
    x: num(r, 'x'),
    y: num(r, 'y'),
    w: num(r, 'w'),
    h: num(r, 'h'),
    states: Array.isArray(r.states) ? r.states.map(String) : [],
    actions: Array.isArray(r.actions) ? r.actions.map(String) : [],
    parent: r.parent == null ? '' : str(r, 'parent'),
    app: r.app == null ? '' : str(r, 'app'),
    pid: r.pid == null ? 0 : num(r, 'pid'),
    depth: r.depth == null ? 0 : num(r, 'depth'),
  };
}

function parseSnapshot(v: unknown): A11ySnapshot {
  const r = asRecord(v);
  return {
    rev: num(r, 'rev'),
    elements: Array.isArray(r.elements) ? r.elements.map(parseElement) : [],
    truncated: r.truncated == null ? false : bool(r, 'truncated'),
  };
}

function parseRecording(v: unknown): DisplayRecording {
  const r = asRecord(v);
  return {
    recId: str(r, 'rec_id'),
    status: str(r, 'status'),
    windowId: r.window_id == null ? 0 : num(r, 'window_id'),
    include: Array.isArray(r.include) ? r.include.map(String) : [],
    path: r.path == null ? '' : str(r, 'path'),
    trajectoryPath: r.trajectory_path == null ? '' : str(r, 'trajectory_path'),
    bytes: r.bytes == null ? 0 : num(r, 'bytes'),
    startedMs: r.started_ms == null ? 0 : num(r, 'started_ms'),
    stoppedMs: r.stopped_ms == null ? 0 : num(r, 'stopped_ms'),
    durationMs: r.duration_ms == null ? 0 : num(r, 'duration_ms'),
    marks: Array.isArray(r.marks) ? r.marks.map(String) : [],
    parentRec: r.parent_rec == null ? '' : str(r, 'parent_rec'),
    parentMs: r.parent_ms == null ? 0 : num(r, 'parent_ms'),
  };
}

function parseArchive(v: unknown): RecordingArchive {
  const r = asRecord(v);
  return {
    archiveId: str(r, 'archive_id'),
    runtimeId: r.runtime_id == null ? '' : str(r, 'runtime_id'),
    recId: str(r, 'rec_id'),
    format: r.format == null ? '' : str(r, 'format'),
    videoBytes: r.video_bytes == null ? 0 : num(r, 'video_bytes'),
    trajectoryBytes: r.trajectory_bytes == null ? 0 : num(r, 'trajectory_bytes'),
    durationMs: r.duration_ms == null ? 0 : num(r, 'duration_ms'),
    createdAt: r.created_at == null ? 0 : num(r, 'created_at'),
  };
}

function parseStatus(v: unknown): DisplayStatus {
  const r = asRecord(v);
  return {
    enabled: bool(r, 'enabled'),
    width: num(r, 'width'),
    height: num(r, 'height'),
    depth: num(r, 'depth'),
    display: str(r, 'display'),
    wm: str(r, 'wm'),
    controlMode: r.control_mode == null ? undefined : str(r, 'control_mode'),
    viewers: Array.isArray(r.viewers) ? r.viewers.map(parsePresence) : undefined,
  };
}

/** `viewers` arrive on display/browser status — same wire shape. */
export function parsePresence(v: unknown): Presence {
  const r = asRecord(v);
  return {
    id: str(r, 'id'),
    name: str(r, 'name'),
    color: str(r, 'color'),
    agent: bool(r, 'agent'),
    x: num(r, 'x'),
    y: num(r, 'y'),
    pressed: bool(r, 'pressed'),
  };
}

function parseInfo(v: unknown): DisplayInfo {
  const r = asRecord(v);
  return {
    enabled: bool(r, 'enabled'),
    width: num(r, 'width'),
    height: num(r, 'height'),
    depth: num(r, 'depth'),
    dpi: num(r, 'dpi'),
    display: str(r, 'display'),
    attached: bool(r, 'attached'),
    controlMode: r.control_mode == null ? undefined : str(r, 'control_mode'),
  };
}

function parseShot(v: unknown): DisplayScreenshot {
  const r = asRecord(v);
  return {
    data: str(r, 'data'),
    format: str(r, 'format'),
    width: num(r, 'width'),
    height: num(r, 'height'),
    scale: num(r, 'scale'),
    rev: num(r, 'rev'),
    unchanged: bool(r, 'unchanged'),
  };
}

function parseWindow(v: unknown): DisplayWindow {
  const r = asRecord(v);
  return {
    id: num(r, 'id'),
    x: num(r, 'x'),
    y: num(r, 'y'),
    w: num(r, 'w'),
    h: num(r, 'h'),
    title: str(r, 'title'),
    windowClass: str(r, 'window_class'),
    instance: str(r, 'instance'),
    desktop: num(r, 'desktop'),
    focused: bool(r, 'focused'),
    states: Array.isArray(r.states) ? (r.states as string[]) : [],
  };
}

function parseApp(v: unknown): DisplayApp {
  const r = asRecord(v);
  return {
    id: str(r, 'id'),
    name: str(r, 'name'),
    exec: str(r, 'exec'),
    icon: str(r, 'icon'),
    categories: Array.isArray(r.categories) ? (r.categories as string[]) : [],
  };
}

function parseLaunch(v: unknown): LaunchResult {
  const r = asRecord(v);
  const windowId = num(r, 'window_id');
  return {
    pid: num(r, 'pid'),
    windowId: windowId || undefined,
    app: str(r, 'app'),
    mime: str(r, 'mime'),
  };
}

/** camelCase option names accepted inside `act` actions. */
const ACTION_WIRE_KEYS: Record<string, string> = {
  clickCount: 'click_count',
  toX: 'to_x',
  toY: 'to_y',
  durationMs: 'duration_ms',
  delayMs: 'delay_ms',
  coordinateSpace: 'coordinate_space',
};

function wireActionFields(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    out[ACTION_WIRE_KEYS[k] ?? k] = v;
  }
  return out;
}

/** Actions travel on the wire with snake_case fields. */
function normalizeAction(a: DisplayAction): Record<string, unknown> {
  const { kind, mouse, key, coordinateSpace, ...rest } = a;
  return {
    kind,
    ...wireActionFields(rest),
    ...(mouse ? { mouse: wireActionFields(mouse) } : {}),
    ...(key ? { key: typeof key === 'object' ? wireActionFields(key) : key } : {}),
    ...(coordinateSpace ? { coordinate_space: coordinateSpace } : {}),
  };
}

/** The pixel plane — exposed through `client.runtime.desktop`. */
export class RuntimeDisplay extends APIResource {
  /** Enable the display; idempotent. */
  async enable(runtimeId: string, options: DisplayEnableOptions = {}): Promise<DisplayStatus> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, ...rest } = options;
    return parseStatus(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/enable`,
          service: SERVICES.agents,
          body: rest,
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Disable the display. */
  async disable(runtimeId: string, options: RequestOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/disable`,
      service: SERVICES.agents,
      options,
    });
  }

  /** Current display state. */
  async status(runtimeId: string, options: RequestOptions = {}): Promise<DisplayStatus> {
    assertRuntimeId(runtimeId);
    return parseStatus(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `runtime/${runtimeId}/display/status`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /** Live geometry as the display reports it now — follows resizes. */
  async info(runtimeId: string, options: RequestOptions = {}): Promise<DisplayInfo> {
    assertRuntimeId(runtimeId);
    return parseInfo(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `runtime/${runtimeId}/display/info`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /** Live pointer coordinates. */
  async position(runtimeId: string, options: RequestOptions = {}): Promise<PointerPosition> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/display/position`,
        service: SERVICES.agents,
        options,
      }),
    );
    return { x: num(r, 'x'), y: num(r, 'y') };
  }

  /** Key names `press`/`hotkey` accept. */
  async keys(runtimeId: string, options: RequestOptions = {}): Promise<string[]> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/display/keys`,
        service: SERVICES.agents,
        options,
      }),
    );
    return Array.isArray(r.keys) ? (r.keys as string[]) : [];
  }

  /**
   * Screenshot the display. `waitStableMs` polls the framebuffer until
   * pixel-stable — the anti-flake wait for model loops.
   */
  async screenshot(
    runtimeId: string,
    options: DisplayScreenshotOptions = {},
  ): Promise<DisplayScreenshot> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      scalePct,
      waitStableMs,
      timeoutMs,
      maxWidth,
      maxHeight,
      ifRev,
      ...rest
    } = options;
    return parseShot(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/screenshot`,
          service: SERVICES.agents,
          body: {
            ...rest,
            scale_pct: scalePct,
            wait_stable_ms: waitStableMs,
            // The settle wait's budget defaults to 4× the stability
            // window — same derivation the Python SDK applies — or
            // cellcore falls back to its fixed settle default.
            timeout_ms: timeoutMs ?? (waitStableMs ? waitStableMs * 4 : undefined),
            max_width: maxWidth,
            max_height: maxHeight,
            if_rev: ifRev,
          },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /**
   * Click — unset axes keep the current pointer position; `clickCount` 2
   * is a double-click; `modifiers` are held during the click.
   */
  async click(
    runtimeId: string,
    x?: number,
    y?: number,
    button: MouseButton = 'left',
    options: ClickOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, clickCount, coordinateSpace, modifiers } =
      options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/mouse/click`,
      service: SERVICES.agents,
      body: { x, y, button, click_count: clickCount, modifiers, coordinate_space: coordinateSpace },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Press a mouse button (compose with `up` or `drag`). */
  async down(
    runtimeId: string,
    x?: number,
    y?: number,
    button: MouseButton = 'left',
    options: PointerOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, modifiers, coordinateSpace } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/mouse/down`,
      service: SERVICES.agents,
      body: { x, y, button, modifiers, coordinate_space: coordinateSpace },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Release a mouse button — `x`/`y` move the pointer first when given. */
  async up(
    runtimeId: string,
    button: MouseButton = 'left',
    options: PointerOptions & { x?: number; y?: number } = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, x, y, modifiers, coordinateSpace } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/mouse/up`,
      service: SERVICES.agents,
      body: { x, y, button, modifiers, coordinate_space: coordinateSpace },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /**
   * Drag from `options.from` (or the current position) to `(toX, toY)` with
   * `button` held, interpolated over `steps` inside `durationMs`.
   */
  async drag(
    runtimeId: string,
    toX: number,
    toY: number,
    button: MouseButton = 'left',
    options: DragOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      from,
      steps,
      durationMs,
      modifiers,
      coordinateSpace,
    } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/mouse/drag`,
      service: SERVICES.agents,
      body: {
        x: from?.x,
        y: from?.y,
        to_x: toX,
        to_y: toY,
        button,
        steps,
        duration_ms: durationMs,
        modifiers,
        coordinate_space: coordinateSpace,
      },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Move the pointer — `coordinateSpace` maps screenshot pixels back. */
  async move(runtimeId: string, x: number, y: number, options: PointerOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, coordinateSpace } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/mouse/move`,
      service: SERVICES.agents,
      body: { x, y, coordinate_space: coordinateSpace },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /**
   * Scroll the wheel `dx`/`dy` units. `x`/`y` position the pointer first —
   * the wheel lands under the pointer; an unset axis keeps the current one.
   */
  async scroll(
    runtimeId: string,
    dx: number,
    dy: number,
    options: PointerOptions & { x?: number; y?: number } = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, x, y, modifiers, coordinateSpace } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/mouse/scroll`,
      service: SERVICES.agents,
      body: { x, y, dx, dy, modifiers, coordinate_space: coordinateSpace },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Type text into the focused window. */
  async type(runtimeId: string, text: string, options: TypeOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, delayMs, mode, secretRef } = options;
    if (secretRef && text) {
      throw new Error('pass secretRef instead of text, never both');
    }
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/keyboard/type`,
      service: SERVICES.agents,
      body: { text, delay_ms: delayMs, mode, secret_ref: secretRef },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Press a named key (`enter`, `tab`, `escape`, `f5`, …), optionally with modifiers held. */
  async press(runtimeId: string, key: string, options: PointerOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, modifiers } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/keyboard/press`,
      service: SERVICES.agents,
      body: { key, modifiers },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Press a chord (`['ctrl','c']`). */
  async hotkey(runtimeId: string, keys: string[], options: PointerOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, modifiers } = options;
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/keyboard/hotkey`,
      service: SERVICES.agents,
      body: { keys, modifiers },
      options: { signal, requestTimeoutMs, maxRetries },
    });
  }

  /** Read the display clipboard contents. */
  async getClipboard(runtimeId: string, options: RequestOptions = {}): Promise<string> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/clipboard`,
        service: SERVICES.agents,
        body: { op: 'get' },
        options,
      }),
    );
    return str(r, 'text');
  }

  /** Own the display clipboard — subsequent pastes yield `text`. */
  async setClipboard(runtimeId: string, text: string, options: RequestOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/clipboard`,
      service: SERVICES.agents,
      body: { op: 'set', text },
      options,
    });
  }

  /** Block until the framebuffer is pixel-stable. */
  async waitStable(
    runtimeId: string,
    stableMs = 300,
    timeoutMs = 10_000,
    options: RequestOptions = {},
  ): Promise<{ settled: boolean; waitedMs: number; rev: number }> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/wait_stable`,
        service: SERVICES.agents,
        body: { stable_ms: stableMs, timeout_ms: timeoutMs },
        options,
      }),
    );
    return { settled: bool(r, 'settled'), waitedMs: num(r, 'waited_ms'), rev: num(r, 'rev') };
  }

  /**
   * Live view/takeover endpoint a human can open. `browserUrl` carries a
   * fresh auth token — every call mints one, so repeat calls always return
   * a working link (each mint invalidates the previous token; already-open
   * viewers keep their live sockets). `rotateToken` is accepted but no
   * longer needed. `role: 'watch'` mints a view-only link (no input
   * injection). `watchUrl` is `browserUrl` with the role token already
   * composed — the ready-to-open link.
   */
  async view(
    runtimeId: string,
    options: RequestOptions & {
      fps?: number;
      quality?: number;
      rotateToken?: boolean;
      role?: 'control' | 'watch';
      /** Stream only this window's pixels. */
      windowId?: number;
    } = {},
  ): Promise<{
    url: string;
    browserUrl: string;
    watchUrl: string;
    port: number;
    expiresAt?: string;
    viewToken?: string;
  }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, rotateToken, windowId, ...rest } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/view`,
        service: SERVICES.agents,
        body: { rotate_token: rotateToken, window_id: windowId, ...rest },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    const browserUrl = str(r, 'browser_url');
    const viewToken = typeof r.view_token === 'string' && r.view_token ? r.view_token : undefined;
    // The guest WS enforces the minted role via `?vt=` — compose it into
    // the share URL so callers can never hand out an un-tokened link.
    const watchUrl =
      browserUrl && viewToken
        ? `${browserUrl}${browserUrl.includes('?') ? '&' : '?'}vt=${viewToken}`
        : browserUrl;
    return {
      url: str(r, 'url'),
      browserUrl,
      watchUrl,
      port: num(r, 'port'),
      expiresAt: typeof r.expires_at === 'string' ? r.expires_at : undefined,
      viewToken,
    };
  }

  /** Stop the live view server and free its port. */
  async stopView(runtimeId: string, options: RequestOptions = {}): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/view/stop`,
      service: SERVICES.agents,
      options,
    });
  }

  /**
   * One agent step in one call: run `actions` in order, wait for the
   * screen to settle, return the observation (`{settled, rev, screenshot}`).
   * Feed `screenshot.rev` back as `observe.if_rev` on the next call to skip
   * unchanged frames.
   */
  async act(runtimeId: string, options: ActOptions): Promise<ActResult> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, actions, settleMs, timeoutMs, observe, a11y } =
      options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/act`,
        service: SERVICES.agents,
        body: {
          actions: actions.map(normalizeAction),
          settle_ms: settleMs,
          timeout_ms: timeoutMs,
          observe,
          a11y,
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return {
      settled: bool(r, 'settled'),
      rev: num(r, 'rev'),
      screenshot: r.screenshot !== undefined ? parseShot(r.screenshot) : undefined,
      a11y: r.a11y !== undefined ? asRecord(r.a11y) : undefined,
    };
  }

  /** Live-resize the display; returns the new live geometry. */
  async resize(
    runtimeId: string,
    width: number,
    height: number,
    options: RequestOptions & { dpi?: number } = {},
  ): Promise<DisplayInfo> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, dpi } = options;
    return parseInfo(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/resize`,
          service: SERVICES.agents,
          body: { width, height, ...(dpi ? { dpi } : {}) },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Top-level windows; `windowClass` filters by a substring of the class. */
  async windows(
    runtimeId: string,
    options: RequestOptions & { windowClass?: string } = {},
  ): Promise<{ windows: DisplayWindow[]; focused: number }> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, windowClass } = options;
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/display/windows`,
        service: SERVICES.agents,
        query: windowClass ? { window_class: windowClass } : undefined,
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return {
      windows: Array.isArray(r.windows) ? r.windows.map(parseWindow) : [],
      focused: num(r, 'focused'),
    };
  }

  /** Window management op; `move` uses `at`, `resize` uses `size`. */
  async windowOp(
    runtimeId: string,
    windowId: number,
    op: WindowOp,
    options: RequestOptions & {
      at?: { x: number; y: number };
      size?: { w: number; h: number };
    } = {},
  ): Promise<DisplayWindow> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, at, size } = options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/windows/op`,
        service: SERVICES.agents,
        body: { id: windowId, op, x: at?.x, y: at?.y, w: size?.w, h: size?.h },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return parseWindow(r);
  }

  /** Installed applications. */
  async apps(runtimeId: string, options: RequestOptions = {}): Promise<DisplayApp[]> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/display/apps`,
        service: SERVICES.agents,
        options,
      }),
    );
    return Array.isArray(r.apps) ? r.apps.map(parseApp) : [];
  }

  /**
   * Launch an installed app by its `apps()` id. `waitWindow` blocks until
   * a new top-level window maps and reports it as `windowId`.
   */
  async launchApp(
    runtimeId: string,
    app: string,
    options: RequestOptions & {
      uri?: string;
      waitWindow?: boolean;
      timeoutMs?: number;
      user?: string;
    } = {},
  ): Promise<LaunchResult> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, uri, waitWindow, timeoutMs, user } = options;
    return parseLaunch(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/apps/launch`,
          service: SERVICES.agents,
          body: { app, uri, wait_window: waitWindow, timeout_ms: timeoutMs, user },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /**
   * Open a file path or URL with its registered handler. `waitWindow`
   * blocks until a new top-level window maps.
   */
  async open(
    runtimeId: string,
    target: string,
    options: RequestOptions & { waitWindow?: boolean; timeoutMs?: number; user?: string } = {},
  ): Promise<LaunchResult> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, waitWindow, timeoutMs, user } = options;
    return parseLaunch(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/open`,
          service: SERVICES.agents,
          body: { target, wait_window: waitWindow, timeout_ms: timeoutMs, user },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Clipboard image payload (base64 PNG; empty when no image). */
  async getClipboardImage(runtimeId: string, options: RequestOptions = {}): Promise<string> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/clipboard`,
        service: SERVICES.agents,
        body: { op: 'get' },
        options,
      }),
    );
    return str(r, 'png');
  }

  /** Own the display clipboard with a base64 PNG image. */
  async setClipboardImage(
    runtimeId: string,
    pngBase64: string,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/clipboard`,
      service: SERVICES.agents,
      body: { op: 'set', png: pngBase64 },
      options,
    });
  }

  /**
   * Snapshot the desktop accessibility tree → flat element records with
   * stable `d{n}` refs. Pass `rev` from a previous snapshot for a diff of
   * what changed.
   */
  async a11ySnapshot(runtimeId: string, options: A11ySnapshotOptions = {}): Promise<A11ySnapshot> {
    assertRuntimeId(runtimeId);
    const {
      signal,
      requestTimeoutMs,
      maxRetries,
      scope,
      app,
      pid,
      maxDepth,
      limit,
      visibleOnly,
      roles,
      name,
      diff,
      rev,
    } = options;
    return parseSnapshot(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/a11y/snapshot`,
          service: SERVICES.agents,
          body: {
            ...(scope ? { scope } : {}),
            ...(app ? { app } : {}),
            ...(pid ? { pid } : {}),
            ...(maxDepth ? { max_depth: maxDepth } : {}),
            ...(limit ? { limit } : {}),
            ...(visibleOnly !== undefined ? { visible_only: visibleOnly } : {}),
            ...(roles !== undefined ? { roles: [...roles] } : {}),
            ...(name ? { name } : {}),
            ...(diff ? { diff: true, ...(rev ? { rev } : {}) } : {}),
          },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** Find accessibility elements matching role/name filters. */
  async a11yFind(runtimeId: string, options: A11yFindOptions = {}): Promise<A11ySnapshot> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, role, name, ref, max } = options;
    return parseSnapshot(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/a11y/find`,
          service: SERVICES.agents,
          body: {
            ...(role ? { role } : {}),
            ...(name ? { name } : {}),
            ...(ref ? { ref } : {}),
            ...(max ? { max } : {}),
          },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /**
   * Perform an accessibility action on an element ref from a snapshot:
   * `click`, `focus`, `invoke` (named `action` or `actionIndex`),
   * `set_value` (`text`/`value`), or `type` (`text`). The reply settles
   * damage-driven like `act`, bounded by `timeoutMs`.
   */
  async a11yAction(
    runtimeId: string,
    op: 'click' | 'focus' | 'invoke' | 'set_value' | 'type',
    ref: string,
    options: A11yActionOptions = {},
  ): Promise<A11yActionResult> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, action, actionIndex, text, value, timeoutMs } =
      options;
    const r = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/a11y/action`,
        service: SERVICES.agents,
        body: {
          op,
          ref,
          ...(action ? { action } : {}),
          ...(actionIndex ? { action_index: actionIndex } : {}),
          ...(text ? { text } : {}),
          ...(value !== undefined ? { value } : {}),
          ...(timeoutMs ? { timeout_ms: timeoutMs } : {}),
        },
        options: { signal, requestTimeoutMs, maxRetries },
      }),
    );
    return { ok: bool(r, 'ok'), rev: num(r, 'rev'), settled: bool(r, 'settled') };
  }

  /** Start a display/trajectory recording → its metadata. */
  async recordStart(
    runtimeId: string,
    options: RecordStartOptions = {},
  ): Promise<DisplayRecording> {
    assertRuntimeId(runtimeId);
    const { signal, requestTimeoutMs, maxRetries, windowId, include, label, dir } = options;
    return parseRecording(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/recordings`,
          service: SERVICES.agents,
          body: {
            ...(windowId ? { window_id: windowId } : {}),
            ...(include !== undefined ? { include: [...include] } : {}),
            ...(label ? { label } : {}),
            ...(dir ? { dir } : {}),
          },
          options: { signal, requestTimeoutMs, maxRetries },
        }),
      ),
    );
  }

  /** List recordings on this runtime. */
  async recordings(runtimeId: string, options: RequestOptions = {}): Promise<DisplayRecording[]> {
    assertRuntimeId(runtimeId);
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtime/${runtimeId}/display/recordings`,
        service: SERVICES.agents,
        options,
      }),
    );
    const list = r.recordings ?? r.items;
    return Array.isArray(list) ? list.map(parseRecording) : [];
  }

  /** Fetch one recording's metadata. */
  async recording(
    runtimeId: string,
    recordingId: string,
    options: RequestOptions = {},
  ): Promise<DisplayRecording> {
    assertRuntimeId(runtimeId);
    return parseRecording(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /** Stop an in-progress recording → final metadata. */
  async recordStop(
    runtimeId: string,
    recordingId: string,
    options: RequestOptions = {},
  ): Promise<DisplayRecording> {
    assertRuntimeId(runtimeId);
    return parseRecording(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/stop`,
          service: SERVICES.agents,
          body: {},
          options,
        }),
      ),
    );
  }

  /** Add a named mark to a running recording's trajectory. */
  async recordMark(
    runtimeId: string,
    recordingId: string,
    label: string,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/mark`,
      service: SERVICES.agents,
      body: { label },
      options,
    });
  }

  /** Delete a stopped recording and its artifacts. */
  async recordDelete(
    runtimeId: string,
    recordingId: string,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'DELETE',
      path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}`,
      service: SERVICES.agents,
      options,
    });
  }

  /**
   * Set the live-view takeover mode: `shared` (both sides may drive),
   * `human` (only the human viewer; agent input is rejected), or `agent`.
   */
  async viewControl(
    runtimeId: string,
    mode: 'shared' | 'human' | 'agent',
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.http.request({
      method: 'POST',
      path: `runtime/${runtimeId}/display/view/control`,
      service: SERVICES.agents,
      body: { mode },
      options,
    });
  }

  /**
   * Download the recording's MP4 bytes. fMP4 fragments decode as a prefix,
   * so a still-running recording returns a playable file.
   */
  async recordVideo(
    runtimeId: string,
    recordingId: string,
    options: RequestOptions = {},
  ): Promise<Uint8Array> {
    assertRuntimeId(runtimeId);
    return this.http.requestBytes({
      method: 'GET',
      path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/video`,
      service: SERVICES.agents,
      options,
    });
  }

  /** Download the recording's event trajectory (ndjson lines). */
  async recordTrajectory(
    runtimeId: string,
    recordingId: string,
    options: RequestOptions = {},
  ): Promise<Uint8Array> {
    assertRuntimeId(runtimeId);
    return this.http.requestBytes({
      method: 'GET',
      path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/trajectory`,
      service: SERVICES.agents,
      options,
    });
  }

  /** Copy the recording's artifacts into durable platform storage — audit
   * evidence that survives the runtime. Returns the archive descriptor. */
  async archiveRecording(
    runtimeId: string,
    recordingId: string,
    options: RequestOptions = {},
  ): Promise<RecordingArchive> {
    assertRuntimeId(runtimeId);
    return parseArchive(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/archive`,
        service: SERVICES.agents,
        body: {},
        options,
      }),
    );
  }

  /** The account's recording archive inventory, newest first. Archives
   * outlive the runtimes that produced them. */
  async recordingArchives(options: RequestOptions = {}): Promise<RecordingArchive[]> {
    const r = asRecord(
      await this.http.request({
        method: 'GET',
        path: 'recordings',
        service: SERVICES.agents,
        options,
      }),
    );
    const list = r.archives;
    return Array.isArray(list) ? list.map(parseArchive) : [];
  }

  /** An archived recording's MP4 bytes — retrievable after the runtime is
   * destroyed. */
  async archiveVideo(archiveId: string, options: RequestOptions = {}): Promise<Uint8Array> {
    return this.http.requestBytes({
      method: 'GET',
      path: `recordings/${seg(archiveId)}/video`,
      service: SERVICES.agents,
      options,
    });
  }

  /** An archived recording's event trajectory (ndjson lines). */
  async archiveTrajectory(archiveId: string, options: RequestOptions = {}): Promise<Uint8Array> {
    return this.http.requestBytes({
      method: 'GET',
      path: `recordings/${seg(archiveId)}/trajectory`,
      service: SERVICES.agents,
      options,
    });
  }

  /** Stream the recording's MP4 to a local file in constant memory (Node).
   * Artifacts run to multiple gigabytes at the encoder's bitrate ceiling
   * over the recording duration cap — prefer this over the bytes-returning
   * `recordingVideo` for anything but small clips. A failed download
   * removes the partial file. */
  async downloadRecordingVideo(
    runtimeId: string,
    recordingId: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.downloadArtifact(
      `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/video`,
      path,
      options,
    );
  }

  /** Stream the recording's event trajectory (ndjson) to a local file —
   * same constant-memory and partial-file semantics as
   * {@link downloadRecordingVideo}. */
  async downloadRecordingTrajectory(
    runtimeId: string,
    recordingId: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<void> {
    assertRuntimeId(runtimeId);
    await this.downloadArtifact(
      `runtime/${runtimeId}/display/recordings/${seg(recordingId)}/trajectory`,
      path,
      options,
    );
  }

  /** Stream an archived recording's MP4 to a local file in constant memory
   * (Node) — retrievable after the runtime is destroyed. A failed download
   * removes the partial file. */
  async downloadArchiveVideo(
    archiveId: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<void> {
    await this.downloadArtifact(`recordings/${seg(archiveId)}/video`, path, options);
  }

  /** Stream an archived recording's event trajectory (ndjson) to a local
   * file — same constant-memory and partial-file semantics as
   * {@link downloadArchiveVideo}. */
  async downloadArchiveTrajectory(
    archiveId: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<void> {
    await this.downloadArtifact(`recordings/${seg(archiveId)}/trajectory`, path, options);
  }

  /** One artifact download: the transport's streaming primitive serves SSE
   * by default, so the binary body declares its real accept type — caller
   * headers still win. */
  private async downloadArtifact(
    requestPath: string,
    path: string,
    options: RequestOptions,
  ): Promise<void> {
    const stream = await this.http.requestStream({
      method: 'GET',
      path: requestPath,
      service: SERVICES.agents,
      options: {
        ...options,
        headers: { accept: 'application/octet-stream', ...options.headers },
      },
    });
    await writeStreamToFile(stream, path);
  }
}
