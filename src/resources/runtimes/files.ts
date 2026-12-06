/**
 * The guest filesystem API.
 *
 * Every method operates inside a runtime's own filesystem. Paths are absolute
 * within the guest, and the guest's default working directory is `/workspace`.
 */

import { fromBase64, toBytes, utf8Encode, type BinaryLike } from '../../core/binary.js';
import { GravixLayerError, GravixLayerInvalidArgumentError } from '../../core/errors.js';
import { asRecord, bool, optNum, optStr, parseList, str } from '../../core/parse.js';
import { iterSSEJson } from '../../core/sse.js';
import type { RequestOptions } from '../../core/transport.js';
import { SERVICES } from '../../core/url.js';
import { basename, formatMode, type FileMode } from '../../core/uploads.js';
import {
  assertNonEmpty,
  assertPath,
  assertPositiveInt,
  assertRuntimeId,
} from '../../core/validate.js';
import {
  parseFileFindResponse,
  parseFileInfo,
  parseFileReplaceResponse,
  parseWatchEvent,
  parseWriteResult,
  type ChangeOwnerResponse,
  type DirectoryCreateResponse,
  type FileCopyResponse,
  type FileDeleteResponse,
  type FileFindResponse,
  type FileGetInfoResponse,
  type FileListResponse,
  type FileMoveResponse,
  type FileReadResponse,
  type FileReplaceResponse,
  type FileUploadResponse,
  type FileWriteResponse,
  type SetPermissionsResponse,
  type WatchEvent,
  type WriteFilesResponse,
  type WriteResult,
} from '../../types/runtime.js';
import { APIResource } from '../resource.js';

/** Default directory used when a listing does not specify a path. */
export const DEFAULT_WORKING_DIR = '/workspace';

/** How many files {@link RuntimeFile.writeMany} sends at the same time. */
const DEFAULT_WRITE_CONCURRENCY = 8;

/**
 * Largest `files/write` JSON body the API accepts is 2 MiB; JSON escapes
 * (`\"`, `\\`, `\n`, control chars) inflate the body past the raw content
 * length, so writes switch to the binary upload endpoint with headroom.
 */
const WRITE_JSON_MAX_BYTES = 1024 * 1024;

/**
 * Largest file part the upload endpoints accept per request. A bigger
 * payload is split into sequential appended requests — append order is
 * the file's byte order, so chunks cannot run concurrently.
 */
const UPLOAD_CHUNK_BYTES = 64 * 1024 * 1024;
/** Parallel ranged upload engages only past this size — below it a serial
 * upload is already at the round-trip floor and splitting buys nothing. */
const UPLOAD_PARALLEL_MIN_BYTES = 16 * 1024 * 1024;
/** Bounded writer count — measured aggregate throughput plateaus here. */
const UPLOAD_PARALLEL_STREAMS = 4;

/**
 * Largest file body a single read/download request returns; the guest
 * rejects a wider range. A whole-file download pages fixed-size reads and
 * joins them, so downloads of any size succeed. Explicit `offset`/`length`
 * callers own the range and are served by one request.
 */
const DOWNLOAD_CHUNK_BYTES = 64 * 1024 * 1024;

/**
 * Parallel range width for whole-file downloads. Ranges are absolute, so
 * concurrent readers never interfere; wide parallelism is what fills a
 * long-fat pipe a single stream cannot. Four lanes is the point past
 * which measured aggregate throughput stops growing.
 */
const DOWNLOAD_PARALLEL_STREAMS = 4;

/** One file in a batch write. */
export interface WriteEntry {
  /** Absolute destination path in the guest. */
  path: string;
  /** File contents. */
  data: BinaryLike;
  /** Permission bits for this file, for example `'0644'` or `0o644`. */
  mode?: FileMode;
  /** Owning user inside the guest. Takes precedence over the batch-wide user. */
  user?: string;
}

/** Options for {@link RuntimeFile.read}. */
export interface ReadOptions extends RequestOptions {
  /** Byte offset to start reading at. Defaults to `0`. */
  offset?: number;
  /** Maximum number of bytes to return. `0`/absent reads to end of file. */
  length?: number;
}

/** Options for {@link RuntimeFile.write}. */
export interface WriteOptions extends RequestOptions {
  /** Extend an existing file instead of replacing it. */
  append?: boolean;
}

/** Options for {@link RuntimeFile.upload}. */
export interface UploadOptions extends RequestOptions {
  /** Owning user inside the guest. */
  user?: string;
  /** Permission bits, for example `'0644'` or `0o644`. */
  mode?: FileMode;
  /** Append to the destination instead of replacing it. */
  append?: boolean;
}

/** Options for {@link RuntimeFile.download} and {@link RuntimeFile.downloadText}. */
export interface DownloadOptions extends RequestOptions {
  /** Byte offset to start reading at. Defaults to `0`. */
  offset?: number;
  /** Maximum number of bytes to return. `0`/absent reads to end of file. */
  length?: number;
}

/** Options for {@link RuntimeFile.writeMany}. */
export interface WriteManyOptions extends UploadOptions {
  /** How many files to send at the same time. Defaults to 8. */
  concurrency?: number;
}

/** Options for {@link RuntimeFile.createDirectory}. */
export interface CreateDirectoryOptions extends RequestOptions {
  /** Create missing parent directories. Defaults to `true`. */
  recursive?: boolean;
  /** Permission bits for the new directory. */
  mode?: FileMode;
}

/** Options for {@link RuntimeFile.copy}. */
export interface CopyOptions extends RequestOptions {
  /** Copy directories and their contents. Defaults to `false`. */
  recursive?: boolean;
  /** Replace the destination if it exists. Defaults to `false`. */
  overwrite?: boolean;
}

/** Options for {@link RuntimeFile.delete}. */
export interface DeleteOptions extends RequestOptions {
  /** Delete directories and their contents. Defaults to `false`. */
  recursive?: boolean;
}

/** Options for {@link RuntimeFile.move}. */
export interface MoveOptions extends RequestOptions {
  /** Replace the destination if it exists. Defaults to `false`. */
  overwrite?: boolean;
}

/** Options for {@link RuntimeFile.chown}. */
export interface ChownOptions extends RequestOptions {
  /** New owning user. At least one of `user` or `group` is required. */
  user?: string;
  /** New owning group. */
  group?: string;
  /** Apply to directory contents. Defaults to `false`. */
  recursive?: boolean;
}

/** Options for {@link RuntimeFile.watch}. */
export interface WatchOptions extends RequestOptions {
  /** Watch subdirectories too. Defaults to `false`. */
  recursive?: boolean;
}

/** Options for {@link RuntimeFile.find}. */
export interface FindOptions extends RequestOptions {
  /** Text or regular expression to search file contents for. */
  pattern?: string;
  /** Filename glob to match, for example `*.ts`. */
  glob?: string;
  /** Treat `pattern` as a regular expression. Defaults to `false`. */
  regex?: boolean;
  /** Match case exactly. Defaults to `false`. */
  caseSensitive?: boolean;
  /** Include dotfiles. Defaults to `false`. */
  includeHidden?: boolean;
  /** Stop after this many matches. */
  maxResults?: number;
  /** Limit how deep to descend. */
  maxDepth?: number;
}

/** Options for {@link RuntimeFile.replace}. */
export interface ReplaceOptions extends RequestOptions {
  /** Restrict the replacement to filenames matching this glob. */
  glob?: string;
  /** Treat `pattern` as a regular expression. Defaults to `false`. */
  regex?: boolean;
  /** Match case exactly. Defaults to `false`. */
  caseSensitive?: boolean;
  /** Include dotfiles. Defaults to `false`. */
  includeHidden?: boolean;
  /** Limit how deep to descend. */
  maxDepth?: number;
  /** Report what would change without writing anything. Defaults to `false`. */
  dryRun?: boolean;
}

/** First file from `POST .../files`: `{ files: [...] }`, a bare list, or one object. */
function firstUploadedFile(body: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(body)) {
    return body.length > 0 ? asRecord(body[0]) : undefined;
  }
  const rec = asRecord(body);
  const files = rec['files'];
  if (Array.isArray(files) && files.length > 0) {
    return asRecord(files[0]);
  }
  if (typeof rec['path'] === 'string' || typeof rec['name'] === 'string') {
    return rec;
  }
  return undefined;
}

/** Split request options away from operation-specific fields. */
function requestOptions(options: RequestOptions): RequestOptions {
  const out: RequestOptions = {};
  if (options.signal) out.signal = options.signal;
  if (options.requestTimeoutMs !== undefined) out.requestTimeoutMs = options.requestTimeoutMs;
  if (options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options.headers) out.headers = options.headers;
  return out;
}

/**
 * Read, write, and manage files inside a runtime.
 *
 * Reached through `client.runtime.file` or, with the runtime already bound,
 * through `sandbox.file`.
 */
/** Concatenate parts in order into one contiguous buffer. */
function joinBytes(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const joined = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

export class RuntimeFile extends APIResource {
  /**
   * Read a text file.
   *
   * `offset`/`length` page a byte range — `size` in the response reports the
   * file's total size, so a caller can page until `offset >= size`. For whole
   * large files, {@link download} avoids JSON/base64 entirely.
   */
  async read(
    runtimeId: string,
    path: string,
    options: ReadOptions = {},
  ): Promise<FileReadResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const body: Record<string, unknown> = { path };
    if (options.offset !== undefined) body['offset'] = options.offset;
    if (options.length !== undefined) body['length'] = options.length;

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/read`,
        service: SERVICES.agents,
        body,
        options: requestOptions(options),
      }),
    );

    const content = str(data, 'content');
    const response: FileReadResponse = { content };
    const responsePath = optStr(data, 'path') ?? path;
    response.path = responsePath;
    const size = optNum(data, 'size');
    const b64 = optStr(data, 'content_base64');
    if (b64 !== undefined) response.contentBase64 = b64;
    response.size =
      size ?? (b64 !== undefined ? fromBase64(b64).length : utf8Encode(content).length);
    return response;
  }

  /**
   * Write a text file, creating or replacing it.
   *
   * `append: true` extends the file instead. Content that would exceed the
   * JSON request cap is routed through the binary upload endpoint
   * automatically — callers never see a size error.
   */
  async write(
    runtimeId: string,
    path: string,
    content: string,
    options: WriteOptions = {},
  ): Promise<FileWriteResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    // Escapes inflate the JSON body past the raw content length, so measure
    // the encoded form before choosing the transport.
    const jsonBytes = utf8Encode(JSON.stringify(content)).length;
    if (jsonBytes > WRITE_JSON_MAX_BYTES) {
      const result = await this.upload(runtimeId, path, utf8Encode(content), {
        append: options.append,
        ...requestOptions(options),
      });
      return { message: 'File written', path: result.path, bytesWritten: result.size };
    }

    const body: Record<string, unknown> = { path, content };
    if (options.append !== undefined) body['append'] = options.append;

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/write`,
        service: SERVICES.agents,
        body,
        options: requestOptions(options),
      }),
    );

    const response: FileWriteResponse = { message: str(data, 'message') };
    const responsePath = optStr(data, 'path') ?? path;
    response.path = responsePath;
    const bytesWritten = optNum(data, 'bytes_written');
    if (bytesWritten !== undefined) response.bytesWritten = bytesWritten;
    return response;
  }

  /** Delete a file or directory. */
  async delete(
    runtimeId: string,
    path: string,
    options: DeleteOptions = {},
  ): Promise<FileDeleteResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/delete`,
        service: SERVICES.agents,
        body: { path, recursive: options.recursive ?? false },
        options,
      }),
    );

    const response: FileDeleteResponse = { message: str(data, 'message') };
    response.path = optStr(data, 'path') ?? path;
    return response;
  }

  /** List the entries in a directory. */
  async list(
    runtimeId: string,
    path: string = DEFAULT_WORKING_DIR,
    options: RequestOptions = {},
  ): Promise<FileListResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/list`,
        service: SERVICES.agents,
        body: { path },
        options,
      }),
    );

    return { files: parseList(data, 'files', parseFileInfo) };
  }

  /**
   * Upload binary or text content to a path.
   *
   * Bytes stream as the raw request body — no multipart framing and no
   * per-part buffering at any hop. A payload larger than the per-request
   * part cap is split into sequential appended requests and still lands as
   * one file.
   */
  async upload(
    runtimeId: string,
    path: string,
    data: BinaryLike,
    options: UploadOptions = {},
  ): Promise<WriteResult> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const name = basename(path);
    const bytes = await toBytes(data);

    const query: Record<string, string> = { path };
    if (options.user !== undefined) query['username'] = options.user;
    if (options.mode !== undefined) query['mode'] = formatMode(options.mode);

    const writePart = async (
      part: Uint8Array,
      chunkQuery: Record<string, string>,
    ): Promise<void> => {
      const body = await this.http.request<unknown>({
        method: 'POST',
        path: `runtime/${runtimeId}/upload`,
        service: SERVICES.agents,
        query: chunkQuery,
        rawBody: part,
        options: requestOptions(options),
      });

      const record = firstUploadedFile(body);
      // The number of bytes sent is known here, so it is reported even when
      // the response omits it.
      result = record
        ? { ...parseWriteResult(record), size: bytes.length }
        : { path, name, type: 'file', size: bytes.length };
    };
    let result: WriteResult | undefined;

    // Large whole-file uploads write disjoint absolute ranges in parallel:
    // each range is a single request sized well under the server cap, the
    // first range lands serially so no writer races the file's creation,
    // and every later range carries its own position — completion order is
    // irrelevant because the ranges never overlap, and retrying a range is
    // idempotent because an absolute write always lands the same bytes.
    // Appending has no stable position to write at, and small payloads are
    // already a single round trip, so both keep the exact serial shape
    // they have always had.
    if (!options.append && bytes.length >= UPLOAD_PARALLEL_MIN_BYTES) {
      const rangeBytes = Math.min(
        UPLOAD_CHUNK_BYTES,
        Math.ceil(bytes.length / UPLOAD_PARALLEL_STREAMS),
      );
      const ranges = Math.ceil(bytes.length / rangeBytes);
      const partAt = (index: number): Uint8Array =>
        bytes.subarray(index * rangeBytes, Math.min((index + 1) * rangeBytes, bytes.length));
      const queryAt = (index: number): Record<string, string> => {
        const chunkQuery = { ...query };
        if (options.append !== undefined) chunkQuery['append'] = String(false);
        if (index > 0) chunkQuery['offset'] = String(index * rangeBytes);
        return chunkQuery;
      };
      await writePart(partAt(0), queryAt(0));
      let next = 1;
      const worker = async (): Promise<void> => {
        for (;;) {
          const index = next;
          next += 1;
          if (index >= ranges) return;
          await writePart(partAt(index), queryAt(index));
        }
      };
      const workers: Promise<void>[] = [];
      for (let w = 0; w < Math.min(UPLOAD_PARALLEL_STREAMS, ranges - 1); w += 1) {
        workers.push(worker());
      }
      await Promise.all(workers);
      return result ?? { path, name, type: 'file', size: bytes.length };
    }

    const chunks = Math.max(1, Math.ceil(bytes.length / UPLOAD_CHUNK_BYTES));
    for (let index = 0; index < chunks; index += 1) {
      // `subarray` is a zero-copy view — chunking never duplicates the payload.
      const part =
        chunks === 1
          ? bytes
          : bytes.subarray(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES);

      // The first chunk honors the caller's append flag; every later chunk
      // must extend what the previous one wrote.
      const chunkQuery = { ...query };
      const append = index === 0 ? options.append : true;
      if (append !== undefined) chunkQuery['append'] = String(append);

      await writePart(part, chunkQuery);
    }

    return result ?? { path, name, type: 'file', size: bytes.length };
  }

  /**
   * Upload several files, each to its own destination path.
   *
   * Every entry names its own absolute destination, and may carry its own mode
   * and owner. Entries are sent concurrently, `concurrency` at a time, and the
   * results come back in the order the entries were given.
   *
   * The API can accept some files and reject others; when it does, the
   * response reports `partialFailure` and each rejected entry carries its own
   * `error`. When every entry is rejected, the first failure is thrown, since
   * that means the batch as a whole did not apply.
   */
  async writeMany(
    runtimeId: string,
    entries: readonly WriteEntry[],
    options: WriteManyOptions = {},
  ): Promise<WriteFilesResponse> {
    assertRuntimeId(runtimeId);
    if (entries.length === 0) return { files: [], partialFailure: false };
    for (const entry of entries) assertPath(entry.path);

    const workers = Math.min(
      entries.length,
      options.concurrency === undefined
        ? DEFAULT_WRITE_CONCURRENCY
        : assertPositiveInt(options.concurrency, 'concurrency'),
    );

    const files = new Array<WriteResult>(entries.length);
    const failures = new Array<GravixLayerError | undefined>(entries.length);
    let next = 0;

    const run = async (): Promise<void> => {
      for (let index = next++; index < entries.length; index = next++) {
        const entry = entries[index] as WriteEntry;

        const upload: UploadOptions = requestOptions(options);
        const user = entry.user ?? options.user;
        if (user !== undefined) upload.user = user;
        const mode = entry.mode ?? options.mode;
        if (mode !== undefined) upload.mode = mode;
        if (options.append !== undefined) upload.append = options.append;

        try {
          files[index] = await this.upload(runtimeId, entry.path, entry.data, upload);
        } catch (error) {
          // Only a rejection carrying a status is specific to one file. A
          // connection, timeout, or abort failure applies to the whole batch
          // and is left to propagate.
          if (!(error instanceof GravixLayerError) || error.status === undefined) throw error;
          failures[index] = error;
          files[index] = {
            path: entry.path,
            name: basename(entry.path),
            type: 'file',
            error: error.message,
          };
        }
      }
    };

    await Promise.all(Array.from({ length: workers }, run));

    const firstFailure = failures.find((error) => error !== undefined);
    const failed = failures.reduce<number>((count, error) => count + (error ? 1 : 0), 0);
    if (firstFailure && failed === entries.length) throw firstFailure;
    return { files, partialFailure: failed > 0 };
  }

  /** Create a directory. */
  async createDirectory(
    runtimeId: string,
    path: string,
    options: CreateDirectoryOptions = {},
  ): Promise<DirectoryCreateResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const body: Record<string, unknown> = { path, recursive: options.recursive ?? true };
    if (options.mode !== undefined) body['mode'] = formatMode(options.mode);

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/create-directory`,
        service: SERVICES.agents,
        body,
        options: requestOptions(options),
      }),
    );

    const response: DirectoryCreateResponse = { message: str(data, 'message') };
    response.path = optStr(data, 'path') ?? path;
    const success = data['success'];
    if (typeof success === 'boolean') response.success = success;
    return response;
  }

  /** Look up metadata for a path, reporting whether it exists. */
  async getInfo(
    runtimeId: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<FileGetInfoResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/info`,
        service: SERVICES.agents,
        body: { path },
        options,
      }),
    );

    const exists = bool(data, 'exists');
    if (!exists) return { exists: false };

    const info = data['info'];
    return info ? { exists: true, info: parseFileInfo(asRecord(info)) } : { exists: true };
  }

  /** Change a path's permission bits. */
  async setPermissions(
    runtimeId: string,
    path: string,
    mode: FileMode,
    options: RequestOptions = {},
  ): Promise<SetPermissionsResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/set-mode`,
        service: SERVICES.agents,
        body: { path, mode: formatMode(mode) },
        options,
      }),
    );

    return { message: str(data, 'message'), success: bool(data, 'success', true) };
  }

  /** Move or rename a path. */
  async move(
    runtimeId: string,
    source: string,
    destination: string,
    options: MoveOptions = {},
  ): Promise<FileMoveResponse> {
    assertRuntimeId(runtimeId);
    assertPath(source, 'source');
    assertPath(destination, 'destination');

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/move`,
        service: SERVICES.agents,
        body: { source, destination, overwrite: options.overwrite ?? false },
        options: requestOptions(options),
      }),
    );

    const response: FileMoveResponse = {
      success: bool(data, 'success', true),
      source: str(data, 'source', source),
      destination: str(data, 'destination', destination),
    };
    if (data['entry']) response.entry = parseFileInfo(asRecord(data['entry']));
    return response;
  }

  /** Copy a path. */
  async copy(
    runtimeId: string,
    source: string,
    destination: string,
    options: CopyOptions = {},
  ): Promise<FileCopyResponse> {
    assertRuntimeId(runtimeId);
    assertPath(source, 'source');
    assertPath(destination, 'destination');

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/copy`,
        service: SERVICES.agents,
        body: {
          source,
          destination,
          recursive: options.recursive ?? false,
          overwrite: options.overwrite ?? false,
        },
        options: requestOptions(options),
      }),
    );

    const response: FileCopyResponse = {
      success: bool(data, 'success', true),
      source: str(data, 'source', source),
      destination: str(data, 'destination', destination),
    };
    if (data['entry']) response.entry = parseFileInfo(asRecord(data['entry']));
    return response;
  }

  /** Change a path's owner, group, or both. */
  async chown(
    runtimeId: string,
    path: string,
    options: ChownOptions = {},
  ): Promise<ChangeOwnerResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    if (options.user === undefined && options.group === undefined) {
      throw new GravixLayerInvalidArgumentError(
        'chown requires at least one of `user` or `group`.',
      );
    }

    const body: Record<string, unknown> = { path, recursive: options.recursive ?? false };
    if (options.user !== undefined) body['user'] = options.user;
    if (options.group !== undefined) body['group'] = options.group;

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: `runtime/${runtimeId}/files/chown`,
        service: SERVICES.agents,
        body,
        options: requestOptions(options),
      }),
    );

    return {
      success: bool(data, 'success', true),
      path: str(data, 'path', path),
      message: str(data, 'message'),
    };
  }

  /**
   * Watch a path for changes.
   *
   * Returns an async iterable that yields events as they happen. The first
   * event is always of type `start`, which confirms the watcher is active.
   * Break out of the loop, or abort the signal, to stop watching.
   *
   * @example
   * ```ts
   * for await (const event of client.runtime.file.watch(id, '/workspace')) {
   *   console.log(event.type, event.path);
   *   if (event.type === 'write') break;
   * }
   * ```
   */
  async *watch(
    runtimeId: string,
    path: string,
    options: WatchOptions = {},
  ): AsyncGenerator<WatchEvent, void, undefined> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const stream = await this.http.requestStream({
      method: 'POST',
      path: `runtime/${runtimeId}/files/watch`,
      service: SERVICES.agents,
      body: { path, recursive: options.recursive ?? false },
      options: requestOptions(options),
    });

    for await (const payload of iterSSEJson<Record<string, unknown>>(stream)) {
      const event = parseWatchEvent(asRecord(payload));
      if (event.type === 'error') {
        throw new GravixLayerError(
          str(asRecord(payload), 'message', 'The file watcher reported an error.'),
        );
      }
      yield event;
    }
  }

  /**
   * Search for files by name or content.
   *
   * At least one of `pattern` (searches file contents) or `glob` (matches
   * filenames) is required.
   */
  async find(
    runtimeId: string,
    path: string,
    options: FindOptions = {},
  ): Promise<FileFindResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    if (!options.pattern && !options.glob) {
      throw new GravixLayerInvalidArgumentError(
        'find requires at least one of `pattern` (content search) or `glob` (filename match).',
      );
    }

    const body: Record<string, unknown> = {
      path,
      regex: options.regex ?? false,
      case_sensitive: options.caseSensitive ?? false,
      include_hidden: options.includeHidden ?? false,
    };
    if (options.pattern !== undefined) body['pattern'] = options.pattern;
    if (options.glob !== undefined) body['glob'] = options.glob;
    if (options.maxResults !== undefined) {
      body['max_results'] = assertPositiveInt(options.maxResults, 'maxResults');
    }
    if (options.maxDepth !== undefined) {
      body['max_depth'] = assertPositiveInt(options.maxDepth, 'maxDepth');
    }

    return parseFileFindResponse(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/files/find`,
          service: SERVICES.agents,
          body,
          options: requestOptions(options),
        }),
      ),
    );
  }

  /**
   * Replace text across files under a path.
   *
   * Pass `dryRun: true` first to see what would change without writing.
   */
  async replace(
    runtimeId: string,
    path: string,
    pattern: string,
    replacement: string,
    options: ReplaceOptions = {},
  ): Promise<FileReplaceResponse> {
    assertRuntimeId(runtimeId);
    assertPath(path);
    assertNonEmpty(pattern, 'pattern');

    const body: Record<string, unknown> = {
      path,
      pattern,
      replacement,
      regex: options.regex ?? false,
      case_sensitive: options.caseSensitive ?? false,
      include_hidden: options.includeHidden ?? false,
      dry_run: options.dryRun ?? false,
    };
    if (options.glob !== undefined) body['glob'] = options.glob;
    if (options.maxDepth !== undefined) {
      body['max_depth'] = assertPositiveInt(options.maxDepth, 'maxDepth');
    }

    return parseFileReplaceResponse(
      asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/files/replace`,
          service: SERVICES.agents,
          body,
          options: requestOptions(options),
        }),
      ),
    );
  }

  /**
   * Upload through the streaming single-file endpoint.
   *
   * Bytes stream as the raw request body — no multipart framing and no
   * per-part buffering at any hop. A payload larger than the per-request
   * part cap is split into sequential appended requests, the same way
   * {@link upload} handles it — each chunk names the same destination, so
   * the server resolves the same file.
   */
  async uploadFile(
    runtimeId: string,
    data: BinaryLike,
    path?: string,
    options: RequestOptions = {},
  ): Promise<FileUploadResponse> {
    assertRuntimeId(runtimeId);

    const bytes = await toBytes(data);
    const chunks = Math.max(1, Math.ceil(bytes.length / UPLOAD_CHUNK_BYTES));

    let response: FileUploadResponse | undefined;
    for (let index = 0; index < chunks; index += 1) {
      // `subarray` is a zero-copy view — chunking never duplicates the payload.
      const part =
        chunks === 1
          ? bytes
          : bytes.subarray(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES);
      // Every chunk after the first extends the file the previous one wrote.
      const query: Record<string, string> = {};
      if (path !== undefined) query['path'] = path;
      if (index > 0) query['append'] = 'true';

      const body = asRecord(
        await this.http.request({
          method: 'POST',
          path: `runtime/${runtimeId}/upload`,
          service: SERVICES.agents,
          rawBody: part,
          query,
          options: requestOptions(options),
        }),
      );

      response = { message: str(body, 'message') };
      const responsePath = optStr(body, 'path') ?? path;
      if (responsePath !== undefined) response.path = responsePath;
      const size = optNum(body, 'size');
      if (size !== undefined) response.size = size;
    }
    return response ?? { message: '' };
  }

  /**
   * Download a file's raw bytes.
   *
   * `offset`/`length` page a byte range, the same semantics as
   * {@link read}'s range options. With no `length` (or `0`), the download
   * pages fixed-size reads and joins them — whole files of any size come
   * back in one call. A short or empty read ends the sequence.
   */
  async download(
    runtimeId: string,
    path: string,
    options: DownloadOptions = {},
  ): Promise<Uint8Array> {
    assertRuntimeId(runtimeId);
    assertPath(path);

    const get = (offset: number, length: number | undefined): Promise<Uint8Array> => {
      const query: Record<string, string> = { path };
      if (offset !== 0) query['offset'] = String(offset);
      if (length !== undefined) query['length'] = String(length);
      return this.http.requestBytes({
        method: 'GET',
        path: `runtime/${runtimeId}/download`,
        service: SERVICES.agents,
        query,
        options: requestOptions(options),
      });
    };

    const start = options.offset ?? 0;
    // Explicit lengths page exactly like whole-file reads: a single
    // uncapped request wider than the server's per-request ceiling would
    // come back silently short, and the byte count alone cannot tell a
    // truncated page from end-of-file. Chunked requests never straddle
    // the ceiling, so a short page can only mean the file ended.
    let remaining = options.length !== undefined && options.length > 0 ? options.length : undefined;

    if (remaining !== undefined) {
      const parts: Uint8Array[] = [];
      let offset = start;
      for (;;) {
        const want = Math.min(remaining, DOWNLOAD_CHUNK_BYTES);
        const part = await get(offset, want);
        parts.push(part);
        offset += part.length;
        remaining -= part.length;
        if (remaining <= 0) break;
        if (part.length < want) break;
      }
      if (parts.length === 1) return parts[0]!;
      return joinBytes(parts);
    }

    // Whole-file read. The first chunk is the probe: a short read ends the
    // file in one round trip — the exact small-file cost the serial loop
    // always paid. A full chunk means the file is large, so one stat pins
    // the exact size and the remaining ranges are exact: no speculative
    // reads, no termination guessing. Ranges are absolute, so concurrent
    // readers never interfere and ordered assembly is trivially correct.
    // Parallelism is what fills a long-fat pipe a single stream cannot.
    const first = await get(start, DOWNLOAD_CHUNK_BYTES);
    if (first.length < DOWNLOAD_CHUNK_BYTES) return first;

    let size: number | undefined;
    try {
      const info = await this.getInfo(runtimeId, path, options);
      if (info.exists && info.info !== undefined && !info.info.isDir) size = info.info.size;
    } catch {
      size = undefined;
    }

    if (size === undefined || size < start + first.length) {
      // No size — or a stat inconsistent with what the probe already read,
      // as virtual filesystems report size 0 for files that yield content:
      // serial paging for the remainder rather than trusting a size that
      // cannot be true.
      const parts: Uint8Array[] = [first];
      let offset = start + first.length;
      for (;;) {
        const part = await get(offset, DOWNLOAD_CHUNK_BYTES);
        parts.push(part);
        offset += part.length;
        if (part.length < DOWNLOAD_CHUNK_BYTES) break;
      }
      return joinBytes(parts);
    }

    const ranges: Array<[number, number]> = [];
    for (let at = start + first.length; at < size; at += DOWNLOAD_CHUNK_BYTES) {
      ranges.push([at, Math.min(DOWNLOAD_CHUNK_BYTES, size - at)]);
    }
    const rest: Uint8Array[] = [];
    for (let i = 0; i < ranges.length; i += DOWNLOAD_PARALLEL_STREAMS) {
      const batch = await Promise.all(
        ranges.slice(i, i + DOWNLOAD_PARALLEL_STREAMS).map(([at, len]) => get(at, len)),
      );
      rest.push(...batch);
    }
    return joinBytes([first, ...rest]);
  }

  /** Download a file and decode it as UTF-8 text. */
  async downloadText(
    runtimeId: string,
    path: string,
    options: DownloadOptions = {},
  ): Promise<string> {
    const bytes = await this.download(runtimeId, path, options);
    return new TextDecoder('utf-8').decode(bytes);
  }
}
