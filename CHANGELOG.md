# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.67] - 2026-12-29

- Wrong-region errors expose their correction contract: `region` and `api_base`/`apiBase` are readable on the SDK error type whenever the server names them, so a misconfigured client sees exactly which endpoint to use. No automatic repin or retry — the error tells the truth once and the user fixes the configuration once.
- Region-aware endpoint selection: passing `region` now derives the endpoint — `https://api.<region>.gravixlayer.ai` — so transport and placement always agree, and creates in that client carry the region. An explicit `baseUrl` still wins for custom deployments. Region names are validated on the derivation path, where the name interpolates into the endpoint authority.
- Regionless clients no longer hardcode a placement default: `new GravixLayer()` keeps the well-known endpoint and create bodies omit `region` entirely, so the server resolves the platform default — the default lives in one place and can never drift client-side. `client.region` is now empty when no region was chosen (previously `"us-central-1"`); passing `region` explicitly is unchanged.
- Cloud now follows the identical contract as region: `new GravixLayer()` no longer defaults `cloud` to `"gravix"` — `client.cloud` is empty when no cloud was chosen, and runtime/template create bodies omit `cloud` entirely, so the server resolves the platform default placement (empty cloud means the platform's own cloud today) in exactly one place. This eliminates the latent conflict class where a client-injected cloud could override residency pinning or conflict with a future non-default platform placement. Passing `cloud` explicitly — option or `GRAVIXLAYER_CLOUD` — is carried into bodies exactly as before. Behavior only changes for callers who relied on the implicit cloud pin, and explicit-cloud callers are byte-identical.


## [0.1.66] - 2026-12-12

- Streaming artifact downloads on `desktop` — `downloadRecordingVideo` / `downloadRecordingTrajectory` / `downloadArchiveVideo` / `downloadArchiveTrajectory` write to a local file in constant memory (Node). Artifacts run to multiple gigabytes at the encoder's bitrate ceiling over the duration cap; prefer these over the bytes-returning variants for anything but small clips. A failed download removes the partial file.
- `desktop.type` accepts `secretRef` — a runtime-attached secret typed without entering the caller's context.

- Recording archives: `archiveRecording` copies a recording's artifacts into durable platform storage; `recordingArchives` lists the account inventory; `archiveVideo` / `archiveTrajectory` download artifacts after the runtime is destroyed.
- `display.act` accepts `a11y` tree options — the semantic digest fuses into the same round trip as the screenshot (`ActResult.a11y`); type actions document `secret_ref` resolution.
- `AnthropicComputerDriver` / `OpenAIComputerDriver` — computer-use drivers adapting model-native tool schemas onto the display surface; inputs carry `coordinate_space: "screenshot"` for platform inverse-mapping, each step one `act` round trip.

## [0.1.65] - 2026-12-08

- `publish`: `expiresInSeconds` no longer defaults client-side — omitting it (or passing `0`) publishes a URL that never expires. Explicit positive values are exact seconds, uncapped.

### Added
- `recordingStart` accepts `format: 'mp4' | 'hls'` — absent preserves the exact prior wire shape. The type-derived bound handle picks it up automatically.
- The bound browser handle (`runtime.browser.*`) reaches the full wave surface: `fillForm`, `fetch`, `pauseRules`, `captchaSolve`, `waitControl`, `actionStatus`, `actionCancel`, `bidiEndpoint`, and `bidiEndpointStop` — type-derived delegations (`Parameters<RuntimeBrowser[...]>`) so the bound signatures can never drift from the resource client's. The ergonomic pattern is no longer a second-class citizen.

### Fixed
- `browser.download()` no longer drops the server's `sha256` — the digest is now on the result when `wantChecksum` is set, so callers can actually verify integrity. Previously the field was requested on the wire and silently discarded by typed parsing.

## [0.1.64] - 2026-12-07

### Added
- `browser.open()` completeness: `stealth` (automation-surface hygiene init script on every document), `allowedDomains` (main-frame navigation allowlist), `ignoreCertErrors` (test environments only), and `metadata` (operator key-value labels) — all absent-preserving so default calls are wire-identical to before.
- `browser.downloads()` accepts the server's listing controls: `filter` (substring match on filename/url), `state` (`in_progress`|`completed`|`canceled` — typed union), and `limit`/`offset` pagination.
- Async execution is now validated client-side: passing `wait: false` without an `idempotencyKey` throws `GravixLayerInvalidArgumentError` before any HTTP call. Async execution without idempotency is retry-unsafe — a retried action would execute twice — and the invariant is now enforced at the client boundary rather than only at the server.
- Wave-2 browser surfaces now carry wire-shape test coverage: open hardening fields, downloads filters, checksum threading, captcha-solver configuration, fingerprint mapping, and the async-execution control plane.

## [0.1.63] - 2026-12-07

### Added
- `download()` gains `wantChecksum` — the server's SHA-256 for integrity verification, composed with `metaOnly` on one query string.
- Browser platform depth surface: `actionCancel` cooperatively cancels a running command with truthful terminal replay; `fetch` issues HTTP GET through the browser's own network stack; `pauseRules` sets declarative human-handoff triggers; the fingerprint interface accepts the hardware-coherence fields and recording start accepts the packaging format selector.
- Credential collection (`client.identity.collections`): mint one-time collection links so a human can type portal credentials into the hosted form — values land in a provider without ever crossing the agent's context.


## [0.1.62]

### Fixed
- Corrected the `domains.delete` docstring: withdrawal is unconditional and existing routes keep serving — the previous text claimed the API refuses withdrawal while live routes exist, which no version of the API has ever enforced.

## [0.1.61]

### Added
- `VerifyResult.checkError` on domain verification: true when the
  ownership check itself could not complete (transient failure), so
  callers distinguish "retry the check" from a completed check that found
  no records — the two states the API now reports distinctly.
- Browser extraction/enterprise surface on `client.runtime.browser`:
  `waitControl` blocks until the control mode completes a human handoff;
  `captchaSolve` injects a solver-issued challenge token into the detected
  widget; `actionStatus` polls or long-polls an async command handle;
  `bidiEndpoint` / `bidiEndpointStop` manage the WebDriver-BiDi attach
  endpoint; `fillForm` fills many fields in one call with per-field outcomes.
  Every action verb accepts exactly-once/async execution controls —
  `idempotencyKey` (browser-scoped dedupe with parameter-mismatch refusal)
  and `wait: false` (async acceptance, outcome collected through
  `actionStatus`); both are presence-tracked so default calls are
  wire-identical to before. `fill` accepts `totpSeed` for point-of-use
  RFC 6238 codes. `open` accepts `blockResources` bandwidth policy, `persona`
  seeded coherent fingerprints, and `signAgentUrl` / `signKeySeed`
  request-signing identity.
- `ElementTarget` covers the full locator vocabulary: `label`, `placeholder`,
  `alt`, `title`, `testid` join the existing modes, with `attrs.nth`
  positional selection and exact-match semantics documented on the type.
- `ActionResult` carries the full outcome shape: `interruptedBy` /
  `progress` / `progressTotal` for dialog-interrupted input, `fieldResults`
  for batch fills, and `commandId` / `state` for async execution.

## [0.1.60] - 2026-12-06

### Performance
- Large whole-file uploads parallelize: `file.upload` with a payload of 16 MiB or more writes disjoint absolute ranges four ways concurrently — the first range lands serially so no writer races the file's creation, every later range carries its own position, completion order is irrelevant because the ranges never overlap, and retrying a range is idempotent because an absolute write always lands the same bytes. Range sizing is `min(64 MiB, size/4)` so mid-large files use the full writer count. Appending keeps its exact serial shape, and small uploads stay a single round trip unchanged.
- File uploads are raw streaming now: `file.upload` / `uploadFile` send payload bytes directly as the request body instead of a multipart frame.
- Bulk transfers route to HTTP/1.1: request bodies at or above 1 MiB and downloads of any size bypass the multiplexed lanes — per-frame overhead caps bulk transfers well below what streaming h1 sustains (measured 63.5 vs 90.6 MiB/s on the same path), while small control operations keep the lanes.
- Whole-file downloads parallelize: `file.download` probes with the first range, pins the exact size with one metadata call only when the probe comes back full, fetches the remaining exact ranges four ways concurrently, and assembles in order. Small files still complete in a single round trip; explicit `offset`/`length` reads are unchanged. Measured against production: 512 MiB downloads at 80-92 MiB/s versus the ~55 MiB/s single-stream ceiling, checksum-verified.


### Added

- Custom domains (`client.domains`): verification challenges with exact
  DNS instructions (`create` / `list` / `get` / `verify` / `delete`) and
  the route lifecycle (`attach` / `listRoutes` / `getRoute` / `repoint` /
  `detach` / `refresh`). `verify` returns `recordsSeen` — the exact TXT
  records found when verification does not complete — so tenants can debug
  their own DNS. Targets are a discriminated union (`runtimeId` + `port`
  for a web service, or `agentId` for an agent endpoint) enforced at
  compile time, with port range validation before any request; responses
  parse into typed `DomainVerification` / `DomainRoute` / `DnsRecord`
  objects.

## [0.1.59] - 2026-12-04

### Added
- Idle auto-pause is a first-class runtime lifecycle surface: `create` accepts `autoPause` / `idlePauseSeconds`, `RuntimeInfo` reads back `autoPause` / `idlePauseSeconds` / `idlePaused`, `runtimes.setIdleConfig(runtimeId, { autoPause, idlePauseSeconds })` (and the bound `runtime.setIdleConfig`) updates a live runtime, and fork options accept `autoPause` / `idlePauseSeconds` overrides — absent, children inherit the parent's posture.

## [0.1.58] - 2026-12-03

### Added
- HTTP/2 stream pacing in the lane transport: mutation (non-read) stream
  fires on each lane's session are spaced 2ms apart so a burst does not
  reach the server as one simultaneous clump. Measured against the
  production API at n=100 creates across alternating and randomized
  orderings, pacing lowered create p50 by 15-50ms in every healthy-server
  pair while wall time stayed even. Reads (GET/HEAD/OPTIONS) are never
  paced — measured read throughput is identical with pacing on or off — so
  high-rate polling, listing, and file-read traffic is unaffected. The
  first fire and any fire after the gap has elapsed are exempt, so
  sequential and single-request traffic never pay it.
  `GRAVIXLAYER_H2_STREAM_GAP_US` overrides the spacing in microseconds;
  `0` disables it. Streamed-body writes, finishes, and flow-control signals
  that arrive while a stream's fire is paced are held per stream and
  replayed in order once it fires, so bodies are never truncated by the
  pacing window. A request cancelled before its paced fire is never
  transmitted at all.
- Redundant racing DNS resolution: when the primary A-record query has not
  answered within 25ms, a second query fires through rotated resolver
  servers and the first good answer wins. Slow or lossy resolvers cost the
  stagger rather than the resolver's full retry budget; fast resolution
  never fires the second query. `GRAVIXLAYER_DNS_RACE_MS` tunes the stagger
  in milliseconds; `0` disables the redundant query.

### Added
- `runtime.create` accepts `wait` and `mcp`. With `wait: false` the API
  acknowledges creation immediately and the runtime boots asynchronously —
  the returned runtime reports status `creating` until provisioning
  finishes. `mcp` passes an MCP attach spec (`{ servers: [...] }`) through
  at boot.
- `RuntimeInfo` carries `os`, `arch`, and `errorMessage`, with matching
  accessors on the runtime handle. `errorMessage` holds the failure detail
  when a runtime enters the `error` state. `RuntimeInfo` also carries
  `walletPaused` — true when the runtime was paused by wallet enforcement
  rather than by an explicit lifecycle call — and live metrics carry
  `networkEgressDrops`, the count of packets dropped on egress by the
  guest network stack.
- `runtime.getLiveMetrics` (and the handle method) reads a single
  point-in-time system snapshot straight from the guest: load averages,
  file-descriptor usage, process count, kernel version, per-packet network
  counters, and disk operation counts alongside the core usage gauges.
- `RuntimeMetrics` additionally parses `loadAvg1m`/`loadAvg5m`/`loadAvg15m`,
  `uptimeSeconds`, `processCount`, and `iowaitPercent` when the API reports
  them.
- `agents.getQuota` reads the account's tier limits and live consumption
  across vCPU, memory, disk, and the API rate limits.
- `templates.retryBuild` starts a fresh build from the same definition as a
  previous one, returning the new build's id.
- `identity.providers.listByType` lists the account's providers of one type
  (`oauth2`, `oidc`, or `api_key`).
- `identity.providers.listAPIKeys` lists a provider's or project's redacted
  API-key credentials — metadata, usage counters, and revocation state;
  key material is never returned.

- `agents.getBillingSummary` reads the account's usage and cost rollup for
  one billing period — cpu/ram/storage hours and costs, runtime counts, and
  per-cloud/per-region breakdowns. `agents.getBillingHistory` pages the
  metered runtime sessions, and `agents.getUsageChart` reads time-bucketed
  usage series for the `runtimes`, `cpu-hours`, `ram-hours`, `storage`, and
  `costs` kinds.

## [0.1.57] - 2026-12-01

### Fixed
- Explicit-length downloads wider than one chunk page instead of silently
  truncating: a single request with `length` above the server's per-request
  ceiling came back short and the byte count alone could not tell a
  truncated page from end-of-file. Chunked requests never straddle the
  ceiling, so a short page can only mean the file ended.

## [0.1.56] - 2026-12-01

### Fixed
- Large downloads and uploads no longer crawl on high-latency links. The
  HTTP/2 transport now opens streams with a 16 MiB stream window and a
  32 MiB connection window on both connect paths instead of the 64 KiB
  defaults, which capped a single transfer at roughly 2 MiB/s per 30 ms of
  round-trip time. Transfers that stayed local are unchanged; transfers
  crossing a WAN improve by an order of magnitude.

## [0.1.55] - 2026-11-24

### Fixed
- `file.download` and `file.downloadText` no longer fail on files larger
  than the per-request response cap. A call with no `length` (or `0`) now
  pages fixed-size range requests and joins them, so whole files of any
  size come back in one call. Pages run sequentially because each request's
  byte range must follow the last byte received. An explicit
  `offset`/`length` keeps its single-request semantics — callers who page
  their own ranges are unaffected.

## [0.1.54] - 2026-11-24

### Fixed
- `file.upload`, `file.uploadFile`, and `file.write` (via the binary path)
  no longer fail on payloads larger than the per-request part cap. An
  oversized payload is now split into sequential appended requests — the
  first chunk honors the caller's `append` flag and every later chunk
  appends — so one `write`/`upload` call still lands as one file. `writeMany`
  inherits the behavior through `upload`. Chunks run sequentially because
  append order is byte order.

## [0.1.53] - 2026-11-22

### Changed
- The default cloud and region are now `gravix` / `us-central-1` (were
  `aws` / `us-east-1`). Runtimes and template builds that name no placement,
  and set no `GRAVIXLAYER_CLOUD` / `GRAVIXLAYER_REGION`, land there. Pass
  `cloud` / `region` to the client or the call to keep another placement.
- `examples/templates/dockerfiles/base-osworld.Dockerfile`: the Chrome for
  Testing install no longer ships a hardcoded stale version. An empty
  `CHROME_FOR_TESTING_VERSION` (the default) resolves the current Stable
  channel release at image-build time, so builds always ship the latest
  stable browser; set the arg explicitly to pin a reproducible build.

## [0.1.52] - 2026-11-18

### Added
- `file.write` accepts `append: true` to extend an existing file, and
  `file.upload`/`file.writeMany` forward `append` to the upload endpoint.
- `file.read` and `file.download`/`downloadText` accept `offset`/`length`
  to page a byte range; the read response's `size` reports the file's
  total size.
- `file.write` routes content that would exceed the JSON request cap
  through the binary upload endpoint automatically — escape-heavy or
  multi-megabyte strings no longer fail with a payload error.

### Fixed
- `base-osworld` example Dockerfile builds again — rebased onto the
  Ubuntu 24.04 desktop base (matches `base-desktop`), drops noble's
  stock `ubuntu` user so uid 1000 belongs to `user`, and installs the
  in-guest server's Python deps with `pip --break-system-packages
  --ignore-installed` so debian-managed wheels without RECORD
  (blinker et al.) no longer abort the build. Also picks up the
  Firefox archive-mirror fallback and drops Thunderbird, which noble
  no longer needs a tarball workaround for.
- `base-desktop` example Dockerfile header comment corrected to say
  Chrome comes from Google's stable channel (the file already
  installed the `.deb`; only the comment was stale).

## [0.1.51] - 2026-11-05

### Added
- `SecretInput.allowedOrigins`, `UpdateSecretOptions.allowedOrigins` and
  `addSecret`/`create` support for origin-bound secrets.
- `BrowserOpenOptions.captchaPolicy` (`"handoff"`) + `fingerprint`, a new
  `BrowserFingerprint` type, and `contextCreate` proxy credentials
  (`proxyUsername`, `proxyPasswordSecretRef`) / `fingerprint`.

### Changed
- `base-desktop` and `base-osworld` template Dockerfiles install Google
  Chrome from the official stable `.deb` channel for the build
  architecture (amd64 or arm64), same as `base-browser` — replacing the
  Chrome for Testing zip, so headed sessions show real Chrome chrome.
  The desktop app entry keeps the `chromium.desktop` filename the dock
  favorites pin but now points at real Chrome with the `google-chrome`
  icon and `StartupWMClass=Google-chrome`. `base-osworld` additionally
  keeps a `/usr/local/bin/google-chrome` shim to a pinned Chrome for
  Testing build (now arch-selected `linux64`/`linux-arm64`, was
  amd64-only) because OSWorld task configs need
  `--remote-debugging-port` on the default profile, which branded
  Chrome ≥136 refuses.

## [0.1.50] - 2026-11-04

### Changed
- `base-browser` template Dockerfile now installs Google Chrome from the
  official stable `.deb` channel for the build architecture (amd64 or
  arm64) instead of a Playwright Chromium build. Google's apt repo and
  daily refresh hook are disabled so the image stays immutable. The
  `google-chrome.desktop` entry carries `--no-first-run` /
  `--no-default-browser-check` so desktop-launched Chrome skips the
  first-run Terms of Service screen (which is flag-gated and ignores
  policies and prefs).
- `base-desktop` and `base-osworld` template Dockerfiles install Google
  Chrome for Testing (pinned stable build) selected by build
  architecture (`linux64`/`linux-arm64`) instead of a Playwright
  Chromium build; the desktop app entry is now named Google Chrome. The
  `chromium.desktop` Exec carries the same first-run suppression flags.

### Added
- Live-view HITL parity with the desktop plane: `browser.viewControl(bid,
  mode)` (also reachable as `runtime.browser.viewControl(...)`) sets the
  takeover mode `shared` | `human` | `agent` for a browser's screencast
  feed — `human` rejects agent input while a human holds control,
  `agent` drops viewer input. `DesktopStatus.viewers` and
  `BrowserInfo`/`BrowserStatus` `viewers` + `controlMode` expose the
  presence roster: every participant joins with `{id, name, color,
  agent}` identity and publishes a labeled cursor, including the
  agent's own `_agent` slot fed from real input dispatch.

- `user` on `runCommand`, PTY create, and display launch/open options,
  serialized to the wire's `user`; `startUser` on agent build config
  and the template builder, serialized as `start_user`.

### Fixed
- **`emulate` now serializes to the wire's flat fields** — `viewport`
  `{width, height, scale}` maps to `width`/`height`/`device_scale_factor`,
  `geolocation` to `geolocation_lat`/`geolocation_lon`/`geolocation_accuracy`,
  and `timezone` to `timezone_id`. Previously those options were sent under
  keys the API does not read, so the overrides were silently dropped. Also
  added `mobile`, `contextId`, and `clear` (drops every override on the
  scope).
- **Missing scoping options added**: `targetId` on `interceptClear`,
  `auth`, `replay`, and `fork`; `stepTimeoutMs` on `replay`; `fps` and
  `quality` on `recordingStart`; `url` filter on `cookies`; `content`
  accepts an omitted `targetId` for the active tab.

## [0.1.48] - 2026-11-01

### Added
- **Full wave A-D browser surface on `client.runtime.browser`**:
  `emulate`, `intercept`/`interceptClear`, `auth` (`secretRef`-capable),
  `extensionLoad`/`extensionUnload`, `cdpEndpoint`/`cdpEndpointStop`,
  `approvalRequest`/`approvalResolve`, `content`, cookie ops
  (`cookies`, `setCookie`, `deleteCookie`, `clearCookies`),
  `downloadDelete`, per-target recording (`recordingStart`,
  `recordingStop`) plus `recordingExport`, profile archives
  (`profileExport`, `profileImport`), `replay`, and `fork`. New action
  verbs — `select`, `check`, `uncheck`, `focus`, `blur`,
  `scrollIntoView`, `dragTo`, `upload` — ride the same
  `actions/{verb}` route with the shared target/settle contract.

## [0.1.47] - 2026-10-31

### Added
- **`dpi` on `display.enable()` / `display.resize()`** and **`dir` on
  `display.record.start()`**: set screen density at create/resize time
  and choose a guest output directory for recording artifacts.

## [0.1.46] - 2026-10-31

### Fixed
- **`view()` docs** described pre-rotation minting ("repeat calls return a
  token-less URL unless `rotateToken` is set"). The API rotates on every
  call — the docs say so: every `view()` returns a working link, each mint
  invalidates the previous token, and `rotateToken` is accepted but no
  longer needed.

## [0.1.45] - 2026-10-30

### Added
- **`templates.list({ includeInactive: true })`** — lists the account's
  unpublished templates (pending, building, or failed builds still
  holding their name) so they can be retried or deleted. `TemplateInfo`
  gains `isActive`, `latestBuildId`, and `latestBuildStatus`.

## [0.1.44] - 2026-10-29

### Added
- **Recording artifact downloads.** `desktop.recordVideo(recordingId)` and
  `desktop.recordTrajectory(recordingId)` return the recording's MP4 / ndjson
  artifact bytes as `Uint8Array` — `GET .../recordings/{rec}/video` and
  `/trajectory` — on the resource and the bound `Runtime` object.

### Changed
- **Desktop template is Ubuntu 24.04.** `base-desktop.Dockerfile` builds on
  `ubuntu:24.04` (GNOME 46); `base-browser.Dockerfile` gains `xauth` and a
  fuller font set. New `base-osworld.Dockerfile` ships the OSWorld research
  desktop image.

## [0.1.43] - 2026-10-27

### Changed
- **Storage buckets are one public resource.** `storage.buckets.create`
  provisions a managed bucket, `storage.buckets.connect` connects an existing
  S3/S3-compatible bucket, and `list`/`get`/`verify`/`delete` operate on both
  through `source: "managed" | "external"`. Mounts take only
  `{kind: "bucket", bucket: "<id-or-name>"}`; `storage.links` and the mount
  `link` field are removed.
- **Mount validation rejects credential fields on bucket mounts.**
  `credentialProvider`/`credentialSecret` are git-mount fields; a bucket
  mount carrying them now fails locally instead of being silently ignored —
  matching the other stray-field refusals and the Python SDK and CLI.

### Added
- Desktop accessibility plane: `desktop.a11ySnapshot` (scope/roles/name
  filters, `visibleOnly`, `diff` + `rev` deltas), `desktop.a11yFind`, and
  `desktop.a11yAction` (`click`, `focus`, `invoke`, `set_value`, `type`)
  acting on snapshot-stable `d{n}` refs, with damage-driven settle —
  matching the API's `display/a11y/*` routes.
- Display recordings: `desktop.recordStart` (`include`, `windowId`,
  `label`), `recordings`, `recording`, `recordStop`, `recordMark`,
  `recordDelete`, plus `desktop.viewControl(mode)` for the
  `shared`/`human`/`agent` takeover modes. `DisplayStatus.controlMode`
  and `DisplayInfo.controlMode` report the live mode.
- Browser events stream: `browser.events()` — an async generator over the
  SSE feed (`seq`, `kind`, `target_id`, `usec`, `detail`) with `since` /
  `lastEventId` resume and `waitMs` long-poll bounds.
- Browser contexts and storage state: `browser.contextCreate` (proxy +
  seeded storage), `contexts`, `contextDelete`, `storageExport`,
  `storageImport` in the Playwright-compatible `{cookies, origins}` shape;
  `browser.targets` accepts `contextId` and `BrowserTargetInfo` carries
  `contextId` back.
- `BoundDesktop`/`BoundBrowser` expose every new method minus the
  `runtimeId` argument.

### Fixed
- `desktop.act` mangled a flat `key` action. `normalizeAction` treated
  `key` as a nested record and ran `Object.entries` on a string, so
  `{kind: "press", key: "escape"}` went on the wire as
  `key: {0: 'e', 1: 's', …}` and the guest answered "unknown key ''".
  `DisplayAction.key` now accepts `string | Record` and a string passes
  through verbatim — matching the wire shape and the Python SDK.

## [0.1.42] - 2026-10-25

### Fixed
- `desktop.components`/`component`/`logs` parsed invented response fields
  (`state`, `sub_state`, `next_cursor`, `timestamp`) — the wire sends
  `active`, `sub`, `result`, `restarts`, `started_usec` and a `cursor`
  page token, so the session plane returned empty values. `DesktopComponent`
  is now `{name, unit, active, sub, result, restarts, startedUsec}` and
  `DesktopLogs` is `{entries: [{usec, unit, priority, message, identifier}],
  cursor}` — pass `cursor` back for the next page.

## [0.1.41] - 2026-10-25

### Changed
- **`runtime.desktop` is now the single computer-use surface** — it merges
  the pixel plane (screenshots, mouse, keyboard, windows, apps, clipboard,
  `act`, live view) with the session plane (`components`,
  `startComponent`/`stopComponent`/`restartComponent`, `logs`). The
  `runtime.display` accessor is removed; all its methods are reachable
  under `runtime.desktop` unchanged. Simple conveniences added:
  `leftClick`/`doubleClick`/`rightClick`/`middleClick`,
  `mousePress`/`mouseRelease`, `moveMouse`, and `write`. The bound
  `sandbox.desktop` on a `Runtime` exposes the full surface.

### Fixed
- `browser.evaluate` now sends the 30s default `timeout_ms` on the wire —
  previously an unset timeout was omitted, so the call ran without the
  documented bound (Python parity).
- `desktop.screenshot` derives `timeout_ms = waitStableMs × 4` when only
  `waitStableMs` is given — previously it fell back to the server default,
  which could cut a long settle short (Python parity).

### Added
- **Browser navigation verbs** — `runtime.browser.back()`, `.forward()`,
  `.reload()`, and `.activate(targetId)` are now first-class methods on
  both the resource and the bound `runtime.browser` handle (previously
  only reachable through the generic `.command(verb)`), matching the
  Python SDK surface.
- **Public exports** — `RuntimeBrowser`, `RuntimeDesktop`, `RuntimeDisplay`,
  `BoundBrowser`, `BoundDesktop`, and all browser/desktop/display types
  (`BrowserInfo`, `BrowserTargetInfo`, `ElementTarget`, `ActionResult`,
  `DesktopStatus`, `DisplayStatus`, …) are now exported from the package
  root; previously none of the computer-use types were importable.
- `templates.streamBuildEvents(buildId, { afterSeq? })` — async generator
  over the durable build event log (SSE): stored events replay first, then
  live `step`/`stdout`/`stderr`/`status` output until `stream_end`.
  Pass `afterSeq` (last received `seq`) to resume a disconnected consumer.

## [0.1.40] - 2026-10-24

### Added
- `display.enable({ mode, display })` — `'auto' | 'spawn' | 'attach'`:
  attach to the image's session display or spawn a virtual one.
- `display.info()` (live geometry, dpi, attached state),
  `display.position()` (live pointer coordinates) and `display.keys()`
  (the key names `press`/`hotkey` accept).
- `display.screenshot({ format: 'webp', maxWidth, maxHeight, cursor })` —
  aspect-fit bounds, pointer compositing, and the reply's `scale` factor
  for coordinate mapping.
- Pointer actions: `click({ clickCount, modifiers, coordinateSpace })`,
  `down()`, `up()`, `drag(toX, toY, { from, steps, durationMs })`,
  `scroll({ modifiers })`.
- Keyboard: `press({ modifiers })`, `hotkey({ modifiers })`, and
  `type({ mode: 'paste' })` — clipboard-staged typing for large blocks.
- `display.getClipboard()` / `display.setClipboard(text)`.
- `display.view({ role: 'watch' })` mints a view-only link and returns
  `viewToken` plus `watchUrl` — the `browserUrl` with `&vt=` already
  composed, ready to open; `display.stopView()` frees the view port.
- `runtime.desktop` — `status()`, `component(name, op)`, and
  `logs(name, { cursor, max, priority })` journal paging on
  desktop-template runtimes.
- `display.act({ actions, settleMs, timeoutMs, observe })` — one agent
  step in a single call: ordered inputs, settle, and the observation shot;
  replies `{ settled, rev, screenshot }`.
- Frame revisions: `DisplayScreenshot.rev`/`unchanged` and
  `screenshot({ ifRev })` skip encode+transfer when the frame is
  unchanged; `waitStable` replies carry `rev`.
- `display.resize(w, h)` live-resizes and returns the new geometry;
  `display.view({ windowId })` streams one window's pixels.
- Windows and apps: `display.windows({ windowClass })`,
  `display.windowOp(id, op, { at, size })`, `display.apps()`,
  `display.launchApp(app, { uri, waitWindow, timeoutMs })`, and
  `display.open(target, { waitWindow })`.
- `display.getClipboardImage()` / `setClipboardImage(pngBase64)` — PNG
  payloads alongside the text clipboard.
- `browser.view()` returns `watchUrl` (and `viewToken` when one applies):
  headed browsers stream through the token-gated display view, so the
  ready-to-open link composes `&vt=` in; headless screencasts return the
  bare `browserUrl` unchanged.
- `browser.view({ role: 'watch' })` mints a view-only link — the
  `viewToken`/`watchUrl` capability sees frames but can never inject
  input, matching `display.view`.

### Changed
- `create({ agentId })` throws an explicit deprecation error instead of
  sending the removed field — the API rejects `agent_id` outright;
  per-runtime MCP policy attaches via the `mcp` spec.
- `browser.navigate({ waitUntil })` accepts `'commit'` instead of the
  invalid `'none'` — `commit | domcontentloaded | load | networkidle`
  matches the server's real wait modes.
- `browser.evaluate` returns the expression's parsed JSON `value`
  (`unknown`) — objects and arrays previously read as `''`, and scalars
  lost their type to stringification.
- `browser.dialog` defaults `autoDismiss` to `false` — `true` restores the
  auto-dismiss policy and dismisses the open dialog, so the old default
  could never answer one. Matches the Python SDK.
- `browser.screenshot` accepts `quality` (JPEG only, 0–100).

### Fixed
- `runtime.browser` percent-encodes `browserId`, `targetId`, and
  `downloadId` in route paths — an id containing `/`, `?`, or `#`
  previously corrupted the route.
- `display.scroll` sends `x`/`y` only when given — the server positions the
  pointer before the wheel, and `x: 0`/`y: 0` are now distinguishable from
  unset (previously both serialized as `0`).
- `display.view` and `browser.view` accept `rotateToken` to mint a fresh
  auth token for the watch URL (invalidates the previous one); docstrings
  now correctly say only `browserUrl` carries the token.
- `WindowOp` accepts `'fullscreen'`/`'unfullscreen'` — the server supports
  both ops but the union type rejected them.

### Templates
- **`base-browser`** (`examples/templates/dockerfiles/base-browser.Dockerfile`) —
  the desktop-less browser template for `browser.*` / `display.*` usage.
- **`base-desktop`** (`examples/templates/dockerfiles/base-desktop.Dockerfile`) —
  a full Ubuntu 22.04 GNOME 42 desktop on a virtual display, up at boot.
  Ships Firefox ESR, Chromium, VS Code, LibreOffice and the core desktop
  apps, with accessibility on. Display, geometry and user are in
  `/etc/gravixlayer/desktop.json`.

### Tests
- `tests/storage.e2e.test.ts` — opt-in live suite for `client.storage`:
  managed buckets, static-credential external buckets, git mounts,
  pause/resume + kill-detach lifecycle, read-only enforcement, and guest
  credential hygiene. Runs only with `GRAVIXLAYER_E2E=1` plus an API key;
  reads `~/.config/gravix-test/aws.env` for test credentials.
## [0.1.39] - 2026-10-15
### Added
- `client.storage` — storage mounts end to end: `storage.buckets`
  (`create`/`connect`/`list`/`get`/`verify`/`delete` for managed and external
  S3/S3-compatible buckets; static secret references or `oidc` role assumption —
  credential material never crosses the SDK), and `storage.mounts`
  (`attach`/`list`/`detach` on a running runtime). `sandbox.mounts` is bound on
  every runtime handle, and `runtime.create({ mounts })` attaches bucket and git
  mounts at boot. `MountInput` validation runs locally — bad paths, missing
  bucket targets, non-https endpoints or git URLs fail before the request leaves
  the process.

## [0.1.38] - 2026-10-14
### Added
- `client.runtime.display` — the pixel plane: `enable`/`disable`/`status`,
  `screenshot` (`waitStableMs`, region, format), `click`/`move`/`scroll`,
  `type`/`press`/`hotkey`, `waitStable`, `view` (returns a watch URL — the
  route composes the services tunnel). Drives the runtime's screen
  for surfaces the DOM cannot address — dialogs, canvas, native windows.
- `client.runtime.browser` — the semantic plane: `open`/`close`/`list`/
  `status`, `navigate` (+`back`/`forward`/`reload` via `command`),
  `snapshot` (element digest with `ref` targets), `evaluate`, element
  actions `click`/`fill`/`type`/`press`/`hotkey`/`scroll` with actionability
  and post-action settle, `dialog`, `downloads` (+`waitName`)/`download`,
  per-target `pdf`, `view`. `goto(url)` auto-opens the default
  browser on first use; `dblclick`/`hover` join `click` in the actions set. Actions accept a `ref` from `snapshot()`, a
  `{by, value}` selector, or `{x, y}` coords; `fill` takes `secretRef` so a
  stored secret types without crossing the client. `runtime.display` and
  `runtime.browser` are bound on every sandbox handle.
### Fixed
- Error messages now carry the HTTP status when the API returns an
  empty or unparseable error body — `Request failed (HTTP 404).`
  instead of a bare `Request failed.` — so a routing mistake (for
  example a base URL that already ends in `/v1`) is diagnosable.

## [0.1.37] - 2026-10-10
### Added
- `runtime.file.delete(runtimeId, path, { recursive: true })` and the
  bound `rt.delete(path, { recursive: true })` remove a non-empty
  directory tree (`DeleteOptions.recursive`, default `false`).

## [0.1.36] - 2026-10-10
### Changed
- `timeout` is now the product duration in seconds everywhere, matching the
  API and the Python SDK. `runtime.create({ timeout })` is the sandbox
  lifetime; `runCmd`/`runCode`/`streamCmd`, `git` operations, `fork`,
  `snapshots.fork`, `agents.deploy`, `setTimeout`, and `readyCmd` all take
  their duration in seconds under that one name.
- `timeoutSeconds` was removed from every option surface and now throws —
  pass the duration in seconds as `timeout`.
- The per-call HTTP deadline is `requestTimeoutMs` in milliseconds on every
  method (`0` disables it; the client `timeout` stays the default). Any
  `timeout` previously passed as an HTTP deadline — for example
  `create({ timeout: 60000 })` or `kill({ timeout: 5000 })` — moves to
  `requestTimeoutMs`.
- A snapshot restore still uses the 180-second HTTP budget when
  `requestTimeoutMs` is not set; other creates keep the client timeout.

## [0.1.35] - 2026-10-09
### Fixed
- A buffered HTTP/2 body is sent with its headers. The lane thread ends that
  stream before it returns to its event loop, so a JSON POST no longer waits
  for a write acknowledgement to come back before the server can read the
  body. Response slices are copied once out of the session read buffer, which
  stays on the lane thread, and a one-chunk body is not copied a second time.
## [0.1.34] - 2026-10-08
### Fixed
- HTTP/2 lane handshakes no longer share one thread. A burst's later lanes
  were finishing TLS only after the earlier lanes had verified the
  certificate, even though every server flight had already arrived. Each lane
  now handshakes on its own thread. The threads finish their one-time TLS
  init while the module loads, so the first request does not wait for one
  to start.
## [0.1.33] - 2026-10-08
### Fixed
- A burst of requests no longer waits while HTTP/2 lanes take turns
  connecting. All of an origin's lanes now call `tls.connect` in one turn —
  during construction when the address is already known, and inside the DNS
  callback otherwise — instead of each lane awaiting the lookup and then
  dialing only after the previous lane's connect returned. The TLS stack is
  initialized while the module loads, so that one-time cost is not part of
  the first burst.
## [0.1.32] - 2026-10-08
### Changed
- Thin per-request dispatch pipeline: a request that finds an already-open
  HTTP/2 lane now goes straight to the stream write — the pool keeps a
  resolved-session handle per lane so the common path skips the async
  session machinery entirely. The retry envelope is a single loop instead
  of nested per-attempt functions, the request URL is parsed once in `send`
  and carried through `WireRequest`, non-form bodies no longer copy the
  header object, and `reply.read()` resolves through a promise chain rather
  than an async wrapper. Burst latency drops correspondingly.
## [0.1.31] - 2026-10-08
### Changed
- Renamed `warmup()` to `connect()` (the old name remains as a deprecated
  alias). The constructor now opens every pooled HTTP/2 session eagerly —
  handshakes run in parallel alongside the DNS prefetch — so a burst of
  requests lands on warm connections instead of queueing inside the first
  measured calls while lanes dial.
## [0.1.30] - 2026-10-06
  The constructor now fires the first lane's handshake alongside the DNS
  prefetch, so a create called right after `new GravixLayer()` finds a
  session mid-handshake instead of starting one. `preconnect()`/`warmup()`
  open the whole pool up front, and the HTTP/1.1 fallback spreads its
  sockets across the same answer list.
## [0.1.29] - 2026-10-06
### Added
- `examples/templates/dockerfiles/` — ready-to-build Dockerfile set matching
  the Python SDK: `base`, `dax`, `agent-codex`, and `agent-claude`. All four
  share the lean base layer (toolchain, git, Node 24, uv + Python 3.14 venv);
  `dax` is the ComputeSDK DAX-ready shape; the agent images add the Codex and
  Claude Code CLIs on top.

### Changed
- Node hostname resolution uses an A-record query (`dns.resolve4`) instead of
  `dns.lookup` / `getaddrinfo`. The system resolver walks nsswitch on the
  libuv thread pool, which was a flat tens of milliseconds on the first
  create even when the DNS server and the API were under a millisecond away.
  Names that exist only in the hosts file still fall back to `dns.lookup`.
  A timeout does not fall back.
- The TLS trust store is built while the package loads, and every handshake
  reuses that context. The previous warm was deferred to a microtask, so it
  still ran inside the first request.
- HTTPS requests no longer pile onto a single HTTP/2 connection under burst.
  The transport keeps up to four sessions per origin, opened lazily: the
  first request that finds every live lane already carrying four requests
  fills the pool at once, so a burst spreads over parallel connections whose
  handshakes run together while sequential callers keep one session forever.
  Each lane pins a different address from the DNS answer, and a lane that
  fails reconnects to the next address instead of the one that just failed.


## [0.1.28] - 2026-10-05 
### Changed
- Node transport machinery now warms while the package is imported instead of
  inside the first client, so module initialization no longer sits on the
  first request's critical path.
- Constructing a client resolves the API hostname while the transport loads.
  The lookup overlaps that work, and the answer serves the first request;
  a failed lookup is never cached, so requests unaffected by it simply look
  the host up again.
- `preconnect()`/`warmup()` resolve the origin in parallel with module
  loading rather than after it.

## [0.1.27] - 2026-10-05 
### Changed
- `http2` now defaults to `true` on Node. Requests multiplex on one HTTP/2
  session per origin, shared across client instances in the process — a second
  client never pays a second handshake — and an origin that does not offer
  HTTP/2 falls back to the HTTP/1.1 keep-alive pool automatically. Pass
  `http2: false` to always use HTTP/1.1 keep-alive. Custom `fetch` and
  non-Node runtimes are unaffected.
- Node transport reworked for lower first-request latency. `node:*` modules
  load synchronously where the runtime allows it, the TLS trust store is built
  while DNS resolves, and `warmup()`/`preconnect()` now actually opens the
  HTTP/2 session instead of deferring it to the first request.
- API calls skip building `Response`/`Headers` objects on the hot path: the
  transport consumes status, headers, and raw bytes directly, so less work
  sits between the wire and your result. Responses to a caller-supplied
  `fetch` behave exactly as before.

### Fixed
- A request body read that outlives a torn-down socket now fails fast instead
  of waiting on a completion that never arrives.

## [0.1.26] - 2026-09-30 
### Added
- `runtimes.fork` — fork a running runtime into `count` (1–100) independent
  children from one capture. `ForkRuntimeOptions` covers `count`,
  `timeoutSeconds`, `persistSnapshot`/`name` (keeps the capture as a named
  snapshot), plus `envVars`/`metadata` overrides merged over the parent's.
- `snapshots.fork` — start `count` runtimes from an already-saved snapshot
  with no capture and no source-runtime requirement (`ForkSnapshotOptions`).
- `ForkResponse`/`ForkError` types plus `forkRuntimes`/`forkErrors` helpers
  that split the per-child results.

- `runtime.git.clone`/`pull`/`push`/`fetch` accept `timeoutSeconds` — a
  per-operation server-side deadline (default 300s, maximum 900s) so remote
  operations fail with a timeout error instead of holding the request.

## [0.1.25] - 2026-09-29  
### Added
- `FileReadResponse.contentBase64` — the exact file bytes for binary reads
  (the API emits it when content isn't valid UTF-8; `content` stays the lossy
  preview).

## [0.1.24] - 2026-09-26
### Changed
- `runCmd` and `streamCmd` accept `timeoutSeconds: 0`. That sends `timeout: 0`, which is the server default: 300 seconds in the foreground and no deadline in the background. The HTTP timeout stays the client default.

### Fixed
- A streamed command keeps `error` from the `end` event. A unary command already did. `streamCmd` includes it on the end event, and `runCmd` puts it on the result.
- A background command that exits before it has a pid returns a handle with `pid: null`. `wait()`, `refresh()`, and `kill()` return that result and do not call the command routes. Before, the handle stored pid `0` and those calls failed before the exit code could be read.
- The package no longer depends on an older published copy of itself. That dependency had come back in the working tree and would have installed a second copy of the SDK.
- An agent source archive leaves out `.env`, `.env.*`, and `.envrc`. `.env` and `gravixlayer/.env.local` are still loaded as the build environment.

## [0.1.23] - 2026-09-26
### Fixed
- `CommandHandle.disconnect()` stops every open `wait()` on the handle. Before, it stopped only the most recent one, and never a wait that was given its own `signal`. A caller's `signal` still stops only its own wait.
- The package no longer depends on an older published copy of itself, so an install pulls in one copy of the SDK.
- `VERSION` and the `user-agent` header report the installed version. They were stuck at 0.1.13.
- A response body is read under the call's `timeout` and `signal`. Before, a server that sent headers and then stalled could hang the call forever. A stalled, aborted, or broken body now throws `GravixLayerTimeoutError`, `GravixLayerAbortError`, or `GravixLayerConnectionError`.
- A stream that breaks partway through throws `GravixLayerConnectionError`, `GravixLayerAbortError`, or `GravixLayerTimeoutError` instead of a raw `TypeError`.
- `streamCmd`, `runCode`, and `streamCode` throw `GravixLayerConnectionError` when the stream closes before its final event. Before, they returned as if the run had finished.
- The Node HTTP client resolves a hostname again every 30 seconds and moves off an address that refuses or times out on connect. Before, it kept the first answer for the life of the client.
- A connect failure no longer turns HTTP/2 off for an origin for the life of the client. Only a server that does not offer HTTP/2 moves the origin to HTTP/1.1.
- `ServiceHandle.request` rejects a path that resolves to another origin, so the service's access token is never sent there.
- `TemplateBuilder.waitForUrl`, `waitForFile`, and `waitForProcess` quote their arguments, so a value with spaces or shell characters reaches the command unchanged.
- Building an agent from a project directory reads `.env` lines written as `export KEY=value`.
- An archive entry path with a `..` segment is rejected, and a path that starts with a backslash stays relative.
- An error event from `file.watch` throws `GravixLayerError`. It was `GravixLayerInvalidArgumentError`, which reads as a caller mistake.
- A command result's `durationMs` falls back to a monotonic clock, so a system clock change can't make it negative.
- `command.get`, `command.kill`, and `command.connect` reject a `pid` that isn't a positive integer before sending a request.
- Aborting an HTTP/2 call after its headers arrive cancels the stream on the server and fails the body read with an abort error. Before, the stream stayed open and the body ended as if complete.

### Changed
- A background `runCmd` with output callbacks no longer drops a failure while following the output. A broken stream or a callback that throws goes to the new `onError` option and stays on `handle.error`. Stopping the follow with `disconnect()` or `signal` is not a failure.
- The API key is sent only to the API's origin. A request to another origin, such as `agents.invoke` and `agents.stream` calling an agent's endpoint, does not carry it. Pass an `authorization` header on the request if that endpoint needs one.
- `agents.invoke` and `agents.stream` remember each agent's endpoint instead of looking it up on every call. A failed call or `agents.destroy` forgets it.
- `FormData` bodies sent by the Node HTTP client stream with an exact `content-length` instead of being buffered in memory first.
- Telemetry spans leave the query string out of `url.full`.
- Reading a project directory for an agent build lists and reads files in parallel.
- `agents.stream<T>()` yields `T | RawStreamEvent`. An event whose data is not JSON already arrived as `{ raw }`; the type now says so. Check `'raw' in event` before reading your own fields.

### Added
- `onError` on `runCmd` options, `CommandHandle.error`, and `CommandHandle.follow()`, which follows output in the background with the same callbacks. New `CommandFollowOptions` type.
- `RawStreamEvent` type for a streamed event whose data is not JSON.

## [0.1.22] - 2026-09-24
### Fixed
- POST and PATCH are no longer retried after a connection failure or a 502, 503, or 504. A retry could repeat work the server had already done. A 429 is still retried, because the server refused the call. GET, PUT, and DELETE keep their retries.

### Added
- `runCmd(..., { background: true })` returns a `CommandHandle` (`wait`, `kill`,
  `refresh`, `disconnect`). `client.runtime.command` and `sandbox.command` list,
  inspect, attach to, and stop those commands. Command results include
  `timedOut`, and a live stream uses the server's `duration_ms`.
- `wait()` and `command.connect()` throw `GravixLayerConnectionError` when the
  stream breaks before the command ends, because a background command may
  still be running. A broken `runCmd` stream still returns a failed result
  with the message on stderr, and one that closes without an `end` throws.

## [0.1.21] - 2026-08-29

## Fixed
- Fixed template build pipeline bug

## [0.1.20] - 2026-08-29
### Changed
- API errors prefer the product `message` over the short `error` label, and
  expose `code` on every `GravixLayerError`. `print`/`message` is one line.

## [0.1.19] - 2026-08-29
### Changed
- Occupancy quota is HTTP 403 and is not retried. 429 is only the create-rate
  window and still retries with backoff.

## [0.1.18] - 2026-08-29
### Fixed
- Fixed run code context bug

## [0.1.17] - 2026-08-26
### Fixed

- Fixed Template build pipeline bug

## [0.1.16] - 2026-08-26
### Changed

- `templates.buildAndWait` and `agents.waitForBuild` print BUILDING and
  VERIFYING with elapsed times on a TTY (no percents). Pass `onPhase` to
  keep driving progress yourself.

## [0.1.15] - 2026-08-25
### Changed

- fixed the template default build timeout 

## [0.1.14] - 2026-08-25

### Changed

- `waitForPort` sends `ready_port` so the platform probes the published TCP
  port from the host. Custom `readyCmd` strings are unchanged.
- `TemplateBuilder.readyCmd` sends a ready timeout of at least 300 seconds.

## [0.1.13] - 2026-08-25

### Fixed

- Node processes exit after the last request. Closing the client destroys
  keep-alive sockets and HTTP/2 sessions immediately. Idle pooled sockets are
  also unref'd so they cannot hold the event loop open.

### Changed

- Node HTTPS uses an HTTP/1.1 keep-alive pool by default. Pass `http2: true` on
  the client to multiplex on one HTTP/2 session per origin.

## [0.1.12] - 2026-08-25

### Changed

- Node HTTPS defaults to HTTP/2 multiplexing (one session per origin). Origins
  that do not speak HTTP/2 fall back to an HTTP/1.1 keep-alive pool. Closing
  the client still destroys sockets immediately so the process can exit.

## [0.1.11] - 2026-08-25

### Fixed

- Node processes exit after the last request. Closing the client destroys
  pooled sockets instead of waiting on a graceful HTTP/2 shutdown.

### Changed

- Node HTTPS uses an HTTP/1.1 keep-alive pool by default.

## [0.1.10] - 2026-08-25

### Changed

- Node HTTPS defaults to HTTP/2 (one session per origin). Origins that do not
  speak HTTP/2 fall back to an HTTP/1.1 keep-alive pool.

## [0.1.9] - 2026-08-25

### Fixed

- Faster connection setup and reuse on Node for consecutive and concurrent
  requests.

## [0.1.8] - 2026-08-25

### Fixed

- More reliable connection setup on Node.

## [0.1.7] - 2026-08-25

### Changed

- Node HTTP defaults to an HTTP/1.1 keep-alive pool.

## [0.1.6] - 2026-08-25

### Changed

- On Node 20+, the client reuses HTTP connections across requests. Public
  endpoints and method signatures are unchanged.
- Streaming requests (`runCmd` / `runCode` callbacks, `streamCmd`, PTY, file
  watch, agent stream) keep event-stream output unbuffered.
- `runCmd` / `runCode` stay open for the guest deadline plus 30s, so a long
  command is not cut off by the default request timeout.

### Added

- `client.close()` drains the connection pool. Safe to call more than once.
  A no-op when a custom `fetch` was supplied.

### Fixed

- Removed a circular `gravixlayer` dependency from `package.json` that could
  make local examples resolve to the published package instead of this tree.

## [0.1.5] - 2026-08-22

### Fixed

- Fixed code examples to bring consistency.

## [0.1.4] - 2026-08-22

### Changed

- Runtime create is `client.runtime.create(...)`, matching the Python SDK.
- Nested runtime resources match the Python SDK: `client.runtime.file`,
  `client.runtime.service`, and `runtime.file`. Open a published port with
  `runtime.service(port)`. List and revoke stay on `client.runtime.service`.
  There is no `files` or `services` alias.

### Fixed

- Template `build()` / `buildAndWait()` now send the client cloud and region
  (`aws` / `us-east-1` by default), matching runtime create. Builds no longer
  depend on the API filling placement itself.

## [0.1.3] - 2026-08-22

Fixed examples.

## [0.1.0] - 2026-08-22

First release. Full coverage of the GravixLayer API.

### Added

- **Client.** `GravixLayer`, configured from options or the environment, with
  per-request timeouts, cancellation through `AbortSignal`, and automatic
  retries with exponential backoff and jitter for connection failures and 429,
  502, 503, and 504 responses. `warmup()` opens the connection ahead of the
  first request that matters.
- **Runtimes.** Create, list, retrieve, connect, pause, resume, and stop.
  Execute code and shell commands, with results returned whole or streamed.
  Code contexts for state that survives between executions. Resource metrics,
  timeout management, and SSH access.
- **Guest filesystem.** Read, write, upload, download, batch write, list,
  metadata, permissions, ownership, move, copy, delete, search, replace across
  files, and live change watching.
- **Terminals.** Interactive sessions that outlive the client that opened them,
  with streamed output, input, resizing, signals, and reattachment.
- **Git.** Clone, status, branches, checkout, fetch, pull, push, add, and
  commit, run inside a runtime.
- **Published services.** Expose a guest port on a public HTTPS URL, with a
  small authenticated client for calling it.
- **Templates.** A fluent `TemplateBuilder` covering base images, Dockerfiles,
  package installation, files, git clones, start and readiness commands, plus
  build, poll, list, inspect, and delete.
- **Snapshots.** Capture a runtime's filesystem, or its memory as well, and
  start new runtimes from it. Activate, deactivate, list, and delete.
- **Agents.** Build from a source directory with framework, interpreter
  version, ports, and environment inferred from the project. Deploy, invoke,
  stream, inspect, and destroy. Publishes an agent card for discovery.
- **Network policies.** Egress modes and rules, attachment to runtimes, and
  the fail-closed baseline every runtime starts with.
- **Secret providers.** Write-only credentials injected into a runtime's
  environment at execution time.
- **Errors.** One base class with a subclass per failure category, carrying the
  status, response headers, parsed body, and request id. `Retry-After` is
  surfaced on rate-limit errors.
- **Observability.** Optional OpenTelemetry spans for every request, plus the
  `trace`, `traced`, and `runtimeSpan` helpers, active only when
  `@opentelemetry/api` is installed and telemetry is enabled.

[Unreleased]: https://github.com/gravixlayer/gravixlayer-ts/compare/v0.1.67...HEAD
[0.1.67]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.67
[0.1.66]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.66
[0.1.65]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.65
[0.1.64]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.64
[0.1.63]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.63
[0.1.60]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.60
[0.1.59]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.59
[0.1.57]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.57
[0.1.56]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.56
[0.1.54]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.54
[0.1.53]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.53
[0.1.52]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.52
[0.1.51]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.51
[0.1.50]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.50
[0.1.49]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.49
[0.1.48]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.48
[0.1.47]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.47
[0.1.47]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.47
[0.1.46]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.46
[0.1.43]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.43
[0.1.42]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.42
[0.1.41]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.41
[0.1.40]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.40
[0.1.39]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.39
[0.1.37]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.37
[0.1.36]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.36
[0.1.35]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.35
[0.1.34]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.34
[0.1.33]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.33
[0.1.32]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.32
[0.1.31]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.31
[0.1.30]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.30
[0.1.29]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.29
[0.1.28]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.28
[0.1.27]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.27
[0.1.26]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.26
[0.1.25]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.25
[0.1.24]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.24
[0.1.23]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.23
[0.1.22]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.22
[0.1.21]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.21
[0.1.20]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.20
[0.1.19]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.19
[0.1.18]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.18
[0.1.17]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.17
[0.1.16]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.16
[0.1.15]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.15
[0.1.14]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.14
[0.1.13]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.13
[0.1.12]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.12
[0.1.11]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.11
[0.1.10]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.10
[0.1.9]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.9
[0.1.8]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.8
[0.1.7]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.7
[0.1.6]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.6
[0.1.5]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.5
[0.1.4]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.4
[0.1.3]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.3
[0.1.0]: https://github.com/gravixlayer/gravixlayer-ts/releases/tag/v0.1.0
