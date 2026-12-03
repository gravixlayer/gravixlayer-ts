import { describe, expect, it } from 'vitest';

import { GravixLayerInvalidArgumentError } from '../src/index.js';
import {
  expectRejection,
  jsonResponse,
  runtimePayload,
  RUNTIME_ID,
  testClient,
} from './helpers.js';

describe('create wait and mcp', () => {
  it('sends wait: false and the mcp attach spec verbatim', async () => {
    const { client, http } = testClient([
      jsonResponse({ id: RUNTIME_ID, status: 'creating' }, 202),
    ]);
    const runtime = await client.runtime.create({
      wait: false,
      mcp: { servers: [{ server: 'my-server', allow: ['*'] }] },
    });

    const body = http.jsonBody() as Record<string, unknown>;
    expect(body['wait']).toBe(false);
    expect(body['mcp']).toEqual({ servers: [{ server: 'my-server', allow: ['*'] }] });
    expect(runtime.runtimeId).toBe(RUNTIME_ID);
    expect(runtime.status).toBe('creating');
  });

  it('omits wait and mcp when unset', async () => {
    const { client, http } = testClient([jsonResponse(runtimePayload())]);
    await client.runtime.create();

    const body = http.jsonBody() as Record<string, unknown>;
    expect('wait' in body).toBe(false);
    expect('mcp' in body).toBe(false);
  });
});

describe('runtime info extended fields', () => {
  it('parses os, arch, and error_message', async () => {
    const { client } = testClient([
      jsonResponse(
        runtimePayload({
          status: 'error',
          os: 'linux',
          arch: 'x86_64',
          error_message: 'guest kernel panic during boot',
        }),
      ),
    ]);
    const info = await client.runtime.get(RUNTIME_ID);

    expect(info.os).toBe('linux');
    expect(info.arch).toBe('x86_64');
    expect(info.errorMessage).toBe('guest kernel panic during boot');
  });
});

describe('metrics', () => {
  it('parses the extended metrics fields', async () => {
    const { client } = testClient([
      jsonResponse({
        timestamp: '2026-01-01T00:00:00Z',
        cpu_usage: 5.5,
        memory_usage: 100,
        memory_total: 200,
        disk_read: 1,
        disk_write: 2,
        network_rx: 3,
        network_tx: 4,
        load_avg_1m: 0.1,
        load_avg_5m: 0.2,
        load_avg_15m: 0.3,
        uptime_seconds: 60,
        process_count: 12,
        iowait_percent: 0.5,
      }),
    ]);
    const metrics = await client.runtime.getMetrics(RUNTIME_ID);

    expect(metrics.loadAvg1m).toBe(0.1);
    expect(metrics.loadAvg5m).toBe(0.2);
    expect(metrics.loadAvg15m).toBe(0.3);
    expect(metrics.uptimeSeconds).toBe(60);
    expect(metrics.processCount).toBe(12);
    expect(metrics.iowaitPercent).toBe(0.5);
  });

  it('reads live metrics from the guest', async () => {
    const { client, http } = testClient([
      jsonResponse({
        cpu_usage_percent: 12.5,
        memory_total_bytes: 1073741824,
        memory_used_bytes: 134217728,
        memory_buffers_bytes: 1024,
        memory_cached_bytes: 2048,
        disk_total_bytes: 4294967296,
        disk_used_bytes: 268435456,
        disk_reads_completed: 42,
        disk_writes_completed: 43,
        disk_read_bytes: 4096,
        disk_write_bytes: 8192,
        network_rx_bytes: 1000,
        network_tx_bytes: 2000,
        network_rx_packets: 10,
        network_tx_packets: 20,
        process_count: 8,
        open_fds: 16,
        max_fds: 1024,
        uptime_seconds: 3600.5,
        load_avg_1m: 0.25,
        load_avg_5m: 0.5,
        load_avg_15m: 0.75,
        iowait_percent: 1.5,
        kernel_version: '6.1.0',
      }),
    ]);
    const live = await client.runtime.getLiveMetrics(RUNTIME_ID);

    expect(http.last().method).toBe('GET');
    expect(http.last().url).toBe(
      `https://api.test.invalid/v1/agents/runtime/${RUNTIME_ID}/metrics/live`,
    );
    expect(live.cpuUsagePercent).toBe(12.5);
    expect(live.memoryTotalBytes).toBe(1073741824);
    expect(live.diskReadsCompleted).toBe(42);
    expect(live.networkRxPackets).toBe(10);
    expect(live.openFds).toBe(16);
    expect(live.maxFds).toBe(1024);
    expect(live.uptimeSeconds).toBe(3600.5);
    expect(live.loadAvg15m).toBe(0.75);
    expect(live.iowaitPercent).toBe(1.5);
    expect(live.kernelVersion).toBe('6.1.0');
  });

  it('exposes live metrics on the runtime handle', async () => {
    const { client } = testClient([
      jsonResponse(runtimePayload()),
      jsonResponse({ cpu_usage_percent: 1, kernel_version: '6.1.0' }),
    ]);
    const runtime = await client.runtime.create();
    const live = await runtime.getLiveMetrics();
    expect(live.cpuUsagePercent).toBe(1);
    expect(live.kernelVersion).toBe('6.1.0');
  });
});

describe('quota', () => {
  it('parses tier limits and consumption', async () => {
    const { client, http } = testClient([
      jsonResponse({
        account_id: 'acct-1',
        tier_id: 'tier-0',
        tier_name: 'tier-0',
        tier_display_name: 'Tier 0',
        is_custom_override: true,
        vcpu_limit: 50000,
        vcpu_used: 10,
        ram_gb_limit: 50000,
        ram_mb_used: 2048,
        disk_gb_limit: 500000,
        disk_mb_used: 196608,
        disk_mb_runtimes: 1024,
        disk_mb_snapshots: 2048,
        disk_mb_templates: 193536,
        api_requests_per_min: 10000,
        runtime_creation_per_min: 10000,
        runtime_lifecycle_per_min: 10000,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-02T00:00:00Z',
      }),
    ]);
    const quota = await client.agents.getQuota();

    expect(http.last().method).toBe('GET');
    expect(http.last().url).toBe('https://api.test.invalid/v1/agents/quota');
    expect(quota.vcpuLimit).toBe(50000);
    expect(quota.vcpuUsed).toBe(10);
    expect(quota.ramMbUsed).toBe(2048);
    expect(quota.diskMbTemplates).toBe(193536);
    expect(quota.diskMbRuntimes).toBe(1024);
    expect(quota.diskMbSnapshots).toBe(2048);
    expect(quota.isCustomOverride).toBe(true);
    expect(quota.tierDisplayName).toBe('Tier 0');
    expect(quota.apiRequestsPerMin).toBe(10000);
    expect(quota.runtimeCreationPerMin).toBe(10000);
    expect(quota.runtimeLifecyclePerMin).toBe(10000);
  });
});

describe('template build retry', () => {
  it('posts to the retry endpoint and returns the new build', async () => {
    const { client, http } = testClient([
      jsonResponse(
        {
          build_id: 'build-2',
          template_id: 'tmpl-1',
          status: 'started',
          message: 'Template build started.',
        },
        202,
      ),
    ]);
    const started = await client.templates.retryBuild('build-1');

    expect(http.last().method).toBe('POST');
    expect(http.last().url).toBe(
      'https://api.test.invalid/v1/agents/template/builds/build-1/retry',
    );
    expect(started.buildId).toBe('build-2');
    expect(started.status).toBe('started');
  });
});

describe('identity providers by type', () => {
  it('lists providers of one type', async () => {
    const { client, http } = testClient([
      jsonResponse({
        providers: [{ id: 'p1', name: 'keys', provider_type: 'api_key', is_active: true }],
        total: 1,
        limit: 50,
        offset: 0,
      }),
    ]);
    const list = await client.identity.providers.listByType('api_key', { limit: 50 });

    expect(http.last().url).toContain('/v1/identity/providers/by-type/api_key');
    expect(http.query().get('limit')).toBe('50');
    expect(list.providers).toHaveLength(1);
    expect(list.providers[0]!.id).toBe('p1');
    expect(list.total).toBe(1);
  });

  it('rejects an empty type client-side', async () => {
    const { client } = testClient([]);
    await expectRejection(
      client.identity.providers.listByType(''),
      GravixLayerInvalidArgumentError,
    );
  });
});

describe('identity api keys', () => {
  it('sends the scope and pagination query and parses redacted keys', async () => {
    const { client, http } = testClient([
      jsonResponse({
        api_keys: [
          {
            id: 'k1',
            provider_id: 'prov-1',
            account_id: 'acct-1',
            accessor: 'acc',
            display_hint: 'gl_sk_...xyz',
            name: 'ci-key',
            description: '',
            scopes: [],
            metadata: {},
            expires_at: '',
            max_uses: 0,
            use_count: 7,
            last_used_at: '',
            last_used_ip: '',
            is_active: true,
            revoked_at: '',
            revoked_reason: '',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '',
          },
        ],
        total: 1,
        limit: 25,
        offset: 0,
      }),
    ]);
    const list = await client.identity.providers.listAPIKeys({
      providerId: 'prov-1',
      includeRevoked: true,
      limit: 25,
    });

    expect(http.last().url).toContain('/v1/identity/api-keys');
    const query = http.query();
    expect(query.get('provider_id')).toBe('prov-1');
    expect(query.get('include_revoked')).toBe('true');
    expect(query.get('limit')).toBe('25');
    expect(list.apiKeys).toHaveLength(1);
    const key = list.apiKeys[0]!;
    expect(key.id).toBe('k1');
    expect(key.displayHint).toBe('gl_sk_...xyz');
    expect(key.useCount).toBe(7);
    expect(key.isActive).toBe(true);
    expect(list.total).toBe(1);
    expect(list.limit).toBe(25);
  });

  it('requires a provider or project scope client-side', async () => {
    const { client, http } = testClient([]);
    await expectRejection(
      client.identity.providers.listAPIKeys({}),
      GravixLayerInvalidArgumentError,
    );
    expect(http.requests).toHaveLength(0);
  });
});

describe('billing and usage', () => {
  it('reads the billing summary with month and project scope', async () => {
    const { client, http } = testClient([
      jsonResponse({
        account_id: 'acct-1',
        month: '2026-01',
        period_start: '2026-01-01T00:00:00Z',
        period_end: '2026-02-01T00:00:00Z',
        total_cpu_hours: 12.5,
        total_ram_gb_hours: 25.5,
        total_storage_gb_hours: 30.5,
        cpu_cost: 1.5,
        ram_cost: 2.5,
        storage_cost: 3.5,
        total_cost: 7.5,
        total_runtimes: 42,
        active_runtimes: 3,
        cloud_breakdown: { gravix: 7.5 },
        region_breakdown: { 'us-central-1': 7.5 },
        template_breakdown: {},
      }),
    ]);
    const summary = await client.agents.getBillingSummary({
      month: '2026-01',
      projectId: 'proj-1',
    });

    expect(http.last().url).toContain('/v1/agents/billing/summary');
    expect(http.query().get('month')).toBe('2026-01');
    expect(http.query().get('project_id')).toBe('proj-1');
    expect(summary.totalCpuHours).toBe(12.5);
    expect(summary.totalCost).toBe(7.5);
    expect(summary.totalRuntimes).toBe(42);
    expect(summary.activeRuntimes).toBe(3);
    expect(summary.cloudBreakdown['gravix']).toBe(7.5);
  });

  it('reads a page of billing history', async () => {
    const { client, http } = testClient([
      jsonResponse({
        records: [
          {
            billing_id: 'b1',
            runtime_id: RUNTIME_ID,
            account_id: 'acct-1',
            session_start: '2026-01-01T00:00:00Z',
            duration_seconds: 3600,
            vcpu_count: 2,
            memory_mb: 2048,
            storage_gb: 8.5,
            avg_cpu_percent: 12.5,
            avg_memory_percent: 30,
            total_cpu_seconds: 450,
            total_ram_gb_seconds: 900,
            storage_gb_months: 0.01,
            cpu_cost: 0.5,
            ram_cost: 0.25,
            storage_cost: 0.05,
            total_cost: 0.8,
            billing_status: 'billed',
          },
        ],
        page: 2,
        page_size: 25,
        total: 51,
        pages: 3,
      }),
    ]);
    const history = await client.agents.getBillingHistory({
      page: 2,
      pageSize: 25,
      status: 'billed',
    });

    expect(http.last().url).toContain('/v1/agents/billing/history');
    const query = http.query();
    expect(query.get('page')).toBe('2');
    expect(query.get('page_size')).toBe('25');
    expect(query.get('status')).toBe('billed');
    expect(history.records).toHaveLength(1);
    expect(history.total).toBe(51);
    expect(history.pages).toBe(3);
    const record = history.records[0]!;
    expect(record.billingId).toBe('b1');
    expect(record.durationSeconds).toBe(3600);
    expect(record.totalCost).toBe(0.8);
    expect(record.billingStatus).toBe('billed');
  });

  it('reads a usage chart with granularity', async () => {
    const { client, http } = testClient([
      jsonResponse({
        period_start: '2026-01-01T00:00:00Z',
        period_end: '2026-01-02T00:00:00Z',
        granularity: 'hourly',
        data_points: [
          { timestamp: '2026-01-01T01:00:00Z', value: 3, breakdown: { total: 3, started: 2 } },
          { timestamp: '2026-01-01T02:00:00Z', value: 5 },
        ],
        summary: { total_runtimes: 8, total_started: 8, peak_active: 5 },
      }),
    ]);
    const chart = await client.agents.getUsageChart('runtimes', { granularity: 'hourly' });

    expect(http.last().url).toContain('/v1/agents/usage/charts/runtimes');
    expect(http.query().get('granularity')).toBe('hourly');
    expect(chart.granularity).toBe('hourly');
    expect(chart.dataPoints).toHaveLength(2);
    expect(chart.dataPoints[0]!.value).toBe(3);
    expect(chart.dataPoints[0]!.breakdown!['started']).toBe(2);
    expect(chart.summary.totalRuntimes).toBe(8);
    expect(chart.summary.peakActive).toBe(5);
  });

  it('rejects an empty chart kind client-side', async () => {
    const { client } = testClient([]);
    await expectRejection(client.agents.getUsageChart(''), GravixLayerInvalidArgumentError);
  });
});

describe('wire contract completeness — runtime record and live metrics', () => {
  it('decodes wallet_paused on runtime records', async () => {
    const { client } = testClient([
      jsonResponse({
        id: RUNTIME_ID,
        status: 'running',
        wallet_paused: true,
        os: 'linux',
        arch: 'x86_64',
      }),
    ]);
    const runtime = await client.runtime.create({ template: 'base-small' });
    expect(runtime.walletPaused).toBe(true);
    expect(runtime.info.walletPaused).toBe(true);
  });

  it('decodes network_egress_drops in live metrics', async () => {
    const { client } = testClient([
      jsonResponse({ cpu_usage_percent: 1, kernel_version: '6.1.0', network_egress_drops: 17 }),
    ]);
    const live = await client.runtime.getLiveMetrics(RUNTIME_ID);
    expect(live.networkEgressDrops).toBe(17);
  });
});
