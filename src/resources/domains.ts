/**
 * Custom domains: serve a runtime's web service or an agent endpoint on a
 * hostname the tenant owns.
 *
 * Ownership is proven once per domain with a TXT record; any hostname at or
 * under a verified domain can then be attached. Each route carries the CNAME
 * instructions that bring it live — configure the record, then call refresh.
 */

import { GravixLayerInvalidArgumentError } from '../core/errors.js';
import { asRecord, parseList } from '../core/parse.js';
import type { RequestOptions } from '../core/transport.js';
import { pathSegment, SERVICES } from '../core/url.js';
import { assertNonEmpty } from '../core/validate.js';
import {
  parseDomainRoute,
  parseDomainVerification,
  parseVerifyResult,
  type DomainRoute,
  type DomainVerification,
  type VerifyResult,
} from '../types/domains.js';
import { APIResource } from './resource.js';

/** Target of an attach or re-point: exactly one variant. */
export type RouteTargetInput =
  | {
      /** Runtime hosting the web service. */
      readonly runtimeId: string;
      /** Port the service listens on. */
      readonly port: number;
      readonly agentId?: never;
    }
  | {
      readonly runtimeId?: never;
      readonly port?: never;
      /** Agent endpoint identifier. */
      readonly agentId: string;
    };

/** Options common to writes, which may be scoped to a project. */
export interface DomainTargetOptions extends RequestOptions {
  /** Project to scope the operation to. Defaults to the caller's default. */
  projectId?: string;
}

function targetBody(target: RouteTargetInput): Record<string, unknown> {
  if (target.runtimeId !== undefined) {
    assertNonEmpty(target.runtimeId, 'target.runtimeId');
    if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
      throw new GravixLayerInvalidArgumentError(
        `target.port must be an integer between 1 and 65535. Received ${target.port}.`,
      );
    }
    return { runtime_id: target.runtimeId, port: target.port };
  }
  if (target.agentId !== undefined) {
    assertNonEmpty(target.agentId, 'target.agentId');
    return { agent_id: target.agentId };
  }
  throw new GravixLayerInvalidArgumentError(
    'Exactly one target is required: runtimeId+port for a web service, or agentId for an agent endpoint.',
  );
}

function requestOptions(options: RequestOptions): RequestOptions {
  const out: RequestOptions = {};
  if (options.signal) out.signal = options.signal;
  if (options.requestTimeoutMs !== undefined) out.requestTimeoutMs = options.requestTimeoutMs;
  if (options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options.headers) out.headers = options.headers;
  return out;
}

/** Verify domains and manage the routes that serve them. */
export class Domains extends APIResource {
  /**
   * Create a verification challenge for a domain.
   *
   * The returned object carries the exact TXT record to configure:
   * `verification.name` and `verification.value`.
   *
   * @example
   * ```ts
   * const challenge = await client.domains.create('example.com');
   * // configure TXT challenge.verification.name = challenge.verification.value
   * ```
   */
  async create(domain: string, options: RequestOptions = {}): Promise<DomainVerification> {
    assertNonEmpty(domain, 'domain');
    const created = await this.http.request({
      method: 'POST',
      path: '',
      service: SERVICES.domains,
      body: { domain: domain.trim() },
      options: requestOptions(options),
    });
    return parseDomainVerification(created);
  }

  /** List the caller's domains and their verification state. */
  async list(options: RequestOptions = {}): Promise<DomainVerification[]> {
    const res = asRecord(
      await this.http.request({
        method: 'GET',
        path: '',
        service: SERVICES.domains,
        options: requestOptions(options),
      }),
    );
    return parseList(res, 'domains', parseDomainVerification);
  }

  /** Verification detail including the DNS instructions. */
  async get(verificationId: string, options: RequestOptions = {}): Promise<DomainVerification> {
    assertNonEmpty(verificationId, 'verificationId');
    const res = await this.http.request({
      method: 'GET',
      path: `/${pathSegment(verificationId, 'verificationId')}`,
      service: SERVICES.domains,
      options: requestOptions(options),
    });
    return parseDomainVerification(res);
  }

  /**
   * Complete or refresh verification.
   *
   * When verification does not complete, `recordsSeen` carries the exact
   * TXT records found at the challenge name — everything needed to debug
   * DNS propagation without contacting support.
   */
  async verify(verificationId: string, options: RequestOptions = {}): Promise<VerifyResult> {
    assertNonEmpty(verificationId, 'verificationId');
    const res = await this.http.request({
      method: 'POST',
      path: `/${pathSegment(verificationId, 'verificationId')}/verify`,
      service: SERVICES.domains,
      options: requestOptions(options),
    });
    return parseVerifyResult(res);
  }

  /**
   * Withdraw a verification. Existing routes keep serving — ownership,
   * once proven and attached, is not hostage to the challenge row — but no
   * new attaches are admitted until ownership is proven again.
   */
  async delete(verificationId: string, options: RequestOptions = {}): Promise<void> {
    assertNonEmpty(verificationId, 'verificationId');
    await this.http.request({
      method: 'DELETE',
      path: `/${pathSegment(verificationId, 'verificationId')}`,
      service: SERVICES.domains,
      options: requestOptions(options),
    });
  }

  /**
   * Attach a hostname to a public web service (`runtimeId` + `port`) or an
   * agent endpoint (`agentId`).
   *
   * The hostname must be the verified domain itself or beneath it. The
   * returned route carries its CNAME instructions in `dns`.
   *
   * @example
   * ```ts
   * const route = await client.domains.attach('app.example.com', {
   *   runtimeId: sandbox.runtimeId,
   *   port: 8080,
   * });
   * // configure CNAME route.dns.name → route.dns.value, then:
   * await client.domains.refresh(route.id);
   * ```
   */
  async attach(
    hostname: string,
    target: RouteTargetInput,
    options: DomainTargetOptions = {},
  ): Promise<DomainRoute> {
    assertNonEmpty(hostname, 'hostname');
    const body: Record<string, unknown> = { hostname: hostname.trim(), ...targetBody(target) };
    if (options.projectId !== undefined) body['project_id'] = options.projectId;
    const created = await this.http.request({
      method: 'POST',
      path: '/routes',
      service: SERVICES.domains,
      body,
      options: requestOptions(options),
    });
    return parseDomainRoute(created);
  }

  /** List the caller's routes with DNS and certificate state. */
  async listRoutes(options: RequestOptions = {}): Promise<DomainRoute[]> {
    const res = asRecord(
      await this.http.request({
        method: 'GET',
        path: '/routes',
        service: SERVICES.domains,
        options: requestOptions(options),
      }),
    );
    return parseList(res, 'routes', parseDomainRoute);
  }

  /** Route detail including DNS instructions and any last error. */
  async getRoute(routeId: string, options: RequestOptions = {}): Promise<DomainRoute> {
    assertNonEmpty(routeId, 'routeId');
    const res = await this.http.request({
      method: 'GET',
      path: `/routes/${pathSegment(routeId, 'routeId')}`,
      service: SERVICES.domains,
      options: requestOptions(options),
    });
    return parseDomainRoute(res);
  }

  /**
   * Re-point a route at a new target — the way an `unbound` route (its
   * runtime ended) is revived without touching DNS.
   */
  async repoint(
    routeId: string,
    target: RouteTargetInput,
    options: DomainTargetOptions = {},
  ): Promise<DomainRoute> {
    assertNonEmpty(routeId, 'routeId');
    const body: Record<string, unknown> = { ...targetBody(target) };
    if (options.projectId !== undefined) body['project_id'] = options.projectId;
    const res = await this.http.request({
      method: 'PATCH',
      path: `/routes/${pathSegment(routeId, 'routeId')}`,
      service: SERVICES.domains,
      body,
      options: requestOptions(options),
    });
    return parseDomainRoute(res);
  }

  /**
   * Detach a route: the hostname stops serving and its certificate is torn
   * down. Idempotent.
   */
  async detach(routeId: string, options: RequestOptions = {}): Promise<void> {
    assertNonEmpty(routeId, 'routeId');
    await this.http.request({
      method: 'DELETE',
      path: `/routes/${pathSegment(routeId, 'routeId')}`,
      service: SERVICES.domains,
      options: requestOptions(options),
    });
  }

  /**
   * Confirm DNS is configured and nudge certificate validation — the call
   * that takes a route from `pending_dns` toward `active` once the CNAME is
   * live.
   */
  async refresh(routeId: string, options: RequestOptions = {}): Promise<DomainRoute> {
    assertNonEmpty(routeId, 'routeId');
    const res = await this.http.request({
      method: 'POST',
      path: `/routes/${pathSegment(routeId, 'routeId')}/refresh`,
      service: SERVICES.domains,
      options: requestOptions(options),
    });
    return parseDomainRoute(res);
  }
}
