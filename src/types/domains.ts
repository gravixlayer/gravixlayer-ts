/**
 * Custom domain types.
 *
 * A tenant proves ownership of a domain with a TXT record, then attaches
 * hostnames at or under it to a public web service or an agent endpoint.
 * Every object that carries DNS instructions exposes them as typed records —
 * they exist to be configured by the tenant.
 */

import { asRecord, bool, optBool, optNum, optStr, str, strArray } from '../core/parse.js';

/** Verification lifecycle states. */
export const DomainState = {
  /** Challenge created; TXT record not yet seen. */
  Pending: 'pending',
  /** Ownership proven. */
  Verified: 'verified',
  /** Verification lapsed after repeated absence — existing routes keep serving. */
  Lapsed: 'lapsed',
} as const;

export type DomainState = (typeof DomainState)[keyof typeof DomainState];

/** Route lifecycle states. */
export const RouteState = {
  /** Being provisioned; not yet serving. */
  Attaching: 'attaching',
  /** Waiting for the tenant's CNAME to appear. */
  PendingDns: 'pending_dns',
  /** Serving with an active certificate. */
  Active: 'active',
  /** Target ended; the hostname keeps its certificate and can be re-pointed. */
  Unbound: 'unbound',
  /** Provisioning failed; `lastError` carries the machine-readable cause. */
  Error: 'error',
  /** Being torn down. */
  Detaching: 'detaching',
  /** Disabled by the platform. */
  Disabled: 'disabled',
} as const;

export type RouteState = (typeof RouteState)[keyof typeof RouteState];

/** One DNS record the tenant must configure. */
export interface DnsRecord {
  /** Record type — `txt` for verification, `cname` for routing. */
  readonly type: string;
  /** Fully-qualified record name. */
  readonly name: string;
  /** Record value. */
  readonly value: string;
}

/** A domain ownership verification challenge and its state. */
export interface DomainVerification {
  readonly id: string;
  readonly domain: string;
  readonly state: string;
  /** The exact TXT record proving ownership. */
  readonly verification: DnsRecord;
  readonly verifiedAt?: string;
  readonly lastCheckedAt?: string;
  readonly lastSeenAt?: string;
  readonly createdAt?: string;
}

/** Outcome of a verification attempt. */
export interface VerifyResult {
  /** Whether ownership is now proven. */
  readonly completed: boolean;
  /** The verification object after the attempt. */
  readonly domain: DomainVerification;
  /**
   * Exact TXT records seen at the challenge name when verification did not
   * complete — everything needed to debug DNS without contacting support.
   */
  readonly recordsSeen: readonly string[];
  /**
   * The ownership check itself could not complete — a transient failure,
   * never evidence about the records. When true, retry rather than
   * changing DNS: `recordsSeen` is empty because nothing was read.
   */
  readonly checkError?: boolean;
}

/** What a custom hostname serves. */
export interface RouteTarget {
  /** `web_service` or `agent_endpoint`. */
  readonly kind: string;
  /** Runtime hosting the web service, when bound. */
  readonly runtimeId?: string;
  /** Port the service listens on, when bound. */
  readonly port?: number;
  /** Agent endpoint identifier, when bound. */
  readonly agentId?: string;
}

/** A custom hostname attached to a target, with its DNS instructions. */
export interface DomainRoute {
  readonly id: string;
  readonly hostname: string;
  readonly state: string;
  readonly target: RouteTarget;
  readonly region: string;
  /** The CNAME record that brings the hostname live. */
  readonly dns: DnsRecord;
  readonly createdAt?: string;
  /** Machine-readable cause when `state` is `error`. */
  readonly lastError?: string;
}

function parseDnsRecord(value: unknown): DnsRecord {
  const r = asRecord(value);
  return { type: str(r, 'type'), name: str(r, 'name'), value: str(r, 'value') };
}

/** Parse a verification object from the API. */
export function parseDomainVerification(value: unknown): DomainVerification {
  const r = asRecord(value);
  return {
    id: str(r, 'id'),
    domain: str(r, 'domain'),
    state: str(r, 'state'),
    verification: parseDnsRecord(r['verification']),
    verifiedAt: optStr(r, 'verified_at'),
    lastCheckedAt: optStr(r, 'last_checked_at'),
    lastSeenAt: optStr(r, 'last_seen_at'),
    createdAt: optStr(r, 'created_at'),
  };
}

/** Parse a verification attempt result from the API. */
export function parseVerifyResult(value: unknown): VerifyResult {
  const r = asRecord(value);
  return {
    completed: bool(r, 'completed'),
    domain: parseDomainVerification(value),
    recordsSeen: strArray(r, 'records_seen'),
    checkError: optBool(r, 'check_error'),
  };
}

/** Parse a route object from the API. */
export function parseDomainRoute(value: unknown): DomainRoute {
  const r = asRecord(value);
  const t = asRecord(r['target']);
  return {
    id: str(r, 'id'),
    hostname: str(r, 'hostname'),
    state: str(r, 'state'),
    target: {
      kind: str(t, 'kind'),
      runtimeId: optStr(t, 'runtime_id'),
      port: optNum(t, 'port'),
      agentId: optStr(t, 'agent_id'),
    },
    region: str(r, 'region'),
    dns: parseDnsRecord(r['dns']),
    createdAt: optStr(r, 'created_at'),
    lastError: optStr(r, 'last_error'),
  };
}
