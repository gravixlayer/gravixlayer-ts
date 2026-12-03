/**
 * Stream pacing (GRAVIXLAYER_H2_STREAM_GAP_US) durability tests.
 *
 * The env var is read inside the lane workers at spawn, and the prewarmed
 * workers boot when the transport module loads — so it must be set before the
 * SDK import chain. This file sets it first and imports dynamically; vitest's
 * per-file process isolation keeps it away from every other suite.
 */
process.env.GRAVIXLAYER_H2_STREAM_GAP_US = '20000';

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createSecureServer, type ServerHttp2Stream } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

async function loadPooled() {
  const mod = await import('../src/core/http.js');
  return mod.createPooledFetch;
}

function selfSignedCerts(): { dir: string; key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'gravixlayer-h2pace-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdio: 'pipe' },
  );
  return { dir, key: readFileSync(key), cert: readFileSync(cert) };
}

function listen(server: ReturnType<typeof createSecureServer>): Promise<void> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

function closeServer(server: { close: (cb: (err?: Error) => void) => void }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

interface SeenBody {
  sha256: string;
  length: number;
  partSha256: string;
  partLength: number;
}

/**
 * An h2 server reassembling every request body and answering with its digest,
 * and recording per-session stream arrival times for the spacing assertions.
 */
async function digestServer() {
  const certs = selfSignedCerts();
  const arrivals = new Map<object, number[]>();
  const paths = new Map<string, number>();
  const server = createSecureServer(certs);
  server.on('session', (session) => {
    if (!arrivals.has(session as unknown as object)) arrivals.set(session as unknown as object, []);
  });
  server.on('stream', (stream: ServerHttp2Stream, headers: Record<string, string>) => {
    const path = headers[':path'] ?? '';
    paths.set(path, (paths.get(path) ?? 0) + 1);
    const session = stream.session as unknown as object;
    const list = arrivals.get(session) ?? [];
    list.push(Number(process.hrtime.bigint()) / 1e6);
    arrivals.set(session, list);
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      const body = Buffer.concat(chunks);
      // Extract the file part byte-exactly: its content runs from the blank
      // line after the part carrying a filename to the CRLF ahead of the
      // closing boundary. Hashing that region proves the streamed bytes —
      // the ones the pace queue can reorder or drop — arrived intact.
      const filenameAt = body.indexOf('filename=');
      let partSha = '';
      let partLen = 0;
      if (filenameAt >= 0) {
        const contentStart = body.indexOf('\r\n\r\n', filenameAt);
        if (contentStart >= 0) {
          const closeAt = body.indexOf('\r\n--', contentStart + 4);
          if (closeAt > contentStart) {
            const part = body.subarray(contentStart + 4, closeAt);
            partSha = createHash('sha256').update(part).digest('hex');
            partLen = part.length;
          }
        }
      }
      const seen: SeenBody = {
        sha256: createHash('sha256').update(body).digest('hex'),
        length: body.length,
        partSha256: partSha,
        partLength: partLen,
      };
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify(seen));
    });
  });
  await listen(server);
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    arrivals,
    paths,
    async stop() {
      await closeServer(server);
      rmSync(certs.dir, { recursive: true, force: true });
    },
  };
}

describe('stream pacing durability', () => {
  it('delivers concurrent streamed multipart bodies byte-intact through paced lanes', async () => {
    const createPooledFetch = await loadPooled();
    const server = await digestServer();
    const pooled = createPooledFetch({ http2: true, rejectUnauthorized: false });

    try {
      // Six concurrent uploads, each a distinct deterministic payload. The 8ms
      // pace gap forces every fire after the first per lane into the deferral
      // path, so the write/finish messages of these streamed bodies arrive
      // while their streams are still paced in the queue — the exact input the
      // hold-queue exists for.
      const jobs = await Promise.all(
        Array.from({ length: 6 }, async (_, n) => {
          const payload = Uint8Array.from(
            { length: 220_000 + n * 977 },
            (_, i) => (i * (n + 3)) & 0xff,
          );
          const form = new FormData();
          form.append('meta', `{"n":${n}}`);
          form.append(
            'file',
            new Blob([payload], { type: 'application/octet-stream' }),
            `p${n}.bin`,
          );
          const response = await pooled.fetch(`https://127.0.0.1:${server.port}/upload`, {
            method: 'POST',
            body: form,
          });
          expect(response.status).toBe(200);
          const seen = (await response.json()) as SeenBody;
          const contentType = (response as unknown as { headers: Headers }).headers.get(
            'content-type',
          );
          return { n, form, seen, contentType, payload };
        }),
      );

      // Every body must match the reference encoding exactly — no truncation,
      // no duplication, no reordering. The reference comparison rewrites the
      // boundary, so compare lengths through the server-seen value instead:
      // what matters is the server reassembled exactly the bytes the encoder
      // produced for that form.
      for (const job of jobs) {
        expect(job.seen.partSha256).toBe(
          createHash('sha256').update(Buffer.from(job.payload)).digest('hex'),
        );
        expect(job.seen.partLength).toBe(job.payload.length);
      }
      // Distinct payloads must produce distinct digests — nothing cross-contaminated.
      const digests = new Set(jobs.map((j) => j.seen.sha256));
      expect(digests.size).toBe(jobs.length);
    } finally {
      await pooled.close();
      await server.stop();
    }
  });

  it(
    'paces the second fire on a shared lane behind the gap',
    {
      retry: 2,
    },
    async () => {
      const createPooledFetch = await loadPooled();
      const server = await digestServer();
      const pooled = createPooledFetch({ http2: true, rejectUnauthorized: false });

      try {
        await Promise.all(
          Array.from({ length: 8 }, () =>
            pooled
              .fetch(`https://127.0.0.1:${server.port}/pace`, { method: 'POST', body: 'x' })
              .then(async (response) => {
                expect(response.status).toBe(200);
                await response.arrayBuffer();
              }),
          ),
        );

        // On every session that carried more than one stream, the span from the
        // first arrival to the last must cover most of the per-fire gaps. The
        // span — not consecutive pairs — is the assertion this measurement can
        // support: server-side stream events are timestamped when the test
        // process's own event loop gets to them, so under parallel-suite load a
        // busy loop can batch adjacent events into one tick and collapse a
        // measured pair toward zero even when the wire spacing was correct.
        // Unpaced firing puts the whole burst on the wire inside a millisecond
        // or two, so a half-gap-per-fire span bound still discriminates.
        let checked = 0;
        for (const times of server.arrivals.values()) {
          if (times.length < 2) continue;
          const span = times[times.length - 1]! - times[0]!;
          expect(span).toBeGreaterThan((times.length - 1) * 7);
          checked += 1;
        }
        expect(checked).toBeGreaterThan(0);
      } finally {
        await pooled.close();
        await server.stop();
      }
    },
  );

  it(
    'does not pace concurrent reads — GET fires are exempt',
    {
      retry: 2,
    },
    async () => {
      const createPooledFetch = await loadPooled();
      const server = await digestServer();
      const pooled = createPooledFetch({ http2: true, rejectUnauthorized: false });

      try {
        await Promise.all(
          Array.from({ length: 8 }, () =>
            pooled
              .fetch(`https://127.0.0.1:${server.port}/pace`, { method: 'GET' })
              .then(async (response) => {
                expect(response.status).toBe(200);
                await response.arrayBuffer();
              }),
          ),
        );

        // Reads flow unpaced: even on a session that carried several of them,
        // consecutive arrivals must NOT respect the 8ms mutation gap. Unpaced
        // fires land within a millisecond or two of each other.
        let checked = 0;
        for (const times of server.arrivals.values()) {
          if (times.length < 2) continue;
          for (let i = 1; i < times.length; i += 1) {
            expect(times[i]! - times[i - 1]!).toBeLessThan(10);
            checked += 1;
          }
        }
        expect(checked).toBeGreaterThan(0);
      } finally {
        await pooled.close();
        await server.stop();
      }
    },
  );

  it('never transmits a stream cancelled before its paced fire', async () => {
    const createPooledFetch = await loadPooled();
    const server = await digestServer();
    const pooled = createPooledFetch({ http2: true, rejectUnauthorized: false });

    try {
      // Warm the lane: this fire advances the pace clock, so the victim POST
      // dispatched immediately after is still inside the 8ms gap and its fire
      // is deferred.
      const warm = await pooled.fetch(`https://127.0.0.1:${server.port}/warm`, {
        method: 'POST',
        body: 'x',
      });
      await warm.arrayBuffer();

      const controller = new AbortController();
      const victim = pooled.fetch(`https://127.0.0.1:${server.port}/victim`, {
        method: 'POST',
        body: 'x',
        signal: controller.signal,
      });
      // Abort synchronously — long before the deferred fire timer can run.
      controller.abort();
      await victim.then(
        () => {
          throw new Error('aborted victim request unexpectedly resolved');
        },
        () => undefined,
      );
      // Give the lane every chance to (incorrectly) fire the victim.
      await new Promise((resolve) => setTimeout(resolve, 40));

      const victimArrivals = server.paths.get('/victim') ?? 0;
      expect(victimArrivals).toBe(0);
    } finally {
      await pooled.close();
      await server.stop();
    }
  });

  it(
    'fires a lone first stream without an artificial delay',
    {
      retry: 2,
    },
    async () => {
      const createPooledFetch = await loadPooled();
      const server = await digestServer();
      const pooled = createPooledFetch({ http2: true, rejectUnauthorized: false });

      try {
        // Prewarm the lane so the measurement below isolates dispatch, not the
        // handshake. The warm-up also advances the lane's pace clock well past
        // the gap, so the measured request is itself a deferred-fire candidate:
        // completing fast proves the gap does not apply once it has elapsed.
        const warm = await pooled.fetch(`https://127.0.0.1:${server.port}/warm`, {
          method: 'POST',
          body: 'x',
        });
        await warm.arrayBuffer();
        await new Promise((resolve) => setTimeout(resolve, 20));

        // Sequential traffic must never pay the pace gap. Probe repeatedly and
        // take the minimum: a wrong implementation that deferred every fire
        // would slow ALL of them deterministically, while the minimum is immune
        // to the occasional event-loop stall parallel-suite load produces. One
        // fast probe is proof the exemption fired.
        let best = Number.POSITIVE_INFINITY;
        for (let probe = 0; probe < 5; probe += 1) {
          const started = Number(process.hrtime.bigint()) / 1e6;
          const response = await pooled.fetch(`https://127.0.0.1:${server.port}/one`, {
            method: 'POST',
            body: 'x',
          });
          expect(response.status).toBe(200);
          await response.arrayBuffer();
          best = Math.min(best, Number(process.hrtime.bigint()) / 1e6 - started);
        }
        expect(best).toBeLessThan(8);
      } finally {
        await pooled.close();
        await server.stop();
      }
    },
  );
});
