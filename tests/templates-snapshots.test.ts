import { describe, expect, it, vi } from 'vitest';

import {
  forkErrors,
  forkRuntimes,
  GravixLayerInvalidArgumentError,
  SnapshotKind,
  TemplateBuildError,
  TemplateBuilder,
  TemplateBuildTimeoutError,
  isSuccessfulBuildState,
  isTerminalBuildState,
} from '../src/index.js';
import { fromBase64, utf8Decode } from '../src/core/binary.js';
import {
  RUNTIME_ID,
  emptyResponse,
  expectRejection,
  jsonResponse,
  runtimePayload,
  testClient,
} from './helpers.js';

interface Step {
  type: string;
  args: string[];
  content?: string;
  options?: Record<string, string>;
}

/** The build steps a builder serialized. */
function steps(builder: TemplateBuilder): Step[] {
  return (builder.toJSON()['build_steps'] as Step[] | undefined) ?? [];
}

describe('describing a template', () => {
  it('requires a name', () => {
    expect(() => new TemplateBuilder('')).toThrow(GravixLayerInvalidArgumentError);
    expect(() => new TemplateBuilder('   ')).toThrow(GravixLayerInvalidArgumentError);
  });

  it('applies sensible resource defaults', () => {
    expect(new TemplateBuilder('base').toJSON()).toEqual({
      name: 'base',
      vcpu_count: 2,
      memory_mb: 1024,
      disk_mb: 4096,
    });
  });

  it('chains and keeps steps in the order they were added', () => {
    const builder = new TemplateBuilder('data-science', 'For notebooks')
      .fromImage('python:3.12-slim')
      .vcpu(4)
      .memory(4096)
      .disk(20480)
      .aptInstall('git', 'curl')
      .pipInstall('pandas')
      .npmInstall('typescript')
      .bunInstall('hono')
      .run('echo hello')
      .mkdir('/data', '0755')
      .env('STAGE', 'test')
      .envs({ REGION: 'local' })
      .tags({ team: 'research' })
      .startCmd('python -m http.server 8080')
      .readyCmd(TemplateBuilder.waitForPort(8080), 30);

    const payload = builder.toJSON();
    expect(payload).toMatchObject({
      name: 'data-science',
      description: 'For notebooks',
      docker_image: 'python:3.12-slim',
      vcpu_count: 4,
      memory_mb: 4096,
      disk_mb: 20480,
      start_cmd: 'python -m http.server 8080',
      ready_port: 8080,
      ready_timeout_secs: 300,
      environment: { STAGE: 'test', REGION: 'local' },
      tags: { team: 'research' },
    });

    expect(steps(builder).map((step) => step.type)).toEqual([
      'apt_install',
      'pip_install',
      'npm_install',
      'bun_install',
      'run',
      'mkdir',
    ]);
    expect(steps(builder)[0]?.args).toEqual(['git', 'curl']);
    expect(steps(builder)[5]?.options).toEqual({ mode: '0755' });
  });

  it('floors resources at one unit', () => {
    const payload = new TemplateBuilder('tiny').vcpu(0).memory(-5).disk(0).toJSON();
    expect(payload).toMatchObject({ vcpu_count: 1, memory_mb: 1, disk_mb: 1 });
  });

  it('base64-encodes file contents and normalizes the mode', () => {
    const builder = new TemplateBuilder('files')
      .addFile('/app/run.sh', '#!/bin/sh\necho hi\n', { mode: 0o755, user: 'app' })
      .addFile('/app/data.bin', new Uint8Array([0, 1, 2, 255]));

    const [script, binary] = steps(builder);
    expect(script?.type).toBe('copy_file');
    expect(script?.args).toEqual(['/app/run.sh']);
    expect(utf8Decode(fromBase64(script?.content ?? ''))).toBe('#!/bin/sh\necho hi\n');
    expect(script?.options).toEqual({ mode: '0755', user: 'app' });
    expect([...fromBase64(binary?.content ?? '')]).toEqual([0, 1, 2, 255]);
  });

  it('adds several files at once', () => {
    const builder = new TemplateBuilder('files').addFiles([
      { path: '/a.txt', content: 'a' },
      { path: '/b.txt', content: 'b', mode: '644' },
    ]);

    expect(steps(builder)).toHaveLength(2);
    expect(steps(builder)[1]?.options).toEqual({ mode: '0644' });
  });

  it('rejects a mode that is not octal', () => {
    expect(() => new TemplateBuilder('files').addFile('/a', 'a', { mode: '999' })).toThrow(
      GravixLayerInvalidArgumentError,
    );
  });

  it('records a git clone with its options', () => {
    const builder = new TemplateBuilder('repo').gitClone('https://example.test/repo.git', {
      destination: '/srv/repo',
      branch: 'main',
      depth: 1,
    });

    expect(steps(builder)[0]).toEqual({
      type: 'git_clone',
      args: ['https://example.test/repo.git', '/srv/repo'],
      options: { branch: 'main', depth: '1' },
    });
  });

  it('refuses a base image and a Dockerfile together', () => {
    const builder = new TemplateBuilder('conflict')
      .fromImage('python:3.12-slim')
      .dockerfile('FROM python:3.12-slim');

    expect(() => builder.toJSON()).toThrow(GravixLayerInvalidArgumentError);
  });

  it('offers readiness checks for the usual cases', () => {
    const check = TemplateBuilder.waitForPort(5432);
    expect(check.port).toBe(5432);
    expect(new TemplateBuilder('t').readyCmd(check).toJSON()).toMatchObject({
      ready_port: 5432,
    });
    expect(new TemplateBuilder('t').readyCmd(check).toJSON()['ready_cmd']).toBeUndefined();
    expect(() => TemplateBuilder.waitForPort(0)).toThrow(GravixLayerInvalidArgumentError);
    expect(() => TemplateBuilder.waitForPort(70000)).toThrow(GravixLayerInvalidArgumentError);
    expect(TemplateBuilder.waitForUrl('http://localhost:8080/health')).toContain('200');
    expect(TemplateBuilder.waitForFile('/opt/ready')).toBe('test -f /opt/ready');
    expect(TemplateBuilder.waitForProcess('nginx')).toContain('nginx');
  });

  it('quotes readiness check arguments so the shell reads them literally', () => {
    expect(TemplateBuilder.waitForUrl('http://localhost:8080/health')).toBe(
      "curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/health | grep -q 200",
    );
    expect(TemplateBuilder.waitForUrl('http://localhost:8080/ready?a=1&b=2', 204)).toBe(
      "curl -s -o /dev/null -w '%{http_code}' 'http://localhost:8080/ready?a=1&b=2' | grep -q 204",
    );
    expect(TemplateBuilder.waitForFile('/opt/my app/ready')).toBe("test -f '/opt/my app/ready'");
    expect(TemplateBuilder.waitForProcess('worker; rm -rf /')).toBe(
      "pgrep 'worker; rm -rf /' > /dev/null",
    );
  });

  it('floors ready timeout at 300 seconds', () => {
    expect(new TemplateBuilder('t').readyCmd('true', 30).toJSON()['ready_timeout_secs']).toBe(300);
    expect(new TemplateBuilder('t').readyCmd('true').toJSON()['ready_timeout_secs']).toBe(300);
    expect(new TemplateBuilder('t').readyCmd('true').toJSON()['ready_port']).toBeUndefined();
  });

  it('targets an existing template when rebuilding', () => {
    expect(new TemplateBuilder('base').templateId('tpl-1').toJSON()).toMatchObject({
      template_id: 'tpl-1',
    });
  });
});

describe('build states', () => {
  it('knows which states are final and which succeeded', () => {
    expect(isTerminalBuildState('completed')).toBe(true);
    expect(isTerminalBuildState('failed')).toBe(true);
    expect(isTerminalBuildState('running')).toBe(false);
    expect(isSuccessfulBuildState('completed')).toBe(true);
    expect(isSuccessfulBuildState('failed')).toBe(false);
  });
});

describe('templates', () => {
  const STARTED = { build_id: 'build-1', template_id: 'tpl-1', status: 'pending', message: 'ok' };
  const DONE = {
    build_id: 'build-1',
    template_id: 'tpl-1',
    status: 'completed',
    phase: 'completed',
    progress_percent: 100,
  };

  it('starts a build from a builder', async () => {
    const { client, http } = testClient([jsonResponse(STARTED)]);
    const result = await client.templates.build(new TemplateBuilder('base').vcpu(2));

    expect(http.last().url).toContain('/v1/agents/template/build');
    expect(http.jsonBody()).toMatchObject({
      name: 'base',
      vcpu_count: 2,
    });
    // Placementless client — the body carries neither dimension; the server
    // resolves the platform default.
    expect(http.jsonBody()).not.toHaveProperty('cloud');
    expect(http.jsonBody()).not.toHaveProperty('region');
    expect(result.templateId).toBe('tpl-1');
  });

  it('accepts an already-serialized request body', async () => {
    const { client, http } = testClient([jsonResponse(STARTED)]);
    await client.templates.build({ name: 'raw', vcpu_count: 1 });
    expect(http.jsonBody()).toEqual({
      name: 'raw',
      vcpu_count: 1,
    });
  });

  it('lets the call override the client cloud and region', async () => {
    const { client, http } = testClient([jsonResponse(STARTED)], {
      cloud: 'gravix',
      region: 'us-central-1',
    });
    await client.templates.build(new TemplateBuilder('base'), {
      cloud: 'gcp',
      region: 'us-central1',
    });
    expect(http.jsonBody()).toMatchObject({ cloud: 'gcp', region: 'us-central1' });
  });

  it('keeps an explicit placement on the payload', async () => {
    const { client, http } = testClient([jsonResponse(STARTED)]);
    await client.templates.build({
      name: 'raw',
      cloud: 'azure',
      region: 'eastus2',
    });
    expect(http.jsonBody()).toMatchObject({ cloud: 'azure', region: 'eastus2' });
  });

  it('forwards cloud and region from buildAndWait to the build request', async () => {
    const { client, http } = testClient([jsonResponse(STARTED), jsonResponse(DONE)]);
    await client.templates.buildAndWait(new TemplateBuilder('base'), {
      pollIntervalMs: 0,
      cloud: 'gcp',
      region: 'us-central1',
    });
    expect(http.jsonBody(0)).toMatchObject({ cloud: 'gcp', region: 'us-central1' });
  });

  it('waits for a build and reports each new phase once', async () => {
    const { client } = testClient([
      jsonResponse(STARTED),
      jsonResponse({ ...DONE, status: 'running', phase: 'building', progress_percent: 10 }),
      jsonResponse({ ...DONE, status: 'running', phase: 'building', progress_percent: 60 }),
      jsonResponse(DONE),
    ]);

    const onPhase = vi.fn();
    const status = await client.templates.buildAndWait(new TemplateBuilder('base'), {
      pollIntervalMs: 0,
      onPhase,
    });

    expect(status.status).toBe('completed');
    expect(onPhase.mock.calls.map(([s]) => s.phase)).toEqual(['building', 'completed']);
  });

  it('raises with the reason the build failed', async () => {
    const { client } = testClient([
      jsonResponse(STARTED),
      jsonResponse({ ...DONE, status: 'failed', phase: 'building', error: 'apt failed' }),
    ]);

    const error = await expectRejection(
      client.templates.buildAndWait(new TemplateBuilder('base'), { pollIntervalMs: 0 }),
      TemplateBuildError,
    );
    expect(error.message).toContain('apt failed');
    expect(error.buildStatus?.phase).toBe('building');
  });

  it('gives up after the timeout and says the build may still be running', async () => {
    const { client } = testClient([
      jsonResponse(STARTED),
      jsonResponse({ ...DONE, status: 'running', phase: 'building' }),
    ]);

    const error = await expectRejection(
      client.templates.buildAndWait(new TemplateBuilder('base'), {
        pollIntervalMs: 0,
        timeoutMs: -1,
      }),
      TemplateBuildTimeoutError,
    );
    expect(error.message).toContain('getBuildStatus');
  });

  it('stops waiting when the caller aborts', async () => {
    const controller = new AbortController();
    const { client } = testClient([
      jsonResponse(STARTED),
      jsonResponse({ ...DONE, status: 'running', phase: 'building' }),
    ]);

    const pending = client.templates.buildAndWait(new TemplateBuilder('base'), {
      pollIntervalMs: 50,
      signal: controller.signal,
    });
    // Let the first poll land before cancelling, so the abort interrupts the
    // wait between polls rather than the request itself.
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();

    await expect(pending).rejects.toBeDefined();
  });

  it('lists runtime templates', async () => {
    const { client, http } = testClient([
      jsonResponse({ templates: [{ id: 'tpl-1', name: 'base', kind: 'sandbox' }], limit: 100 }),
    ]);
    const result = await client.templates.list({ projectId: 'proj-1' });

    expect(http.query().get('kind')).toBe('sandbox');
    expect(http.query().get('project_id')).toBe('proj-1');
    expect(http.query().get('limit')).toBe('100');
    expect(http.query().get('include_inactive')).toBeNull();
    expect(result.templates[0]?.name).toBe('base');
  });

  it('lists unpublished templates when includeInactive is set', async () => {
    // A failed build keeps its name reserved — the flag surfaces the
    // holder so it can be retried or deleted, and the parsed row carries
    // the latest build's status.
    const { client, http } = testClient([
      jsonResponse({
        templates: [
          {
            id: 'tpl-9',
            name: 'mine',
            kind: 'sandbox',
            is_active: false,
            latest_build_id: 'b-9',
            latest_build_status: 'failed',
          },
        ],
        limit: 100,
      }),
    ]);
    const result = await client.templates.list({ includeInactive: true });

    expect(http.query().get('include_inactive')).toBe('true');
    expect(result.templates[0]?.isActive).toBe(false);
    expect(result.templates[0]?.latestBuildId).toBe('b-9');
    expect(result.templates[0]?.latestBuildStatus).toBe('failed');
  });

  it('reads one template', async () => {
    const { client, http } = testClient([
      jsonResponse({
        id: 'tpl-1',
        name: 'base',
        description: 'Base image',
        vcpu_count: 2,
        memory_mb: 2048,
        disk_size_mb: 8192,
        provider: 'gravix',
        region: 'us-central-1',
      }),
    ]);
    const template = await client.templates.get('tpl-1');

    expect(http.last().url).toContain('/v1/agents/template/tpl-1');
    expect(template).toMatchObject({
      id: 'tpl-1',
      memoryMb: 2048,
      visibility: 'private',
      cloud: 'gravix',
    });
  });

  it('reads the stored image behind a template', async () => {
    const { client, http } = testClient([
      jsonResponse({
        template_id: 'tpl-1',
        name: 'base',
        has_snapshot: true,
        vcpu_count: 2,
        memory_mb: 2048,
        guest_agent_version: '1.4.0',
        snapshot_size_bytes: 1024,
      }),
    ]);
    const snapshot = await client.templates.getSnapshot('tpl-1');

    expect(http.last().url).toContain('/template/tpl-1/snapshot');
    expect(snapshot).toMatchObject({
      hasSnapshot: true,
      guestAgentVersion: '1.4.0',
      snapshotSizeBytes: 1024,
    });
  });

  it('deletes a template and confirms it', async () => {
    const { client, http } = testClient([emptyResponse()]);
    expect(await client.templates.delete('tpl-1')).toEqual({ templateId: 'tpl-1', deleted: true });
    expect(http.last().method).toBe('DELETE');
  });

  it('validates identifiers before sending anything', async () => {
    const { client, http } = testClient([jsonResponse({})]);

    await expectRejection(client.templates.get(''), GravixLayerInvalidArgumentError);
    await expectRejection(client.templates.getSnapshot(''), GravixLayerInvalidArgumentError);
    await expectRejection(client.templates.delete(''), GravixLayerInvalidArgumentError);
    await expectRejection(client.templates.getBuildStatus(''), GravixLayerInvalidArgumentError);
    expect(http.requests).toHaveLength(0);
  });
});

describe('snapshots', () => {
  const SNAPSHOT = {
    id: 'snap-1',
    name: 'deps-installed',
    kind: 'hot',
    state: 'ready',
    cloud: 'gravix',
    region: 'us-central-1',
    vcpu_count: 2,
    memory_mb: 2048,
    disk_size_mb: 8192,
    is_active: true,
    source: 'runtime',
    source_runtime_id: RUNTIME_ID,
    size_bytes: 2_147_483_648,
    created_at: '2026-01-01T00:00:00Z',
  };

  it('captures a runtime, defaulting to a filesystem-only snapshot', async () => {
    const { client, http } = testClient([jsonResponse(SNAPSHOT)]);
    await client.snapshots.create(RUNTIME_ID, 'deps-installed');

    expect(http.last().url).toContain('/v1/agents/snapshots');
    expect(http.jsonBody()).toEqual({
      runtime_id: RUNTIME_ID,
      name: 'deps-installed',
      kind: SnapshotKind.Cold,
    });
  });

  it('captures memory too when asked, and parses the result', async () => {
    const { client, http } = testClient([jsonResponse(SNAPSHOT)]);
    const snapshot = await client.snapshots.create(RUNTIME_ID, 'deps-installed', {
      kind: 'hot',
      description: 'after pip install',
    });

    expect(http.jsonBody()).toMatchObject({ kind: 'hot', description: 'after pip install' });
    expect(snapshot).toMatchObject({
      id: 'snap-1',
      kind: 'hot',
      isActive: true,
      sourceRuntimeId: RUNTIME_ID,
      sizeBytes: 2_147_483_648,
    });
  });

  it('checks the runtime id and the name', async () => {
    const { client, http } = testClient([jsonResponse(SNAPSHOT)]);

    await expectRejection(
      client.snapshots.create('not-a-uuid', 'name'),
      GravixLayerInvalidArgumentError,
    );
    await expectRejection(client.snapshots.create(RUNTIME_ID, ''), GravixLayerInvalidArgumentError);
    await expectRejection(
      client.snapshots.create(RUNTIME_ID, 'name', { kind: 'warm' }),
      GravixLayerInvalidArgumentError,
    );
    expect(http.requests).toHaveLength(0);
  });

  it('lists with filters', async () => {
    const { client, http } = testClient([
      jsonResponse({ snapshots: [SNAPSHOT], total: 1, limit: 20, offset: 0 }),
    ]);
    const result = await client.snapshots.list({
      kind: 'hot',
      runtimeId: RUNTIME_ID,
      state: 'ready',
      source: 'runtime',
      projectId: 'proj-1',
    });

    const query = http.query();
    expect(query.get('kind')).toBe('hot');
    expect(query.get('runtime_id')).toBe(RUNTIME_ID);
    expect(query.get('state')).toBe('ready');
    expect(query.get('source')).toBe('runtime');
    expect(query.get('project_id')).toBe('proj-1');
    expect(query.get('limit')).toBe('20');
    expect(result.total).toBe(1);
  });

  it('falls back to counting the page when no total is returned', async () => {
    const { client } = testClient([jsonResponse({ snapshots: [SNAPSHOT] })]);
    expect((await client.snapshots.list()).total).toBe(1);
  });

  it('fetches, activates, and deactivates by name', async () => {
    const { client, http } = testClient([jsonResponse(SNAPSHOT)]);

    await client.snapshots.get('deps-installed');
    expect(http.last().url).toContain('/snapshots/deps-installed');

    await client.snapshots.activate('deps-installed');
    expect(http.last().url).toContain('/snapshots/deps-installed/activate');
    expect(http.last().method).toBe('POST');

    await client.snapshots.deactivate('deps-installed');
    expect(http.last().url).toContain('/snapshots/deps-installed/deactivate');
  });

  it('escapes a name that needs it', async () => {
    const { client, http } = testClient([jsonResponse(SNAPSHOT)]);
    await client.snapshots.get('team/base image');
    expect(http.last().url).toContain('/snapshots/team%2Fbase%20image');
  });

  it('deletes a snapshot and confirms it', async () => {
    const { client, http } = testClient([emptyResponse()]);
    expect(await client.snapshots.delete('snap-1')).toEqual({
      snapshotId: 'snap-1',
      deleted: true,
    });
    expect(http.last().method).toBe('DELETE');
  });

  it('requires a reference for every lookup', async () => {
    const { client, http } = testClient([jsonResponse(SNAPSHOT)]);

    await expectRejection(client.snapshots.get(''), GravixLayerInvalidArgumentError);
    await expectRejection(client.snapshots.activate(''), GravixLayerInvalidArgumentError);
    await expectRejection(client.snapshots.deactivate(''), GravixLayerInvalidArgumentError);
    await expectRejection(client.snapshots.delete(''), GravixLayerInvalidArgumentError);
    expect(http.requests).toHaveLength(0);
  });
});

describe('fork', () => {
  const CHILD_A = {
    runtime_id: 'aaaaaaaa-2222-4333-8444-555555555555',
    status: 'running',
    template: 'base-small',
    cloud: 'gravix',
    region: 'us-central-1',
  };
  const CHILD_B = {
    runtime_id: 'bbbbbbbb-2222-4333-8444-555555555555',
    status: 'running',
    template: 'base-small',
    cloud: 'gravix',
    region: 'us-central-1',
  };
  const FORK_RESP = {
    snapshot_id: 'cccccccc-2222-4333-8444-555555555555',
    snapshot_persisted: false,
    parent_runtime_id: RUNTIME_ID,
    children: [
      { runtime: CHILD_A },
      { error: 'capacity_exhausted', code: 'capacity_exhausted' },
      { runtime: CHILD_B },
    ],
  };

  it('forks a runtime, parsing per-child results', async () => {
    const { client, http } = testClient([jsonResponse(FORK_RESP)]);
    const res = await client.runtime.fork(RUNTIME_ID, { count: 3 });

    expect(http.last().method).toBe('POST');
    expect(http.last().url).toContain(`/v1/agents/runtime/${RUNTIME_ID}/fork`);
    expect(http.jsonBody()).toEqual({ count: 3 });
    expect(res.snapshotId).toBe(FORK_RESP.snapshot_id);
    expect(res.snapshotPersisted).toBe(false);
    expect(res.parentRuntimeId).toBe(RUNTIME_ID);
    expect(res.children).toHaveLength(3);
    expect(forkRuntimes(res).map((r) => r.runtimeId)).toEqual([
      CHILD_A.runtime_id,
      CHILD_B.runtime_id,
    ]);
    expect(forkErrors(res)).toEqual([{ error: 'capacity_exhausted', code: 'capacity_exhausted' }]);
  });

  it('sends the full runtime-fork option set', async () => {
    const { client, http } = testClient([jsonResponse(FORK_RESP)]);
    await client.runtime.fork(RUNTIME_ID, {
      count: 5,
      timeout: 600,
      persistSnapshot: true,
      name: 'kept-ckpt',
      envVars: { A: 'b' },
      metadata: { k: 1 },
    });
    expect(http.jsonBody()).toEqual({
      count: 5,
      timeout_seconds: 600,
      persist_snapshot: true,
      name: 'kept-ckpt',
      env_vars: { A: 'b' },
      metadata: { k: 1 },
    });
  });

  it('defaults to a single child and validates the runtime id', async () => {
    const { client, http } = testClient([jsonResponse(FORK_RESP)]);
    await client.runtime.fork(RUNTIME_ID);
    expect(http.jsonBody()).toEqual({ count: 1 });
    await expectRejection(client.runtime.fork('not-a-uuid'), GravixLayerInvalidArgumentError);
  });

  it('forks from a bound runtime handle', async () => {
    const { client, http } = testClient([jsonResponse(runtimePayload()), jsonResponse(FORK_RESP)]);
    const runtime = await client.runtime.create();
    const res = await runtime.fork({ count: 2 });
    expect(http.last().url).toContain(`/runtime/${RUNTIME_ID}/fork`);
    expect(http.jsonBody()).toEqual({ count: 2 });
    expect(forkRuntimes(res)).toHaveLength(2);
  });

  it('forks a snapshot without a parent', async () => {
    const resp = { ...FORK_RESP, parent_runtime_id: undefined };
    const { client, http } = testClient([jsonResponse(resp)]);
    const res = await client.snapshots.fork('ckpt-1', {
      count: 10,
      timeout: 300,
      envVars: { X: '1' },
    });
    expect(http.last().url).toContain('/v1/agents/snapshots/ckpt-1/fork');
    expect(http.jsonBody()).toEqual({
      count: 10,
      timeout_seconds: 300,
      env_vars: { X: '1' },
    });
    expect(res.parentRuntimeId).toBeUndefined();
    expect(forkRuntimes(res)).toHaveLength(2);
    expect(forkErrors(res)).toHaveLength(1);
  });

  it('requires a snapshot reference', async () => {
    const { client, http } = testClient([]);
    await expectRejection(client.snapshots.fork(''), GravixLayerInvalidArgumentError);
    expect(http.requests).toHaveLength(0);
  });
});
