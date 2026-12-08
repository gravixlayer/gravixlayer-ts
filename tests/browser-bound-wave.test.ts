import { describe, expect, it } from 'vitest';

import { jsonResponse, runtimePayload, RUNTIME_ID, testClient } from './helpers.js';

const BID = 'b1';

/**
 * The bound browser handle (`runtime.browser.*`) must reach every wave
 * surface the resource client exposes — the ergonomic pattern cannot be a
 * second-class citizen. Each test gets the runtime through the public get()
 * path, then verifies the wave call lands on the wire with the runtime id
 * the handle is bound to.
 */
describe('bound browser wave methods', () => {
  async function boundClient(replies: Parameters<typeof testClient>[0]) {
    const harness = testClient([jsonResponse(runtimePayload()), ...replies]);
    const runtime = await harness.client.runtime.get(RUNTIME_ID);
    return { runtime, http: harness.http };
  }

  it('fillForm delegates with fields and options', async () => {
    const { runtime, http } = await boundClient([jsonResponse({ ok: true })]);
    await runtime.browser.fillForm(BID, [{ target: { by: 'css', value: '#e' }, text: 'a@b.c' }], {
      idempotencyKey: 'form-1',
    });
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/actions/fill_form`);
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.idempotency_key).toBe('form-1');
    expect((body.fields as unknown[]).length).toBe(1);
  });

  it('fetch delegates with url and options', async () => {
    const { runtime, http } = await boundClient([
      jsonResponse({
        success: true,
        status: 200,
        headers: {},
        body_base64: '',
        truncated: false,
        error: '',
        bytes_total: 0,
      }),
    ]);
    const result = await runtime.browser.fetch(BID, 'https://example.com/api', { maxBytes: 1000 });
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/fetch`);
    expect(result.success).toBe(true);
  });

  it('pauseRules delegates the rule list', async () => {
    const { runtime, http } = await boundClient([jsonResponse({})]);
    await runtime.browser.pauseRules(BID, [
      { kind: 'captcha' },
      { kind: 'url', pattern: '/checkout' },
    ]);
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/pause_rules`);
    const body = http.jsonBody() as Record<string, unknown>;
    expect((body.rules as unknown[]).length).toBe(2);
  });

  it('captchaSolve delegates the token', async () => {
    const { runtime, http } = await boundClient([jsonResponse({ ok: true })]);
    await runtime.browser.captchaSolve(BID, 'tok-1');
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/captcha_solve`);
  });

  it('waitControl delegates mode and timeout', async () => {
    const { runtime, http } = await boundClient([jsonResponse({ mode: 'shared' })]);
    const state = await runtime.browser.waitControl(BID, 'shared', { timeoutMs: 60_000 });
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/wait_control`);
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.mode).toBe('shared');
    expect(body.timeout_ms).toBe(60_000);
    expect(state.mode).toBe('shared');
  });

  it('actionStatus delegates the command handle', async () => {
    const { runtime, http } = await boundClient([jsonResponse({ ok: true, state: 'done' })]);
    await runtime.browser.actionStatus(BID, 'op-1', { waitMs: 5000 });
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/action_status`);
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.command_id).toBe('op-1');
    expect(body.wait_ms).toBe(5000);
  });

  it('actionCancel delegates with grace', async () => {
    const { runtime, http } = await boundClient([jsonResponse({ ok: true })]);
    await runtime.browser.actionCancel(BID, 'op-1', { graceMs: 2000 });
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/action_cancel`);
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.command_id).toBe('op-1');
    expect(body.grace_ms).toBe(2000);
  });

  it('bidiEndpoint and stop delegate', async () => {
    const { runtime, http } = await boundClient([
      jsonResponse({ port: 9222 }),
      jsonResponse({ stopped: true }),
    ]);
    await runtime.browser.bidiEndpoint(BID, { port: 9222 });
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/bidi_endpoint`);
    await runtime.browser.bidiEndpointStop(BID);
    expect(http.last().url).toContain(`runtime/${RUNTIME_ID}/browser/${BID}/bidi_endpoint/stop`);
  });

  it('open forwards hardening and persona options through the bound handle', async () => {
    const { runtime, http } = await boundClient([jsonResponse({ browser_id: BID })]);
    await runtime.browser.open({
      url: 'https://example.com',
      stealth: true,
      allowedDomains: 'example.com',
      metadata: { team: 'qa' },
      persona: 'seed-1',
      blockResources: ['image'],
    });
    const body = http.jsonBody() as Record<string, unknown>;
    expect(body.stealth).toBe(true);
    expect(body.allowed_domains).toBe('example.com');
    expect(body.persona).toBe('seed-1');
    expect(body.block_resources).toEqual(['image']);
    expect(body.metadata).toEqual({ team: 'qa' });
  });
});
