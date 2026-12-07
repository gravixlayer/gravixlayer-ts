/**
 * Custom domains resource tests.
 *
 * Covers: verification CRUD, verify completion plus recordsSeen debugging,
 * route attach/re-point/detach/refresh, exactly-one-target validation,
 * DNS-instruction parsing, and request shapes.
 */

import { describe, expect, it } from 'vitest';

import { GravixLayerInvalidArgumentError } from '../src/index.js';
import { expectRejection, jsonResponse, testClient } from './helpers.js';

const ID = '12345678-1234-5678-1234-567812345678';

function verificationBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    domain: 'example.com',
    state: 'pending',
    verification: {
      type: 'txt',
      name: '_gravixlayer-verify.example.com',
      value: '0123456789abcdef0123456789abcdef',
    },
    verified_at: null,
    last_checked_at: null,
    last_seen_at: null,
    created_at: '2027-01-05T00:00:00Z',
    ...overrides,
  };
}

function routeBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    hostname: 'app.example.com',
    state: 'pending_dns',
    target: { kind: 'web_service', runtime_id: ID, port: 8080, agent_id: null },
    region: 'us-east-1',
    dns: { type: 'cname', name: 'app.example.com', value: 'customers.gravixlayer.app' },
    created_at: '2027-01-05T00:00:00Z',
    ...overrides,
  };
}

describe('verification', () => {
  it('create returns the DNS instructions', async () => {
    const { client, http } = testClient([jsonResponse(verificationBody(), 201)]);
    const v = await client.domains.create('example.com');
    expect(v.domain).toBe('example.com');
    expect(v.state).toBe('pending');
    expect(v.verification.type).toBe('txt');
    expect(v.verification.name).toBe('_gravixlayer-verify.example.com');
    expect(v.verification.value).toHaveLength(32);
    const req = http.last();
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://api.test.invalid/v1/domains');
    expect(http.jsonBody()).toEqual({ domain: 'example.com' });
  });

  it('create rejects an empty domain before any request', async () => {
    const { client, http } = testClient([]);
    await expectRejection(client.domains.create('  '), GravixLayerInvalidArgumentError);
    expect(http.requests).toHaveLength(0);
  });

  it('list parses every row', async () => {
    const { client } = testClient([
      jsonResponse({
        domains: [verificationBody(), verificationBody({ domain: 'two.example.com' })],
      }),
    ]);
    const rows = await client.domains.list();
    expect(rows).toHaveLength(2);
    expect(rows[1]!.domain).toBe('two.example.com');
  });

  it('get parses timestamps', async () => {
    const { client, http } = testClient([
      jsonResponse(verificationBody({ state: 'verified', verified_at: '2027-01-05T01:00:00Z' })),
    ]);
    const v = await client.domains.get(ID);
    expect(v.state).toBe('verified');
    expect(v.verifiedAt).toBe('2027-01-05T01:00:00Z');
    expect(http.last().url).toBe(`https://api.test.invalid/v1/domains/${ID}`);
  });

  it('verify completed', async () => {
    const { client } = testClient([
      jsonResponse({ ...verificationBody({ state: 'verified' }), completed: true }),
    ]);
    const result = await client.domains.verify(ID);
    expect(result.completed).toBe(true);
    expect(result.domain.state).toBe('verified');
    expect(result.recordsSeen).toEqual([]);
  });

  it('verify incomplete carries recordsSeen for tenant debugging', async () => {
    const { client } = testClient([
      jsonResponse({
        ...verificationBody(),
        completed: false,
        records_seen: ['wrong-token', 'another-value'],
      }),
    ]);
    const result = await client.domains.verify(ID);
    expect(result.completed).toBe(false);
    expect(result.recordsSeen).toEqual(['wrong-token', 'another-value']);
  });

  it('verify inconclusive surfaces checkError distinctly from a clean miss', async () => {
    const { client } = testClient([
      jsonResponse({
        ...verificationBody(),
        completed: false,
        records_seen: [],
        check_error: true,
      }),
    ]);
    const result = await client.domains.verify(ID);
    expect(result.completed).toBe(false);
    expect(result.checkError).toBe(true);
    expect(result.recordsSeen).toEqual([]);
  });

  it('verify clean miss parses checkError false explicitly', async () => {
    const { client } = testClient([
      jsonResponse({
        ...verificationBody(),
        completed: false,
        records_seen: ['wrong-token'],
        check_error: false,
      }),
    ]);
    const result = await client.domains.verify(ID);
    expect(result.checkError).toBe(false);
  });

  it('delete sends DELETE to the verification path', async () => {
    const { client, http } = testClient([jsonResponse({})]);
    await client.domains.delete(ID);
    const req = http.last();
    expect(req.method).toBe('DELETE');
    expect(req.url).toBe(`https://api.test.invalid/v1/domains/${ID}`);
  });
});

describe('routes', () => {
  it('attach web service sends runtime_id and port', async () => {
    const { client, http } = testClient([jsonResponse(routeBody(), 201)]);
    const r = await client.domains.attach('app.example.com', { runtimeId: ID, port: 8080 });
    expect(r.hostname).toBe('app.example.com');
    expect(r.state).toBe('pending_dns');
    expect(r.target.kind).toBe('web_service');
    expect(r.target.runtimeId).toBe(ID);
    expect(r.target.port).toBe(8080);
    expect(r.dns.type).toBe('cname');
    expect(r.dns.value).toContain('gravixlayer.app');
    const req = http.last();
    expect(req.url).toBe('https://api.test.invalid/v1/domains/routes');
    expect(http.jsonBody()).toEqual({ hostname: 'app.example.com', runtime_id: ID, port: 8080 });
  });

  it('attach agent endpoint sends agent_id only', async () => {
    const { client, http } = testClient([
      jsonResponse(
        routeBody({
          target: { kind: 'agent_endpoint', runtime_id: null, port: null, agent_id: 'ag-1' },
        }),
        201,
      ),
    ]);
    const r = await client.domains.attach('agent.example.com', { agentId: 'ag-1' });
    expect(r.target.agentId).toBe('ag-1');
    expect(http.jsonBody()).toEqual({ hostname: 'agent.example.com', agent_id: 'ag-1' });
  });

  it('attach rejects an invalid port before any request', async () => {
    const { client, http } = testClient([]);
    await expectRejection(
      client.domains.attach('app.example.com', { runtimeId: ID, port: 0 }),
      GravixLayerInvalidArgumentError,
    );
    await expectRejection(
      client.domains.attach('app.example.com', { runtimeId: ID, port: 70000 }),
      GravixLayerInvalidArgumentError,
    );
    expect(http.requests).toHaveLength(0);
  });

  it('attach passes projectId through', async () => {
    const { client, http } = testClient([jsonResponse(routeBody(), 201)]);
    await client.domains.attach(
      'app.example.com',
      { runtimeId: ID, port: 8080 },
      { projectId: ID },
    );
    expect(http.jsonBody()).toMatchObject({ project_id: ID });
  });

  it('listRoutes parses rows', async () => {
    const { client, http } = testClient([jsonResponse({ routes: [routeBody()] })]);
    const rows = await client.domains.listRoutes();
    expect(rows).toHaveLength(1);
    expect(http.last().url).toBe('https://api.test.invalid/v1/domains/routes');
  });

  it('getRoute parses last_error', async () => {
    const { client } = testClient([
      jsonResponse(routeBody({ state: 'error', last_error: 'provider rejected hostname' })),
    ]);
    const r = await client.domains.getRoute(ID);
    expect(r.state).toBe('error');
    expect(r.lastError).toBe('provider rejected hostname');
  });

  it('unbound route parses absent target fields', async () => {
    const { client } = testClient([
      jsonResponse(
        routeBody({
          state: 'unbound',
          target: { kind: 'web_service', runtime_id: null, port: null, agent_id: null },
        }),
      ),
    ]);
    const r = await client.domains.getRoute(ID);
    expect(r.state).toBe('unbound');
    expect(r.target.runtimeId).toBeUndefined();
    expect(r.target.port).toBeUndefined();
  });

  it('repoint sends only the target fields', async () => {
    const { client, http } = testClient([jsonResponse(routeBody({ state: 'attaching' }))]);
    const r = await client.domains.repoint(ID, { runtimeId: ID, port: 9090 });
    expect(r.state).toBe('attaching');
    const req = http.last();
    expect(req.method).toBe('PATCH');
    expect(http.jsonBody()).toEqual({ runtime_id: ID, port: 9090 });
  });

  it('detach sends DELETE', async () => {
    const { client, http } = testClient([jsonResponse({})]);
    await client.domains.detach(ID);
    expect(http.last().method).toBe('DELETE');
    expect(http.last().url).toBe(`https://api.test.invalid/v1/domains/routes/${ID}`);
  });

  it('refresh posts to the refresh path', async () => {
    const { client, http } = testClient([jsonResponse(routeBody({ state: 'active' }))]);
    const r = await client.domains.refresh(ID);
    expect(r.state).toBe('active');
    const req = http.last();
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`https://api.test.invalid/v1/domains/routes/${ID}/refresh`);
  });

  it('path segments are url-encoded', async () => {
    const { client, http } = testClient([jsonResponse(routeBody())]);
    await client.domains.getRoute('id with spaces');
    expect(http.last().url).toContain('id%20with%20spaces');
  });
});
