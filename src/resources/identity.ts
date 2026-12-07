/**
 * Secret providers.
 *
 * A provider is a named bundle of key/value secrets. Attaching one to a
 * runtime injects its secrets into the guest environment at execution time,
 * which keeps credentials out of your code and out of template images.
 *
 * Values are write-only: they go up, and everything that comes back is masked.
 */

import { GravixLayerInvalidArgumentError } from '../core/errors.js';
import { asRecord, bool, parseList } from '../core/parse.js';
import type { RequestOptions } from '../core/transport.js';
import {
  buildListEndpoint,
  pathSegment,
  SERVICES,
  withQuery,
  type QueryValue,
} from '../core/url.js';
import { assertNonEmpty, assertRuntimeId } from '../core/validate.js';
import type { SuccessResponse } from '../types/network-policies.js';
import {
  parseIdentityAPIKey,
  parseSecretInfo,
  parseSecretProvider,
  type IdentityAPIKeyList,
  type SecretInfo,
  type SecretList,
  type SecretProvider,
  type SecretProviderList,
} from '../types/secret-providers.js';
import { APIResource, type ClientContext } from './resource.js';

/** Default authentication kind for a provider. */
const DEFAULT_PROVIDER_TYPE = 'api_key';

/** A key/value pair to store on a provider. */
export interface SecretInput {
  /** Environment variable name the secret is exposed as. */
  key: string;
  /** Secret value. Sent once and never returned. */
  value: string;
  /**
   * Origins the value may be filled on in a browser — e.g.
   * `"https://app.example.com"`, `"*.example.com"`, `"example.com"`. A
   * `secret_ref` fill refuses to type on any other origin.
   */
  allowedOrigins?: readonly string[];
}

/** Options common to every write, which may be scoped to a project. */
export interface ProjectScopedOptions extends RequestOptions {
  /** Project to scope the operation to. Defaults to the account's default. */
  projectId?: string;
}

/** Options for {@link SecretProviders.create}. */
export interface CreateProviderOptions extends ProjectScopedOptions {
  /** Authentication kind. Defaults to `api_key`. */
  providerType?: string;
  /** Secrets to store on the new provider. */
  secrets?: readonly SecretInput[];
}

/** Options for {@link SecretProviders.list}. */
export interface ListProvidersOptions extends ProjectScopedOptions {
  /** Maximum number of providers to return. Defaults to 100. */
  limit?: number;
  /** Number of providers to skip. Defaults to 0. */
  offset?: number;
  /** Filter by name. */
  search?: string;
}

/** Options for listing the redacted API keys of a provider or project. */
export interface ListAPIKeysOptions extends ProjectScopedOptions {
  /** The provider whose keys are listed. Takes precedence over `projectId`. */
  providerId?: string;
  /** Include revoked keys in the listing. Defaults to false. */
  includeRevoked?: boolean;
  /** Maximum number of keys to return. Server default 20, maximum 100. */
  limit?: number;
  /** Number of keys to skip. Defaults to 0. */
  offset?: number;
}

/** Options for {@link SecretProviders.update}. */
export interface UpdateProviderOptions extends ProjectScopedOptions {
  /** New display name. */
  name?: string;
  /** New authentication kind. */
  providerType?: string;
  /** Whether the provider's secrets are injected. */
  isActive?: boolean;
}

/** Options for {@link SecretProviders.updateSecret}. */
export interface UpdateSecretOptions extends ProjectScopedOptions {
  /** New environment variable name. */
  key?: string;
  /** New value, which replaces the old one. */
  value?: string;
  /** Replaces the secret's origin binding for browser fills. */
  allowedOrigins?: readonly string[];
}

/** Strip operation-specific fields, leaving only per-request transport options. */
function requestOptions(options: RequestOptions): RequestOptions {
  const out: RequestOptions = {};
  if (options.signal) out.signal = options.signal;
  if (options.requestTimeoutMs !== undefined) out.requestTimeoutMs = options.requestTimeoutMs;
  if (options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options.headers) out.headers = options.headers;
  return out;
}

/** Append the project scope when one was given. */
function scoped(path: string, projectId: string | undefined): string {
  const params: Record<string, QueryValue> = {};
  if (projectId) params['project_id'] = projectId;
  return withQuery(path, params);
}

/** Create and manage secret providers. */
export class SecretProviders extends APIResource {
  /**
   * Create a provider, optionally with its secrets in the same call.
   *
   * @example
   * ```ts
   * const provider = await client.identity.providers.create('Model API', {
   *   secrets: [{ key: 'MODEL_API_KEY', value: process.env.MODEL_API_KEY! }],
   * });
   * ```
   */
  async create(name: string, options: CreateProviderOptions = {}): Promise<SecretProvider> {
    assertNonEmpty(name, 'name');

    const body: Record<string, unknown> = {
      name,
      provider_type: options.providerType ?? DEFAULT_PROVIDER_TYPE,
    };
    if (options.secrets?.length) {
      body['secrets'] = options.secrets.map((secret) => ({
        key: assertNonEmpty(secret.key, 'secret.key'),
        value: secret.value,
        ...(secret.allowedOrigins ? { allowed_origins: secret.allowedOrigins } : {}),
      }));
    }

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: scoped('providers', options.projectId),
        service: SERVICES.identity,
        body,
        options: requestOptions(options),
      }),
    );
    return parseSecretProvider(asRecord(data['provider']));
  }

  /** List providers. Secret values are always masked. */
  async list(options: ListProvidersOptions = {}): Promise<SecretProviderList> {
    const extra: Record<string, QueryValue> = {};
    if (options.projectId) extra['project_id'] = options.projectId;
    if (options.search) extra['search'] = options.search;

    const data = asRecord(
      await this.http.request({
        method: 'GET',
        path: buildListEndpoint('providers', {
          limit: options.limit ?? 100,
          offset: options.offset ?? 0,
          extra,
        }),
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );

    const providers = parseList(data, 'providers', parseSecretProvider);
    return { providers, total: Number(data['total'] ?? providers.length) };
  }

  /** List the account's providers of one type — `oauth2`, `oidc`, or `api_key`. */
  async listByType(
    providerType: string,
    options: ListProvidersOptions = {},
  ): Promise<SecretProviderList> {
    assertNonEmpty(providerType, 'providerType');
    const type = pathSegment(providerType, 'providerType');

    const data = asRecord(
      await this.http.request({
        method: 'GET',
        path: buildListEndpoint(`providers/by-type/${type}`, {
          limit: options.limit ?? 100,
          offset: options.offset ?? 0,
        }),
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );

    const providers = parseList(data, 'providers', parseSecretProvider);
    return { providers, total: Number(data['total'] ?? providers.length) };
  }

  /**
   * List the redacted API-key credentials stored in a provider or project.
   *
   * Key material is never returned — the listing carries metadata, usage
   * counters, and revocation state. Exactly one of `providerId` or
   * `projectId` is required; `providerId` wins when both are set.
   */
  async listAPIKeys(options: ListAPIKeysOptions): Promise<IdentityAPIKeyList> {
    if (!options.providerId && !options.projectId) {
      throw new GravixLayerInvalidArgumentError('`providerId` or `projectId` is required.');
    }

    const data = asRecord(
      await this.http.request({
        method: 'GET',
        path: withQuery('api-keys', {
          provider_id: options.providerId,
          project_id: options.projectId,
          include_revoked: options.includeRevoked ? 'true' : undefined,
          limit: options.limit,
          offset: options.offset,
        }),
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );

    return {
      apiKeys: parseList(data, 'api_keys', parseIdentityAPIKey),
      total: Number(data['total'] ?? 0),
      limit: Number(data['limit'] ?? 0),
      offset: Number(data['offset'] ?? 0),
    };
  }

  /** Fetch one provider, including its masked secrets. */
  async get(providerId: string, options: RequestOptions = {}): Promise<SecretProvider> {
    const provider = pathSegment(providerId, 'providerId');

    const data = asRecord(
      await this.http.request({
        method: 'GET',
        path: `providers/${provider}`,
        service: SERVICES.identity,
        options,
      }),
    );
    return parseSecretProvider(asRecord(data['provider']));
  }

  /** Rename a provider, change its type, or enable and disable it. */
  async update(providerId: string, options: UpdateProviderOptions = {}): Promise<SecretProvider> {
    const provider = pathSegment(providerId, 'providerId');

    const body: Record<string, unknown> = {};
    if (options.name !== undefined) body['name'] = options.name;
    if (options.providerType !== undefined) body['provider_type'] = options.providerType;
    if (options.isActive !== undefined) body['is_active'] = options.isActive;

    const data = asRecord(
      await this.http.request({
        method: 'PATCH',
        path: scoped(`providers/${provider}`, options.projectId),
        service: SERVICES.identity,
        body,
        options: requestOptions(options),
      }),
    );
    return parseSecretProvider(asRecord(data['provider']));
  }

  /** Delete a provider and detach it from every runtime using it. */
  async delete(providerId: string, options: ProjectScopedOptions = {}): Promise<SuccessResponse> {
    const provider = pathSegment(providerId, 'providerId');

    const data = asRecord(
      await this.http.request({
        method: 'DELETE',
        path: scoped(`providers/${provider}`, options.projectId),
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );
    return { success: bool(data, 'success', true) };
  }

  /** Add a secret, replacing any existing secret with the same key. */
  async addSecret(
    providerId: string,
    key: string,
    value: string,
    options: ProjectScopedOptions & { allowedOrigins?: readonly string[] } = {},
  ): Promise<SecretInfo> {
    const provider = pathSegment(providerId, 'providerId');
    assertNonEmpty(key, 'key');

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: scoped(`providers/${provider}/secrets`, options.projectId),
        service: SERVICES.identity,
        body: {
          key,
          value,
          ...(options.allowedOrigins ? { allowed_origins: options.allowedOrigins } : {}),
        },
        options: requestOptions(options),
      }),
    );
    return parseSecretInfo(asRecord(data['secret']));
  }

  /** List a provider's secrets. Values are masked. */
  async listSecrets(providerId: string, options: RequestOptions = {}): Promise<SecretList> {
    const provider = pathSegment(providerId, 'providerId');

    const data = asRecord(
      await this.http.request({
        method: 'GET',
        path: `providers/${provider}/secrets`,
        service: SERVICES.identity,
        options,
      }),
    );
    return { secrets: parseList(data, 'secrets', parseSecretInfo) };
  }

  /** Rename a secret, replace its value, or both. */
  async updateSecret(
    providerId: string,
    secretId: string,
    options: UpdateSecretOptions = {},
  ): Promise<SecretInfo> {
    const provider = pathSegment(providerId, 'providerId');
    const secret = pathSegment(secretId, 'secretId');

    const body: Record<string, unknown> = {};
    if (options.key !== undefined) body['key'] = options.key;
    if (options.value !== undefined) body['value'] = options.value;
    if (options.allowedOrigins !== undefined) body['allowed_origins'] = options.allowedOrigins;

    const data = asRecord(
      await this.http.request({
        method: 'PATCH',
        path: scoped(`providers/${provider}/secrets/${secret}`, options.projectId),
        service: SERVICES.identity,
        body,
        options: requestOptions(options),
      }),
    );
    return parseSecretInfo(asRecord(data['secret']));
  }

  /** Delete one secret from a provider. */
  async deleteSecret(
    providerId: string,
    secretId: string,
    options: ProjectScopedOptions = {},
  ): Promise<SuccessResponse> {
    const provider = pathSegment(providerId, 'providerId');
    const secret = pathSegment(secretId, 'secretId');

    const data = asRecord(
      await this.http.request({
        method: 'DELETE',
        path: scoped(`providers/${provider}/secrets/${secret}`, options.projectId),
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );
    return { success: bool(data, 'success', true) };
  }

  /**
   * Attach a provider to a runtime.
   *
   * Secrets appear in the environment of the next execution. To have them
   * present from the first instruction, pass `providers` to
   * `client.runtime.create()` instead.
   */
  async attach(
    providerId: string,
    runtimeId: string,
    options: ProjectScopedOptions = {},
  ): Promise<SuccessResponse> {
    const provider = pathSegment(providerId, 'providerId');
    assertRuntimeId(runtimeId);

    const data = asRecord(
      await this.http.request({
        method: 'POST',
        path: scoped(`providers/${provider}/attach`, options.projectId),
        service: SERVICES.identity,
        body: { runtime_id: runtimeId },
        options: requestOptions(options),
      }),
    );
    return { success: bool(data, 'success', true) };
  }

  /** Detach a provider from a runtime. */
  async detach(
    providerId: string,
    runtimeId: string,
    options: ProjectScopedOptions = {},
  ): Promise<SuccessResponse> {
    const provider = pathSegment(providerId, 'providerId');
    assertRuntimeId(runtimeId);

    const data = asRecord(
      await this.http.request({
        method: 'DELETE',
        path: scoped(`providers/${provider}/attach/${runtimeId}`, options.projectId),
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );
    return { success: bool(data, 'success', true) };
  }

  /** List the providers currently attached to a runtime. */
  async listForRuntime(
    runtimeId: string,
    options: RequestOptions = {},
  ): Promise<SecretProviderList> {
    assertRuntimeId(runtimeId);

    const data = asRecord(
      await this.http.request({
        method: 'GET',
        path: `runtimes/${runtimeId}/providers`,
        service: SERVICES.identity,
        options,
      }),
    );

    const providers = parseList(data, 'providers', parseSecretProvider);
    return { providers, total: providers.length };
  }
}

/**
 * The identity namespace.
 *
 * Reached through `client.identity`, with providers under
 * `client.identity.providers`.
 */
/** Options for {@link Collections.create}. */
export interface CreateCollectionOptions extends ProjectScopedOptions {
  /** Origins every collected value is bound to — the fill refuses elsewhere. */
  allowedOrigins?: readonly string[];
  /** Runtime the created provider attaches to on fulfillment. */
  runtimeId?: string;
  /** Link time-to-live in milliseconds. Defaults to 900000 (15 minutes). */
  ttlMs?: number;
}

/**
 * Credential-collection sessions — the human-onboarding half of the vault.
 *
 * When an agent hits a login wall, mint a one-time link and hand it to the
 * person who owns the account. They type credentials into the hosted form;
 * the values land in a provider without ever crossing the agent's context,
 * and the link consumes itself on use.
 *
 * @example
 * ```ts
 * const link = await client.identity.collections.create('acme-portal', {
 *   keys: ['username', 'password', 'totp_seed'],
 *   allowedOrigins: ['https://portal.acme.com'],
 * });
 * // link.token exists exactly once — hand it to the human.
 * ```
 */
export class Collections extends APIResource {
  /** Mint a one-time collection link. */
  async create(
    name: string,
    options: CreateCollectionOptions & { keys: readonly string[] },
  ): Promise<Record<string, unknown>> {
    assertNonEmpty(name, 'name');
    if (!options.keys?.length) {
      throw new GravixLayerInvalidArgumentError('keys must name at least one credential field');
    }
    const body: Record<string, unknown> = { name, keys: options.keys };
    if (options.allowedOrigins) body['allowed_origins'] = options.allowedOrigins;
    if (options.runtimeId) body['runtime_id'] = options.runtimeId;
    if (options.ttlMs) body['ttl_ms'] = options.ttlMs;
    if (options.projectId) body['project_id'] = options.projectId;
    return asRecord(
      await this.http.request({
        method: 'POST',
        path: 'collections',
        service: SERVICES.identity,
        body,
        options: requestOptions(options),
      }),
    );
  }

  /** List collection sessions — metadata only, never tokens. */
  async list(options: ProjectScopedOptions = {}): Promise<Record<string, unknown>> {
    return asRecord(
      await this.http.request({
        method: 'GET',
        path: 'collections',
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );
  }

  /** Get one collection session's status. */
  async get(id: string, options: ProjectScopedOptions = {}): Promise<Record<string, unknown>> {
    assertNonEmpty(id, 'id');
    return asRecord(
      await this.http.request({
        method: 'GET',
        path: `collections/${pathSegment(id, 'id')}`,
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    );
  }

  /** Revoke a pending collection link. */
  async revoke(id: string, options: ProjectScopedOptions = {}): Promise<SuccessResponse> {
    assertNonEmpty(id, 'id');
    return asRecord(
      await this.http.request({
        method: 'DELETE',
        path: `collections/${pathSegment(id, 'id')}`,
        service: SERVICES.identity,
        options: requestOptions(options),
      }),
    ) as unknown as SuccessResponse;
  }
}

export class Identity {
  /** Secret providers. */
  readonly providers: SecretProviders;
  /** Credential-collection sessions. */
  readonly collections: Collections;

  constructor(context: ClientContext) {
    this.providers = new SecretProviders(context);
    this.collections = new Collections(context);
  }
}
