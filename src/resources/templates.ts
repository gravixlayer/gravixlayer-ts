/**
 * Templates: reusable runtime images.
 *
 * A template captures a base image plus the packages, files, and setup steps a
 * runtime should start with. Building one is a one-time cost; every runtime
 * created from it then starts from the finished image rather than repeating
 * the installation.
 */

import { GravixLayerError } from '../core/errors.js';
import { asRecord } from '../core/parse.js';
import { BuildProgress, TEMPLATE_BUILD_PHASE_LABELS, stderrIsTty } from '../core/progress.js';
import { sleep } from '../core/time.js';
import type { RequestOptions } from '../core/transport.js';
import { buildListEndpoint, pathSegment, SERVICES, type QueryValue } from '../core/url.js';
import {
  isSuccessfulBuildState,
  isTerminalBuildState,
  parseTemplateBuildEvent,
  parseTemplateBuildResponse,
  parseTemplateBuildStatus,
  parseTemplateInfo,
  parseTemplateListResponse,
  parseTemplateSnapshot,
  TemplateBuilder,
  type TemplateBuildEvent,
  type TemplateBuildResponse,
  type TemplateBuildStatus,
  type TemplateDeleteResponse,
  type TemplateInfo,
  type TemplateListResponse,
  type TemplateSnapshot,
} from '../types/templates.js';
import { APIResource } from './resource.js';

/** How often {@link Templates.buildAndWait} polls, in milliseconds. */
const DEFAULT_POLL_INTERVAL_MS = 5_000;

/** How long {@link Templates.buildAndWait} waits before giving up, in milliseconds. */
const DEFAULT_BUILD_TIMEOUT_MS = 900_000;

/** A build finished, but not successfully. */
export class TemplateBuildError extends GravixLayerError {
  constructor(
    readonly buildId: string,
    message: string,
    /** The final status, which carries the phase the build stopped in. */
    readonly buildStatus?: TemplateBuildStatus,
  ) {
    super(`Template build ${buildId} failed: ${message}`);
  }
}

/** A build did not reach a terminal state within the allotted time. */
export class TemplateBuildTimeoutError extends GravixLayerError {
  constructor(
    readonly buildId: string,
    timeoutMs: number,
    /** The last status observed before giving up. */
    readonly buildStatus?: TemplateBuildStatus,
  ) {
    super(
      `Template build ${buildId} did not finish within ${Math.round(timeoutMs / 1000)}s. ` +
        'It may still be running; poll getBuildStatus() to follow it.',
    );
  }
}

/** Options for {@link Templates.list}. */
export interface ListTemplatesOptions extends RequestOptions {
  /** Maximum number of templates to return. Defaults to 100. */
  limit?: number;
  /** Number of templates to skip. Defaults to 0. */
  offset?: number;
  /** Project to scope the listing to. */
  projectId?: string;
  /** Also return the account's unpublished templates — rows whose builds
   * are pending, running, or failed and still hold their name — for
   * retry or delete. Their `latestBuildStatus` carries the reason. */
  includeInactive?: boolean;
}

/** Options for {@link Templates.build}. */
export interface BuildTemplateOptions extends RequestOptions {
  /**
   * Cloud to build in. Defaults to the client's cloud (`GRAVIXLAYER_CLOUD`);
   * when neither names one the payload carries none and the server resolves
   * the platform default placement.
   */
  cloud?: string;
  /**
   * Region to build in. Defaults to the client's region
   * (`GRAVIXLAYER_REGION`); when neither names one the payload carries none
   * and the server resolves the platform default placement.
   */
  region?: string;
}

/** Options for {@link Templates.streamBuildEvents}. */
export interface StreamBuildEventsOptions extends RequestOptions {
  /**
   * Resume point — only events with `seq` greater than this are delivered.
   * Pass the last received event's `seq` to continue a disconnected stream
   * without losing lines. Defaults to 0 (replay the whole log).
   */
  afterSeq?: number;
}

/** Options for {@link Templates.buildAndWait}. */
export interface BuildAndWaitOptions extends BuildTemplateOptions {
  /** Milliseconds between status polls. Defaults to 5000. */
  pollIntervalMs?: number;
  /** Milliseconds to wait before giving up. Defaults to 900000. */
  timeoutMs?: number;
  /**
   * Invoked when the build enters a new API phase, not on every poll.
   *
   * Supplying this disables the built-in BUILDING / VERIFYING timer on stderr.
   */
  onPhase?: (status: TemplateBuildStatus) => void;
}

/** Strip operation-specific fields, leaving only per-request transport options. */
function requestOptions(options: RequestOptions): RequestOptions {
  const out: RequestOptions = {};
  if (options.signal) out.signal = options.signal;
  if (options.requestTimeoutMs !== undefined) out.requestTimeoutMs = options.requestTimeoutMs;
  if (options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options.headers) out.headers = options.headers;
  return out;
}

/** Accept either a builder or an already-serialized build request. */
function toPayload(source: TemplateBuilder | Record<string, unknown>): Record<string, unknown> {
  return source instanceof TemplateBuilder ? source.toJSON() : { ...source };
}

function nonempty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Template name for the built-in progress heading. */
function templateBuildDisplayName(source: TemplateBuilder | Record<string, unknown>): string {
  if (source instanceof TemplateBuilder) return source.name;
  return nonempty(source['name']) ?? 'template';
}

/** Build and manage templates. */
export class Templates extends APIResource {
  /**
   * Fill cloud and region from the client unless the payload or call already
   * named them. Same contract as runtime create: either dimension is carried
   * only when chosen — unset, the server resolves the platform default
   * placement.
   */
  private withPlacement(
    payload: Record<string, unknown>,
    options: BuildTemplateOptions,
  ): Record<string, unknown> {
    const cloud = nonempty(payload['cloud']) ?? nonempty(options.cloud) ?? this.cloud;
    const region = nonempty(payload['region']) ?? nonempty(options.region) ?? this.region;
    const out: Record<string, unknown> = { ...payload };
    if (cloud) {
      out['cloud'] = cloud;
    } else {
      delete out['cloud'];
    }
    if (region) {
      out['region'] = region;
    } else {
      delete out['region'];
    }
    return out;
  }
  /**
   * Start a build and return immediately.
   *
   * Use {@link buildAndWait} unless you want to drive the polling yourself.
   *
   * Cloud and region default to the client's — and when the client names
   * neither, the payload carries neither and the server resolves the
   * platform default placement, so a bare `new GravixLayer()` builds exactly
   * where runtimes from the same client would be created. Pass them here,
   * or set them on the builder payload, to override.
   */
  async build(
    template: TemplateBuilder | Record<string, unknown>,
    options: BuildTemplateOptions = {},
  ): Promise<TemplateBuildResponse> {
    return parseTemplateBuildResponse(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: 'template/build',
          service: SERVICES.agents,
          body: this.withPlacement(toPayload(template), options),
          options: requestOptions(options),
        }),
      ),
    );
  }

  /** Check on a running build. */
  async getBuildStatus(
    buildId: string,
    options: RequestOptions = {},
  ): Promise<TemplateBuildStatus> {
    const build = pathSegment(buildId, 'buildId');

    return parseTemplateBuildStatus(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `template/builds/${build}/status`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /**
   * Start a fresh build from the same definition as a previous one.
   *
   * The response carries the **new** build's id — the original build's
   * history and status are untouched.
   */
  async retryBuild(buildId: string, options: RequestOptions = {}): Promise<TemplateBuildResponse> {
    const build = pathSegment(buildId, 'buildId');

    return parseTemplateBuildResponse(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `template/builds/${build}/retry`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /**
   * Stream a build's durable event log as server-sent events.
   *
   * Stored events replay first (`seq > afterSeq`), then live output follows
   * until the build reaches a terminal state and the stream closes on a
   * `stream_end` event. To resume a disconnected consumer, call again with
   * `afterSeq` set to the last received event's `seq`.
   *
   * @example
   * ```ts
   * for await (const ev of client.templates.streamBuildEvents(buildId)) {
   *   if (ev.kind === 'stdout' || ev.kind === 'stderr') process.stdout.write(ev.message ?? '');
   *   if (ev.kind === 'stream_end') break;
   * }
   * ```
   */
  async *streamBuildEvents(
    buildId: string,
    options: StreamBuildEventsOptions = {},
  ): AsyncGenerator<TemplateBuildEvent> {
    const build = pathSegment(buildId, 'buildId');
    const stream = await this.http.requestStream({
      method: 'GET',
      path: `template/builds/${build}/events`,
      service: SERVICES.agents,
      query: { after_seq: options.afterSeq ?? 0 },
      options: requestOptions(options),
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let last = options.afterSeq ?? 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        // SSE frames are `id: <seq>\ndata: <json>\n\n`.
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let data = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('id: ')) {
              const seq = Number(line.slice(4));
              if (!Number.isNaN(seq)) last = Math.max(last, seq);
            } else if (line.startsWith('data: ')) {
              data += line.slice(6);
            }
          }
          if (!data) continue;
          const event = parseTemplateBuildEvent(asRecord(JSON.parse(data)), last);
          yield event;
          if (event.kind === 'stream_end') return;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  /**
   * Start a build and wait for it to finish.
   *
   * On a TTY, prints BUILDING and VERIFYING with elapsed times (no percents).
   * Pass {@link BuildAndWaitOptions.onPhase} to handle updates yourself.
   *
   * Resolves with the final status on success, throws
   * {@link TemplateBuildError} when the build fails, and
   * {@link TemplateBuildTimeoutError} when it runs past the timeout.
   *
   * @example
   * ```ts
   * const status = await client.templates.buildAndWait(template);
   * ```
   */
  async buildAndWait(
    template: TemplateBuilder | Record<string, unknown>,
    options: BuildAndWaitOptions = {},
  ): Promise<TemplateBuildStatus> {
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
    const transport = requestOptions(options);

    const started = await this.build(template, {
      ...transport,
      cloud: options.cloud,
      region: options.region,
    });
    const buildId = started.buildId;
    const deadline = Date.now() + timeoutMs;
    const progress = new BuildProgress(
      options.onPhase === undefined && stderrIsTty(),
      `Building template ${templateBuildDisplayName(template)}...`,
    );

    let lastPhase = '';
    let lastStatus: TemplateBuildStatus | undefined;

    try {
      for (;;) {
        if (Date.now() > deadline) {
          progress.stop();
          throw new TemplateBuildTimeoutError(buildId, timeoutMs, lastStatus);
        }

        const status = await this.getBuildStatus(buildId, transport);
        lastStatus = status;

        if (status.phase !== lastPhase) {
          lastPhase = status.phase;
          options.onPhase?.(status);
        }

        if (isTerminalBuildState(status.status)) {
          if (isSuccessfulBuildState(status.status)) {
            progress.succeed(
              'Template build successful',
              status.templateId ? `  Template ID: ${status.templateId}\n` : undefined,
            );
            return status;
          }
          const errorMsg = status.error || 'The build failed.';
          progress.fail(errorMsg);
          throw new TemplateBuildError(buildId, errorMsg, status);
        }

        progress.noteStage(status.phase, TEMPLATE_BUILD_PHASE_LABELS);
        await sleep(pollIntervalMs, options.signal);
      }
    } finally {
      progress.stop();
    }
  }

  /** List templates. */
  async list(options: ListTemplatesOptions = {}): Promise<TemplateListResponse> {
    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;

    const extra: Record<string, QueryValue> = { kind: 'sandbox' };
    if (options.projectId) extra['project_id'] = options.projectId;
    if (options.includeInactive) extra['include_inactive'] = 'true';

    return parseTemplateListResponse(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: buildListEndpoint('template', { limit, offset, extra }),
          service: SERVICES.agents,
          options: requestOptions(options),
        }),
      ),
      { limit, offset },
    );
  }

  /** Fetch one template. */
  async get(templateId: string, options: RequestOptions = {}): Promise<TemplateInfo> {
    const template = pathSegment(templateId, 'templateId');

    return parseTemplateInfo(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `template/${template}`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /** Fetch the stored image a template boots runtimes from. */
  async getSnapshot(templateId: string, options: RequestOptions = {}): Promise<TemplateSnapshot> {
    const template = pathSegment(templateId, 'templateId');

    return parseTemplateSnapshot(
      asRecord(
        await this.http.request({
          method: 'GET',
          path: `template/${template}/snapshot`,
          service: SERVICES.agents,
          options,
        }),
      ),
    );
  }

  /** Delete a template and the image behind it. */
  async delete(templateId: string, options: RequestOptions = {}): Promise<TemplateDeleteResponse> {
    const template = pathSegment(templateId, 'templateId');

    await this.http.requestVoid({
      method: 'DELETE',
      path: `template/${template}`,
      service: SERVICES.agents,
      options,
    });

    // The API answers 204, so the confirmation is assembled here rather than
    // parsed from an empty body.
    return { templateId, deleted: true };
  }
}
