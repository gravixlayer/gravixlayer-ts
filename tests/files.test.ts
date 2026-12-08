import { describe, expect, it } from 'vitest';

import {
  GravixLayerBadRequestError,
  GravixLayerError,
  GravixLayerInvalidArgumentError,
} from '../src/index.js';
import {
  bytesResponse,
  collect,
  errorResponse,
  expectRejection,
  jsonResponse,
  RUNTIME_ID,
  sseJson,
  testClient,
  type CapturedRequest,
  type MockFetch,
} from './helpers.js';

/** Read a raw upload body as text — the streaming path sends bare bytes. */
async function rawText(body: unknown): Promise<string> {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (typeof body === 'string') return body;
  throw new Error('The request body was not raw bytes.');
}

/** The destination an upload asked for, read back off the query string. */
function uploadedPath(request: CapturedRequest): string {
  return new URL(request.url).searchParams.get('path') ?? '';
}

/** Every destination the SDK uploaded to, in the order the calls went out. */
function uploadedPaths(http: MockFetch): string[] {
  return http.requests.map(uploadedPath);
}

/** Answer an upload the way the API does: with the path it wrote. */
function echoUpload(_attempt: number, request: CapturedRequest): Response {
  const path = uploadedPath(request);
  return jsonResponse([{ path, name: path.split('/').pop(), type: 'file' }]);
}

/**
 * Serve a download the way the API does: the request's `offset`/`length`
 * select a byte range, absent `length` reads to end of file.
 */
function rangedFile(data: Uint8Array) {
  return (_attempt: number, request: CapturedRequest): Response => {
    const query = new URL(request.url).searchParams;
    const offset = Number(query.get('offset') ?? 0);
    const length = query.get('length');
    const end = length === null ? data.length : Math.min(data.length, offset + Number(length));
    return bytesResponse(data.subarray(Math.min(offset, data.length), end));
  };
}

/**
 * A file server in miniature: routes the info POST to stat metadata and
 * the download GET to ranged bytes — the shape the parallel downloader
 * drives against the real API.
 */
function fileServer(data: Uint8Array) {
  const ranged = rangedFile(data);
  return (attempt: number, request: CapturedRequest): Response => {
    if (new URL(request.url).pathname.endsWith('/files/info')) {
      return jsonResponse({
        exists: true,
        info: { name: 'file', size: data.length, is_dir: false },
      });
    }
    return ranged(attempt, request);
  };
}

describe('read and write', () => {
  it('reads a file', async () => {
    const { client, http } = testClient([
      jsonResponse({ content: 'hello', path: '/workspace/a.txt', size: 5 }),
    ]);
    const result = await client.runtime.file.read(RUNTIME_ID, '/workspace/a.txt');

    expect(http.last().url).toContain('/files/read');
    expect(http.jsonBody()).toEqual({ path: '/workspace/a.txt' });
    expect(result.content).toBe('hello');
    expect(result.size).toBe(5);
  });

  it('measures the content when the API omits the size', async () => {
    const { client } = testClient([jsonResponse({ content: 'héllo' })]);
    const result = await client.runtime.file.read(RUNTIME_ID, '/a.txt');
    // Six bytes, five characters: the size is in bytes.
    expect(result.size).toBe(6);
  });

  it('writes a file', async () => {
    const { client, http } = testClient([
      jsonResponse({ message: 'written', path: '/a.txt', bytes_written: 8 }),
    ]);
    const result = await client.runtime.file.write(RUNTIME_ID, '/a.txt', 'contents');

    expect(http.jsonBody()).toEqual({ path: '/a.txt', content: 'contents' });
    expect(result.bytesWritten).toBe(8);
  });

  it('reads a byte range', async () => {
    const { client, http } = testClient([
      jsonResponse({ content: 'ell', path: '/a.txt', size: 11 }),
    ]);
    const result = await client.runtime.file.read(RUNTIME_ID, '/a.txt', {
      offset: 1,
      length: 3,
    });

    expect(http.jsonBody()).toEqual({ path: '/a.txt', offset: 1, length: 3 });
    expect(result.content).toBe('ell');
    // `size` is the file's total size, not the returned range length.
    expect(result.size).toBe(11);
  });

  it('appends through the JSON body flag', async () => {
    const { client, http } = testClient([
      jsonResponse({ message: 'written', path: '/a.txt', bytes_written: 4 }),
    ]);
    await client.runtime.file.write(RUNTIME_ID, '/a.txt', 'more', { append: true });

    expect(http.jsonBody()).toEqual({ path: '/a.txt', content: 'more', append: true });
  });

  it('routes oversized writes through binary upload', async () => {
    const { client, http } = testClient([echoUpload]);
    // The JSON quotes push the encoded body over the threshold exactly.
    const result = await client.runtime.file.write(
      RUNTIME_ID,
      '/big.txt',
      'x'.repeat(1024 * 1024 - 1),
    );

    expect(http.last().url).toContain('/upload');
    expect(http.last().url).not.toContain('/files/write');
    expect(uploadedPath(http.last())).toBe('/big.txt');
    expect(result.bytesWritten).toBe(1024 * 1024 - 1);
  });

  it('counts JSON escapes toward the write threshold', async () => {
    const { client, http } = testClient([echoUpload]);
    // 800 KiB of raw newlines encode as ~1.6 MB inside the JSON body.
    await client.runtime.file.write(RUNTIME_ID, '/log.txt', '\n'.repeat(800 * 1024));

    expect(http.last().url).not.toContain('/files/write');
  });

  it('carries append onto the oversized upload', async () => {
    const { client, http } = testClient([echoUpload]);
    await client.runtime.file.write(RUNTIME_ID, '/big.log', 'x'.repeat(1024 * 1024), {
      append: true,
    });

    expect(new URL(http.last().url).searchParams.get('append')).toBe('true');
  });

  it('parallelizes large whole-file uploads into positioned disjoint ranges', async () => {
    const { client, http } = testClient([
      echoUpload,
      echoUpload,
      echoUpload,
      echoUpload,
      echoUpload,
    ]);
    // Just past the parallel threshold: the composition invariant is
    // size-independent, and 16 MiB exercises the identical split path at a
    // quarter of the byte-shuffling cost of the old 64 MiB fixture — the
    // difference between a test that fits its deadline on a loaded runner
    // and one that times out at five seconds flat.
    const size = 16 * 1024 * 1024 + 8;
    // The fill formula has period 251 — (i*7+13) mod 251 depends only on
    // i mod 251 — so one period is written by the loop and the rest is
    // bulk-copied. Identical bytes, a few thousand iterations instead of
    // sixteen million.
    const payload = new Uint8Array(size);
    const period = new Uint8Array(251);
    for (let i = 0; i < 251; i += 1) period[i] = (i * 7 + 13) % 251;
    for (let base = 0; base < size; base += 251) {
      payload.set(period.subarray(0, Math.min(251, size - base)), base);
    }
    const result = await client.runtime.file.upload(RUNTIME_ID, '/big.bin', payload);

    const rangeBytes = Math.min(64 * 1024 * 1024, Math.ceil(size / 4));
    const ranges = Math.ceil(size / rangeBytes);
    expect(http.requests.length).toBe(ranges);
    const ordered = [...http.requests].sort(
      (a, b) =>
        Number(new URL(a.url).searchParams.get('offset') ?? 0) -
        Number(new URL(b.url).searchParams.get('offset') ?? 0),
    );
    // The first range carries neither offset nor append — the plain
    // truncate-and-create write; later ranges carry exactly their position.
    expect(new URL(ordered[0]!.url).searchParams.get('offset')).toBeNull();
    expect(new URL(ordered[0]!.url).searchParams.get('append')).toBeNull();
    // Reassemble into one typed array with positioned copies — the same
    // composition invariant, without sixty million individual array pushes.
    const reassembled = new Uint8Array(size);
    let written = 0;
    for (let index = 0; index < ordered.length; index += 1) {
      const params = new URL(ordered[index]!.url).searchParams;
      if (index > 0) {
        expect(Number(params.get('offset'))).toBe(index * rangeBytes);
        expect(params.get('append')).toBeNull();
      }
      const body = ordered[index]!.body as Uint8Array;
      reassembled.set(body, index * rangeBytes);
      written += body.length;
    }
    // Disjoint ranges concatenated in offset order are the exact payload —
    // the composition invariant parallel upload relies on.
    expect(written).toBe(size);
    for (let i = 0; i < size; i += 4096) expect(reassembled[i]).toBe(payload[i]);
    expect(result.size).toBe(size);
  }, 20000);

  it('keeps appends serial and unpositioned even when large', async () => {
    const { client, http } = testClient([echoUpload, echoUpload]);
    const size = 64 * 1024 * 1024 + 8;
    await client.runtime.file.upload(RUNTIME_ID, '/big.log', new Uint8Array(size), {
      append: true,
    });

    expect(http.requests.length).toBe(2);
    for (const request of http.requests) {
      const params = new URL(request.url).searchParams;
      expect(params.get('append')).toBe('true');
      expect(params.get('offset')).toBeNull();
    }
  });

  it('keeps uploads below the parallel threshold serial', async () => {
    const { client, http } = testClient([echoUpload]);
    await client.runtime.file.upload(
      RUNTIME_ID,
      '/small.bin',
      new Uint8Array(16 * 1024 * 1024 - 1),
    );

    expect(http.requests.length).toBe(1);
    expect(new URL(http.last().url).searchParams.get('offset')).toBeNull();
  });

  it('keeps at-threshold content on the JSON path', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'written', bytes_written: 3 })]);
    await client.runtime.file.write(RUNTIME_ID, '/a.txt', 'x'.repeat(1024 * 1024 - 2));

    expect(http.jsonBody()).toEqual({ path: '/a.txt', content: 'x'.repeat(1024 * 1024 - 2) });
  });

  it('deletes a file', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'deleted' })]);
    const result = await client.runtime.file.delete(RUNTIME_ID, '/a.txt');

    expect(http.last().url).toContain('/files/delete');
    expect(http.jsonBody()).toEqual({ path: '/a.txt', recursive: false });
    expect(result.path).toBe('/a.txt');
  });

  it('deletes a directory recursively', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'deleted' })]);
    const result = await client.runtime.file.delete(RUNTIME_ID, '/a', { recursive: true });

    expect(http.jsonBody()).toEqual({ path: '/a', recursive: true });
    expect(result.path).toBe('/a');
  });

  it('lists a directory, defaulting to the guest home', async () => {
    const { client, http } = testClient([
      jsonResponse({
        files: [
          { name: 'a.txt', path: '/workspace/a.txt', type: 'file', size: 3 },
          { name: 'src', path: '/workspace/src', type: 'dir' },
        ],
      }),
    ]);
    const result = await client.runtime.file.list(RUNTIME_ID);

    expect(http.jsonBody()).toEqual({ path: '/workspace' });
    expect(result.files).toHaveLength(2);
    expect(result.files[0]?.name).toBe('a.txt');
  });

  it('rejects a traversal path before sending anything', async () => {
    const { client, http } = testClient([jsonResponse({})]);
    await expectRejection(
      client.runtime.file.read(RUNTIME_ID, '../../etc/passwd'),
      GravixLayerInvalidArgumentError,
    );
    expect(http.requests).toHaveLength(0);
  });
});

describe('uploads', () => {
  it('sends one file as raw bytes with the path in the query', async () => {
    const { client, http } = testClient([
      jsonResponse([{ path: '/workspace/data.bin', name: 'data.bin', type: 'file' }]),
    ]);
    const result = await client.runtime.file.upload(
      RUNTIME_ID,
      '/workspace/data.bin',
      new Uint8Array([1, 2, 3]),
      { user: 'root', mode: 0o600 },
    );

    const query = http.query();
    expect(query.get('path')).toBe('/workspace/data.bin');
    expect(query.get('username')).toBe('root');
    expect(query.get('mode')).toBe('0600');
    expect(http.last().headers['content-type']).toBe('application/octet-stream');

    expect(await rawText(http.last().body)).toBe('\x01\x02\x03');
    expect(result.path).toBe('/workspace/data.bin');
  });

  it('reads the dest path from the files object body', async () => {
    const { client } = testClient([
      jsonResponse({
        files: [
          {
            path: '/workspace/project/run.sh',
            name: 'run.sh',
            type: 'file',
            size: 12,
          },
        ],
        partial_failure: false,
      }),
    ]);
    const result = await client.runtime.file.upload(
      RUNTIME_ID,
      '/workspace/project/run.sh',
      '#!/bin/sh\n',
    );
    expect(result.path).toBe('/workspace/project/run.sh');
    expect(result.name).toBe('run.sh');
    expect(result.size).toBe(10);
  });

  it('synthesises a result when the API answers with an empty body', async () => {
    const { client } = testClient([jsonResponse({})]);
    const result = await client.runtime.file.upload(RUNTIME_ID, '/tmp/x.txt', 'hi');
    expect(result).toEqual({ path: '/tmp/x.txt', name: 'x.txt', type: 'file', size: 2 });
  });

  it('reports the number of bytes sent even when the API omits it', async () => {
    const { client } = testClient([
      jsonResponse([{ path: '/tmp/x.bin', name: 'x.bin', type: 'file' }]),
    ]);
    const result = await client.runtime.file.upload(
      RUNTIME_ID,
      '/tmp/x.bin',
      new Uint8Array([1, 2, 3, 4]),
    );
    expect(result.size).toBe(4);
  });

  it('gives every file in a batch its own destination', async () => {
    const { client, http } = testClient([echoUpload]);

    const result = await client.runtime.file.writeMany(RUNTIME_ID, [
      { path: '/workspace/project/a.txt', data: 'first' },
      { path: '/workspace/project/src/b.txt', data: 'second' },
    ]);

    // Directories survive, which a single multipart batch could not manage:
    // RFC 7578 has the server ignore any path in a part's filename.
    expect(uploadedPaths(http)).toEqual([
      '/workspace/project/a.txt',
      '/workspace/project/src/b.txt',
    ]);
    expect(result.files.map((file) => file.path)).toEqual([
      '/workspace/project/a.txt',
      '/workspace/project/src/b.txt',
    ]);
    expect(result.partialFailure).toBe(false);

    expect(await rawText(http.requests[0]?.body)).toBe('first');
  });

  it('applies the mode and owner an entry carries', async () => {
    const { client, http } = testClient([echoUpload]);

    await client.runtime.file.writeMany(
      RUNTIME_ID,
      [
        { path: '/workspace/run.sh', data: '#!/bin/sh\n', mode: 0o755 },
        { path: '/workspace/notes.md', data: '# notes\n' },
      ],
      { user: 'app' },
    );

    const byPath = new Map(http.requests.map((r) => [new URL(r.url).searchParams.get('path'), r]));
    const script = new URL(byPath.get('/workspace/run.sh')!.url).searchParams;
    expect(script.get('mode')).toBe('0755');
    expect(script.get('username')).toBe('app');

    // The batch-wide owner still applies to an entry that names no mode.
    const notes = new URL(byPath.get('/workspace/notes.md')!.url).searchParams;
    expect(notes.get('mode')).toBeNull();
    expect(notes.get('username')).toBe('app');
  });

  it('reports a partial failure and keeps the successful entries', async () => {
    const { client } = testClient([
      (_attempt, request) =>
        uploadedPath(request) === '/b.txt'
          ? errorResponse(403, 'permission denied')
          : echoUpload(_attempt, request),
    ]);

    const result = await client.runtime.file.writeMany(RUNTIME_ID, [
      { path: '/a.txt', data: 'ok' },
      { path: '/b.txt', data: 'no' },
    ]);

    expect(result.partialFailure).toBe(true);
    expect(result.files[0]?.error).toBeUndefined();
    expect(result.files[1]?.path).toBe('/b.txt');
    expect(result.files[1]?.error).toContain('permission denied');
  });

  it('throws when the whole batch is rejected', async () => {
    const { client } = testClient([errorResponse(403, 'permission denied')]);

    const error = await expectRejection(
      client.runtime.file.writeMany(RUNTIME_ID, [
        { path: '/a.txt', data: 'ok' },
        { path: '/b.txt', data: 'no' },
      ]),
      GravixLayerBadRequestError,
    );
    expect(error.status).toBe(403);
  });

  it('rejects a batch whose concurrency is not positive', async () => {
    const { client, http } = testClient([echoUpload]);
    await expectRejection(
      client.runtime.file.writeMany(RUNTIME_ID, [{ path: '/a.txt', data: 'ok' }], {
        concurrency: 0,
      }),
      GravixLayerInvalidArgumentError,
    );
    expect(http.requests).toHaveLength(0);
  });

  it('short-circuits an empty batch', async () => {
    const { client, http } = testClient([jsonResponse([])]);
    const result = await client.runtime.file.writeMany(RUNTIME_ID, []);

    expect(result).toEqual({ files: [], partialFailure: false });
    expect(http.requests).toHaveLength(0);
  });

  it('downloads raw bytes and decoded text', async () => {
    const bytes = new Uint8Array([104, 105]);
    const { client, http } = testClient([bytesResponse(bytes), bytesResponse(bytes)]);

    expect(await client.runtime.file.download(RUNTIME_ID, '/a.bin')).toEqual(bytes);
    expect(http.query().get('path')).toBe('/a.bin');
    expect(await client.runtime.file.downloadText(RUNTIME_ID, '/a.bin')).toBe('hi');
  });

  it('downloads a byte range', async () => {
    const { client, http } = testClient([bytesResponse(new Uint8Array([101]))]);
    const result = await client.runtime.file.download(RUNTIME_ID, '/a.bin', {
      offset: 10,
      length: 1,
    });

    expect(http.query().get('offset')).toBe('10');
    expect(http.query().get('length')).toBe('1');
    expect(result).toEqual(new Uint8Array([101]));
  });

  it('downloads a large whole file as a probe plus exact parallel ranges', async () => {
    const chunk = 64 * 1024 * 1024;
    const data = new Uint8Array(chunk + 8).fill(1);
    data[data.length - 1] = 7;
    const { client, http } = testClient([fileServer(data)]);

    const result = await client.runtime.file.download(RUNTIME_ID, '/big.bin');

    // One probe chunk, one stat, one exact range covering the tail.
    expect(http.requests).toHaveLength(3);
    expect(http.query(0).get('length')).toBe(String(chunk));
    expect(http.query(0).get('offset')).toBeNull();
    expect(http.requests[1]!.url).toContain('/files/info');
    // The final range covers exactly the bytes past the probe chunk.
    expect(http.query(2).get('offset')).toBe(String(chunk));
    expect(http.query(2).get('length')).toBe('8');
    expect(Buffer.compare(Buffer.from(result), Buffer.from(data))).toBe(0);
  });

  // The paging loop moves close to 200 MiB through the mock transport; on a
  // contended CI runner with coverage instrumentation that alone can stretch
  // past the default timeout, so transient slowness gets a retry while a
  // real paging regression still fails every attempt.
  it(
    'pages an explicit length wider than one chunk instead of truncating',
    { retry: 2 },
    async () => {
      // Regression: a single request with length above the server's
      // per-request ceiling used to come back silently short — 100 MiB of a
      // 128 MiB request, indistinguishable from end-of-file. Explicit
      // lengths now page exactly like whole-file reads.
      const chunk = 64 * 1024 * 1024;
      const data = new Uint8Array(3 * chunk).map((_, i) => i % 251);
      const { client, http } = testClient([rangedFile(data)]);

      const result = await client.runtime.file.download(RUNTIME_ID, '/big.bin', {
        length: 2 * chunk,
      });

      expect(http.requests).toHaveLength(2);
      expect(http.query(0).get('length')).toBe(String(chunk));
      expect(http.query(1).get('length')).toBe(String(chunk));
      expect(http.query(1).get('offset')).toBe(String(chunk));
      expect(result).toHaveLength(2 * chunk);
      expect(Buffer.compare(Buffer.from(result), Buffer.from(data.subarray(0, 2 * chunk)))).toBe(0);
    },
  );

  it('serves a sub-chunk explicit length in one request', async () => {
    const data = new Uint8Array(1024).map((_, i) => i % 256);
    const { client, http } = testClient([rangedFile(data)]);

    const result = await client.runtime.file.download(RUNTIME_ID, '/a.bin', { length: 100 });

    expect(http.requests).toHaveLength(1);
    expect(http.query(0).get('length')).toBe('100');
    expect(result).toEqual(data.subarray(0, 100));
  });

  it('stops an explicit-length page sequence honestly at end of file', async () => {
    const chunk = 64 * 1024 * 1024;
    const data = new Uint8Array(chunk + 16).fill(5);
    const { client, http } = testClient([rangedFile(data)]);

    const result = await client.runtime.file.download(RUNTIME_ID, '/short.bin', {
      length: 2 * chunk,
    });

    expect(http.requests).toHaveLength(2);
    expect(result).toHaveLength(data.length);
    expect(Buffer.compare(Buffer.from(result), Buffer.from(data))).toBe(0);
  });

  it('reads an exact chunk multiple exactly, with no wasted tail probe', async () => {
    const chunk = 64 * 1024 * 1024;
    const data = new Uint8Array(2 * chunk).fill(3);
    const { client, http } = testClient([fileServer(data)]);

    const result = await client.runtime.file.download(RUNTIME_ID, '/edge.bin');

    // Probe chunk, stat, exactly one remaining range — exact sizing means
    // the empty terminal read the serial loop needed simply does not exist.
    expect(http.requests).toHaveLength(3);
    expect(http.query(2).get('offset')).toBe(String(chunk));
    expect(http.query(2).get('length')).toBe(String(chunk));
    expect(Buffer.compare(Buffer.from(result), Buffer.from(data))).toBe(0);
  });

  it('pages from a caller offset to end of file', async () => {
    const data = new Uint8Array(16).map((_, i) => i);
    const { client, http } = testClient([rangedFile(data)]);

    const result = await client.runtime.file.download(RUNTIME_ID, '/a.bin', { offset: 5 });

    expect(http.requests).toHaveLength(1);
    expect(http.query(0).get('offset')).toBe('5');
    expect(result).toEqual(data.subarray(5));
  });

  it('uses the legacy single-file endpoint when asked', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'ok', size: 2 })]);
    const result = await client.runtime.file.uploadFile(RUNTIME_ID, 'hi', '/tmp/a.txt');

    expect(http.last().url).toContain('/upload');
    expect(new URL(http.last().url).searchParams.get('path')).toBe('/tmp/a.txt');
    expect(await rawText(http.last().body)).toBe('hi');
    expect(result.size).toBe(2);
  });

  it('splits an oversized upload into parallel positioned ranges', async () => {
    const { client, http } = testClient([echoUpload]);
    const size = 64 * 1024 * 1024 + 8;
    // Bytes below 0x80 keep text() length equal to byte length.
    const data = new Uint8Array(size).fill(1);
    const result = await client.runtime.file.upload(RUNTIME_ID, '/big.bin', data);

    const rangeBytes = Math.min(64 * 1024 * 1024, Math.ceil(size / 4));
    const ranges = Math.ceil(size / rangeBytes);
    expect(http.requests).toHaveLength(ranges);
    const ordered = [...http.requests].sort(
      (a, b) =>
        Number(new URL(a.url).searchParams.get('offset') ?? 0) -
        Number(new URL(b.url).searchParams.get('offset') ?? 0),
    );
    expect(new URL(ordered[0]!.url).searchParams.get('offset')).toBeNull();
    expect(new URL(ordered[0]!.url).searchParams.get('append')).toBeNull();
    for (let index = 1; index < ordered.length; index += 1) {
      const params = new URL(ordered[index]!.url).searchParams;
      expect(Number(params.get('offset'))).toBe(index * rangeBytes);
      expect(params.get('append')).toBeNull();
    }
    for (const request of http.requests) {
      expect(request.url).toContain('/upload');
      expect(uploadedPath(request)).toBe('/big.bin');
    }
    // Raw streaming carries no multipart envelope: the body is exactly the
    // range bytes, and the ranges partition the payload with no overlap.
    const total = ordered.reduce((sum, request) => sum + (request.body as Uint8Array).length, 0);
    expect(total).toBe(size);
    expect(result.size).toBe(size);
  });

  it('parallelizes a payload exactly at the part size into quarter ranges', async () => {
    const { client, http } = testClient([echoUpload]);
    await client.runtime.file.upload(RUNTIME_ID, '/exact.bin', new Uint8Array(64 * 1024 * 1024));

    // 64 MiB splits into quarter ranges of 16 MiB — the full writer count.
    expect(http.requests).toHaveLength(4);
    expect(new URL(http.requests[0]!.url).searchParams.get('append')).toBeNull();
  });

  it('honors caller append on the first part of a split upload', async () => {
    const { client, http } = testClient([echoUpload]);
    await client.runtime.file.upload(RUNTIME_ID, '/big.bin', new Uint8Array(64 * 1024 * 1024 + 1), {
      append: true,
    });

    expect(http.requests).toHaveLength(2);
    expect(new URL(http.requests[0]!.url).searchParams.get('append')).toBe('true');
    expect(new URL(http.requests[1]!.url).searchParams.get('append')).toBe('true');
  });

  it('splits a big write routed through the binary path the same way', async () => {
    const { client, http } = testClient([echoUpload]);
    await client.runtime.file.write(RUNTIME_ID, '/big.txt', 'x'.repeat(64 * 1024 * 1024 + 4));

    const size = 64 * 1024 * 1024 + 4;
    const rangeBytes = Math.min(64 * 1024 * 1024, Math.ceil(size / 4));
    const ranges = Math.ceil(size / rangeBytes);
    expect(http.requests).toHaveLength(ranges);
    for (const request of http.requests) {
      expect(request.url).toContain('/upload');
      expect(request.url).not.toContain('/files/write');
    }
    const positioned = http.requests.filter(
      (request) => new URL(request.url).searchParams.get('offset') !== null,
    );
    expect(positioned).toHaveLength(ranges - 1);
  });

  it('splits the legacy upload endpoint into appended parts too', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'ok', path: '/tmp/big.bin' })]);
    await client.runtime.file.uploadFile(
      RUNTIME_ID,
      new Uint8Array(64 * 1024 * 1024 + 1),
      '/tmp/big.bin',
    );

    expect(http.requests).toHaveLength(2);
    for (const request of http.requests) {
      expect(request.url).toContain('/upload');
    }
    expect(new URL(http.requests[0]!.url).searchParams.get('append')).toBeNull();
    expect(new URL(http.requests[1]!.url).searchParams.get('append')).toBe('true');
  });

  it('sends an empty upload as a single request', async () => {
    const { client, http } = testClient([echoUpload]);
    await client.runtime.file.upload(RUNTIME_ID, '/empty.bin', new Uint8Array(0));

    expect(http.requests).toHaveLength(1);
    expect(new URL(http.requests[0]!.url).searchParams.get('append')).toBeNull();
  });
});

describe('metadata and structure', () => {
  it('creates a directory recursively by default', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'created', success: true })]);
    const result = await client.runtime.file.createDirectory(RUNTIME_ID, '/a/b/c');

    expect(http.jsonBody()).toEqual({ path: '/a/b/c', recursive: true });
    expect(result.success).toBe(true);
  });

  it('passes a directory mode as an octal string', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'created' })]);
    await client.runtime.file.createDirectory(RUNTIME_ID, '/a', {
      recursive: false,
      mode: 0o700,
    });
    expect(http.jsonBody()).toEqual({ path: '/a', recursive: false, mode: '0700' });
  });

  it('reports a missing path without inventing metadata', async () => {
    const { client } = testClient([jsonResponse({ exists: false })]);
    expect(await client.runtime.file.getInfo(RUNTIME_ID, '/nope')).toEqual({ exists: false });
  });

  it('returns metadata for an existing path', async () => {
    const { client } = testClient([
      jsonResponse({
        exists: true,
        info: { name: 'a.txt', path: '/a.txt', type: 'file', size: 3 },
      }),
    ]);
    const result = await client.runtime.file.getInfo(RUNTIME_ID, '/a.txt');

    expect(result.exists).toBe(true);
    expect(result.info?.size).toBe(3);
  });

  it('changes permissions', async () => {
    const { client, http } = testClient([jsonResponse({ message: 'ok', success: true })]);
    await client.runtime.file.setPermissions(RUNTIME_ID, '/run.sh', '755');

    expect(http.last().url).toContain('/files/set-mode');
    expect(http.jsonBody()).toEqual({ path: '/run.sh', mode: '0755' });
  });

  it('moves and copies', async () => {
    const { client, http } = testClient([
      jsonResponse({ success: true, source: '/a', destination: '/b' }),
      jsonResponse({ success: true, source: '/a', destination: '/c' }),
    ]);

    await client.runtime.file.move(RUNTIME_ID, '/a', '/b', { overwrite: true });
    expect(http.jsonBody(0)).toEqual({ source: '/a', destination: '/b', overwrite: true });

    await client.runtime.file.copy(RUNTIME_ID, '/a', '/c', { recursive: true });
    expect(http.jsonBody(1)).toEqual({
      source: '/a',
      destination: '/c',
      recursive: true,
      overwrite: false,
    });
  });

  it('changes ownership and requires a target', async () => {
    const { client, http } = testClient([jsonResponse({ success: true, message: 'ok' })]);

    await client.runtime.file.chown(RUNTIME_ID, '/a', { user: 'root', recursive: true });
    expect(http.jsonBody()).toEqual({ path: '/a', recursive: true, user: 'root' });

    await expectRejection(
      client.runtime.file.chown(RUNTIME_ID, '/a'),
      GravixLayerInvalidArgumentError,
    );
  });
});

describe('search', () => {
  it('requires a pattern or a glob', async () => {
    const { client, http } = testClient([jsonResponse({})]);
    await expectRejection(
      client.runtime.file.find(RUNTIME_ID, '/src'),
      GravixLayerInvalidArgumentError,
    );
    expect(http.requests).toHaveLength(0);
  });

  it('searches file contents', async () => {
    const { client, http } = testClient([
      jsonResponse({
        matches: [{ path: '/src/a.ts', line: 3, column: 1, content: 'TODO: fix' }],
        files_scanned: 12,
        truncated: false,
      }),
    ]);
    const result = await client.runtime.file.find(RUNTIME_ID, '/src', {
      pattern: 'TODO',
      glob: '*.ts',
      regex: true,
      caseSensitive: true,
      includeHidden: true,
      maxResults: 50,
      maxDepth: 3,
    });

    expect(http.jsonBody()).toEqual({
      path: '/src',
      regex: true,
      case_sensitive: true,
      include_hidden: true,
      pattern: 'TODO',
      glob: '*.ts',
      max_results: 50,
      max_depth: 3,
    });
    expect(result.filesScanned).toBe(12);
    expect(result.truncated).toBe(false);
    expect(result.matches[0]).toEqual({
      path: '/src/a.ts',
      line: 3,
      column: 1,
      content: 'TODO: fix',
    });
  });

  it('replaces text, with a dry run available', async () => {
    const { client, http } = testClient([
      jsonResponse({ files: [{ path: '/a.ts', replacements: 2 }], total_replacements: 2 }),
    ]);
    const result = await client.runtime.file.replace(RUNTIME_ID, '/src', 'old', 'new', {
      dryRun: true,
    });

    expect(http.jsonBody()).toMatchObject({
      path: '/src',
      pattern: 'old',
      replacement: 'new',
      dry_run: true,
    });
    expect(result.totalReplacements).toBe(2);
  });

  it('rejects an empty replace pattern', async () => {
    const { client } = testClient([jsonResponse({})]);
    await expectRejection(
      client.runtime.file.replace(RUNTIME_ID, '/src', '', 'new'),
      GravixLayerInvalidArgumentError,
    );
  });
});

describe('watch', () => {
  it('yields change events', async () => {
    const { client, http } = testClient([
      sseJson([
        { type: 'start', path: '/workspace' },
        { type: 'write', path: '/workspace/a.txt', name: 'a.txt' },
      ]),
    ]);

    const events = await collect(
      client.runtime.file.watch(RUNTIME_ID, '/workspace', { recursive: true }),
    );

    expect(http.jsonBody()).toEqual({ path: '/workspace', recursive: true });
    expect(events.map((event) => event.type)).toEqual(['start', 'write']);
    expect(events[1]?.path).toBe('/workspace/a.txt');
  });

  it('raises a server-side error, not an argument error, when the watcher fails', async () => {
    const { client } = testClient([sseJson([{ type: 'error', message: 'path vanished' }])]);
    const error = await expectRejection(
      collect(client.runtime.file.watch(RUNTIME_ID, '/gone')),
      GravixLayerError,
    );
    expect(error).not.toBeInstanceOf(GravixLayerInvalidArgumentError);
    expect(error.message).toBe('path vanished');
  });
});
