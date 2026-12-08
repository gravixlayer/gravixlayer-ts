import { describe, expect, it } from 'vitest';

import { jsonResponse, RUNTIME_ID, testClient } from './helpers.js';

const BID = 'b1';

describe('open hardening fields', () => {
  it('sends stealth, allowedDomains, ignoreCertErrors and metadata snake-cased', async () => {
    const { client, http } = testClient([jsonResponse({ browser_id: BID })]);
    await client.runtime.browser.open(RUNTIME_ID, {
      stealth: true,
      allowedDomains: 'example.com,cdn.example.com',
      ignoreCertErrors: true,
      metadata: { team: 'qa', run: 'r1' },
    });
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.stealth).toBe(true);
    expect(body.allowed_domains).toBe('example.com,cdn.example.com');
    expect(body.ignore_cert_errors).toBe(true);
    expect(body.metadata).toEqual({ team: 'qa', run: 'r1' });
  });

  it('omits absent hardening fields — server defaults apply', async () => {
    const { client, http } = testClient([jsonResponse({ browser_id: BID })]);
    await client.runtime.browser.open(RUNTIME_ID);
    const body = http.jsonBody() as Record<string, unknown>;
    expect('stealth' in body).toBe(false);
    expect('allowed_domains' in body).toBe(false);
    expect('ignore_cert_errors' in body).toBe(false);
    expect('metadata' in body).toBe(false);
  });

  it('maps captchaSolver to the snake_case wire shape', async () => {
    const { client, http } = testClient([jsonResponse({ browser_id: BID })]);
    await client.runtime.browser.open(RUNTIME_ID, {
      captchaSolver: {
        keySecretRef: 'vault://solver-key',
        vendor: 'preset-x',
        endpoint: 'https://solver',
      },
    });
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.captcha_solver).toEqual({
      key_secret_ref: 'vault://solver-key',
      vendor: 'preset-x',
      endpoint: 'https://solver',
    });
  });

  it('passes explicit fingerprint claims verbatim', async () => {
    const { client, http } = testClient([jsonResponse({ browser_id: BID })]);
    await client.runtime.browser.open(RUNTIME_ID, {
      fingerprint: { userAgent: 'UA/1.0', screenWidth: 1920, hardwareConcurrency: 8 },
    });
    const body = http.jsonBody() as Record<string, unknown>;
    const fp = body.fingerprint as Record<string, unknown>;
    expect(fp.user_agent).toBe('UA/1.0');
    expect(fp.screen_width).toBe(1920);
    expect(fp.hardware_concurrency).toBe(8);
  });
});

describe('downloads listing filters', () => {
  it('sends filter, state, limit and offset', async () => {
    const { client, http } = testClient([jsonResponse({ downloads: [] })]);
    await client.runtime.browser.downloads(RUNTIME_ID, BID, {
      filter: 'report',
      state: 'completed',
      limit: 10,
      offset: 20,
    });
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.filter).toBe('report');
    expect(body.state).toBe('completed');
    expect(body.limit).toBe(10);
    expect(body.offset).toBe(20);
  });

  it('omits absent filters', async () => {
    const { client, http } = testClient([jsonResponse({ downloads: [] })]);
    await client.runtime.browser.downloads(RUNTIME_ID, BID);
    const body = http.jsonBody() as Record<string, unknown>;
    expect('filter' in body).toBe(false);
    expect('state' in body).toBe(false);
    expect('limit' in body).toBe(false);
    expect('offset' in body).toBe(false);
  });

  it('threads wantChecksum on download fetch', async () => {
    const { client, http } = testClient([
      jsonResponse({ entry: { download_id: 'd1' }, data: '', sha256: 'abc' }),
    ]);
    const got = await client.runtime.browser.download(RUNTIME_ID, BID, 'd1', {
      wantChecksum: true,
    });
    expect(http.last().url).toContain('want_checksum=true');
    // The digest must survive typed parsing — integrity verification is the
    // entire point of asking for it.
    expect(got.sha256).toBe('abc');
  });
});

describe('async execution control plane', () => {
  it('rejects wait:false without an idempotency key — client-side', async () => {
    const { client } = testClient([]);
    await expect(
      client.runtime.browser.click(RUNTIME_ID, BID, { by: 'css', value: '#go' }, { wait: false }),
    ).rejects.toThrow(/idempotency/);
  });

  it('accepts wait:false with an idempotency key', async () => {
    const { client, http } = testClient([
      jsonResponse({ command_id: 'op-1', state: 'running' }, 202),
    ]);
    await client.runtime.browser.click(
      RUNTIME_ID,
      BID,
      { by: 'css', value: '#go' },
      { wait: false, idempotencyKey: 'key-1' },
    );
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.wait).toBe(false);
    expect(body.idempotency_key).toBe('key-1');
  });

  it('actionCancel posts the command id', async () => {
    const { client, http } = testClient([jsonResponse({ ok: true, canceled: true })]);
    await client.runtime.browser.actionCancel(RUNTIME_ID, BID, 'op-9');
    expect(http.last().url).toContain('/action_cancel');
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.command_id).toBe('op-9');
  });

  it('fetch posts the url', async () => {
    const { client, http } = testClient([jsonResponse({ status: 200, body: 'OK' })]);
    await client.runtime.browser.fetch(RUNTIME_ID, BID, 'https://example.com/api');
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.url).toBe('https://example.com/api');
  });

  it('pauseRules roundtrip verbatim', async () => {
    const { client, http } = testClient([jsonResponse({ ok: true })]);
    await client.runtime.browser.pauseRules(RUNTIME_ID, BID, [
      { kind: 'url', pattern: 'checkout' },
    ]);
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.rules).toEqual([{ kind: 'url', pattern: 'checkout' }]);
  });
});

describe('recording format selector', () => {
  it('threads format on recording start when set', async () => {
    const { client, http } = testClient([
      jsonResponse({ recording_id: 'trec-1', path: '/x', started: true }),
    ]);
    await client.runtime.browser.recordingStart(RUNTIME_ID, BID, 't1', { fps: 15, format: 'hls' });
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.format).toBe('hls');
    expect(body.fps).toBe(15);
  });

  it('omits format when unset — legacy wire preserved', async () => {
    const { client, http } = testClient([
      jsonResponse({ recording_id: 'trec-1', path: '/x', started: true }),
    ]);
    await client.runtime.browser.recordingStart(RUNTIME_ID, BID, 't1');
    const body = http.jsonBody() as Record<string, unknown>;
    expect('format' in body).toBe(false);
  });
});
