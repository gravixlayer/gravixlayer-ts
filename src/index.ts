/**
 * GravixLayer TypeScript SDK.
 *
 * ```ts
 * import { GravixLayer } from 'gravixlayer';
 *
 * const client = new GravixLayer();
 * const sandbox = await client.runtime.create();
 *
 * const result = await sandbox.runCode('print("hello")');
 * console.log(result.stdout);
 *
 * await sandbox.kill();
 * ```
 */

export { GravixLayer, type ClientOptions } from './client.js';
export {
  AnthropicComputerDriver,
  OpenAIComputerDriver,
  captureSize,
  DEFAULT_CAPTURE_WIDTH,
  type DriverDisplay,
  type DriverResult,
} from './computer-use/drivers.js';
export { VERSION } from './version.js';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export {
  GravixLayerAbortError,
  GravixLayerAuthenticationError,
  GravixLayerBadRequestError,
  GravixLayerConnectionError,
  GravixLayerError,
  GravixLayerInvalidArgumentError,
  GravixLayerRateLimitError,
  GravixLayerServerError,
  GravixLayerTimeoutError,
  type GravixLayerErrorContext,
} from './core/errors.js';

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export type { FetchLike, RequestOptions } from './core/transport.js';
export type { BinaryLike } from './core/binary.js';
export type { FileMode } from './core/uploads.js';
export type { TarEntry } from './core/tar.js';

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

export {
  enableTelemetry,
  runtimeSpan,
  telemetryEnabled,
  trace,
  traced,
  type TraceOptions,
} from './core/telemetry.js';

// ---------------------------------------------------------------------------
// Runtimes
// ---------------------------------------------------------------------------

export {
  Runtimes,
  RuntimeTemplates,
  type CodeCallbacks,
  type CodeStreamEvent,
  type CommandCallbacks,
  type CommandFollowOptions,
  type CommandStreamEvent,
  type CreateContextOptions,
  type CreateRuntimeOptions,
  type ForkRuntimeOptions,
  type ListRuntimesOptions,
  type RunCodeOptions,
  type RunCommandOptions,
  CommandHandle,
  RuntimeCommands,
} from './resources/runtimes/runtimes.js';

export {
  BoundBrowser,
  BoundDesktop,
  BoundFile,
  BoundGit,
  BoundPty,
  Runtime,
} from './resources/runtimes/runtime.js';

export {
  RuntimeBrowser,
  type ActionOptions,
  type ActionResult,
  type BrowserContext,
  type BrowserDownload,
  type BrowserEvent,
  type BrowserInfo,
  type BrowserOpenOptions,
  type BrowserScreenshotOptions,
  type BrowserSnapshot,
  type BrowserTargetInfo,
  type ElementTarget,
  type NavigateOptions,
  type SnapshotElement,
} from './resources/runtimes/browser.js';

export {
  RuntimeDesktop,
  type DesktopComponent,
  type DesktopLogs,
  type DesktopLogsOptions,
  type DesktopStatus,
} from './resources/runtimes/desktop.js';

export {
  RuntimeDisplay,
  type A11yActionOptions,
  type A11yActionResult,
  type A11yElement,
  type A11yFindOptions,
  type A11ySnapshot,
  type A11ySnapshotOptions,
  type ActOptions,
  type ActResult,
  type ClickOptions,
  type DisplayAction,
  type DisplayApp,
  type DisplayEnableOptions,
  type DisplayInfo,
  type DisplayRecording,
  type DisplayScreenshot,
  type DisplayScreenshotOptions,
  type DisplayStatus,
  type DisplayWindow,
  type DragOptions,
  type LaunchResult,
  type MouseButton,
  type PointerOptions,
  type PointerPosition,
  type RecordStartOptions,
  type TypeOptions,
  type WindowOp,
} from './resources/runtimes/display.js';

export {
  DEFAULT_WORKING_DIR,
  RuntimeFile,
  type ChownOptions,
  type CopyOptions,
  type CreateDirectoryOptions,
  type DeleteOptions,
  type DownloadOptions,
  type FindOptions,
  type MoveOptions,
  type ReadOptions,
  type ReplaceOptions,
  type UploadOptions,
  type WatchOptions,
  type WriteEntry,
  type WriteManyOptions,
  type WriteOptions,
} from './resources/runtimes/files.js';

export {
  PtyHandle,
  PTY_BUFFER_LIMIT_BYTES,
  RuntimePty,
  type CreatePtyOptions,
  type PtyHandleCallbacks,
  type PtyStreamEvent,
} from './resources/runtimes/pty.js';

export {
  RuntimeGit,
  type BranchScope,
  type GitCloneOptions,
  type GitCommitOptions,
  type GitFetchOptions,
  type GitPushOptions,
} from './resources/runtimes/git.js';

export {
  RuntimeService,
  ServiceHandle,
  type PublishOptions,
  type ServiceRequestInit,
} from './resources/runtimes/services.js';

export {
  Execution,
  type ChangeOwnerResponse,
  type CodeContext,
  type CodeContextDeleteResponse,
  type CodeRunResponse,
  type CommandInfo,
  type CommandRunResponse,
  type DirectoryCreateResponse,
  type ExecutionError,
  type ExecutionLogs,
  type ExecutionResult,
  type FileCopyResponse,
  type FileDeleteResponse,
  type FileFindResponse,
  type FileGetInfoResponse,
  type FileInfo,
  type FileListResponse,
  type FileMoveResponse,
  type FileReadResponse,
  type FileReplaceEntry,
  type FileReplaceResponse,
  type FileSearchMatch,
  type FileUploadResponse,
  type FileWriteResponse,
  type GitOperationResult,
  type PtyInputResponse,
  type PtySession,
  type RuntimeInfo,
  type RuntimeKillResponse,
  type RuntimeList,
  type RuntimeLiveMetrics,
  type RuntimeMetrics,
  type RuntimeIdleResponse,
  type RuntimeTimeoutResponse,
  type RuntimeWebService,
  type SetPermissionsResponse,
  type SSHInfo,
  type SSHStatus,
  type WatchEvent,
  type WriteFilesResponse,
  type WriteResult,
} from './types/runtime.js';

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export {
  Templates,
  TemplateBuildError,
  TemplateBuildTimeoutError,
  type BuildAndWaitOptions,
  type BuildTemplateOptions,
  type ListTemplatesOptions,
  type StreamBuildEventsOptions,
} from './resources/templates.js';

export {
  BuildStepType,
  DEFAULT_READY_TIMEOUT_SECS,
  TemplateBuilder,
  TcpPortCheck,
  TemplateBuildPhase,
  TemplateBuildState,
  isSuccessfulBuildState,
  isTerminalBuildState,
  type AddFileOptions,
  type BuildLogEntry,
  type BuildStep,
  type TemplateBuildEvent,
  type TemplateBuildResponse,
  type TemplateBuildStatus,
  type TemplateDeleteResponse,
  type TemplateFileEntry,
  type TemplateGitCloneOptions,
  type TemplateInfo,
  type TemplateListResponse,
  type TemplateSnapshot,
} from './types/templates.js';

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

export {
  Snapshots,
  type CreateSnapshotOptions,
  type ForkSnapshotOptions,
  type ListSnapshotsOptions,
} from './resources/snapshots.js';

export {
  forkErrors,
  forkRuntimes,
  SnapshotKind,
  type ForkError,
  type ForkResponse,
  type Snapshot,
  type SnapshotDeleteResponse,
  type SnapshotListResponse,
} from './types/snapshots.js';

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

export {
  Agents,
  AgentBuildError,
  AgentBuildTimeoutError,
  type AgentSource,
  type BillingHistoryOptions,
  type BillingSummaryOptions,
  type BuildAgentOptions,
  type DeployAgentOptions,
  type ListAgentTemplatesOptions,
  type UsageChartOptions,
  type WaitForBuildOptions,
} from './resources/agents.js';

export type { RawStreamEvent } from './core/sse.js';

export {
  AgentBuildPhase,
  AgentBuildStatus,
  AgentDeployStatus,
  AgentDNSStatus,
  AgentFramework,
  AgentHealthStatus,
  AgentProtocol,
  DEFAULT_AGENT_PORT,
  isTerminalAgentBuildStatus,
  normalizeFramework,
  type AgentBuildConfig,
  type AgentBuildResponse,
  type AgentBuildStatusResponse,
  type AgentCapabilities,
  type AgentCard,
  type AgentDeployConfig,
  type AgentDeployResponse,
  type AgentDestroyResponse,
  type AgentEndpoint,
  type AgentInvokeParams,
  type AgentSkill,
} from './types/agents.js';

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export {
  Identity,
  SecretProviders,
  type CreateProviderOptions,
  type ListAPIKeysOptions,
  type ListProvidersOptions,
  type SecretInput,
  type UpdateProviderOptions,
  type UpdateSecretOptions,
} from './resources/identity.js';

export type {
  IdentityAPIKey,
  IdentityAPIKeyList,
  SecretInfo,
  SecretList,
  SecretProvider,
  SecretProviderList,
} from './types/secret-providers.js';

// ---------------------------------------------------------------------------
// Network policies
// ---------------------------------------------------------------------------

export {
  NetworkPolicies,
  type AddRuleOptions,
  type CreateNetworkPolicyOptions,
  type ListNetworkPoliciesOptions,
  type NetworkRuleInput,
  type ProjectScopedOptions,
  type UpdateNetworkPolicyOptions,
  type UpdateRuleOptions,
} from './resources/network-policies.js';

export {
  EGRESS_MODES,
  EgressMode,
  isSystemDefaultPolicy,
  PROTOCOLS,
  Protocol,
  SYSTEM_DEFAULT_POLICY_NAME,
  type NetworkPolicy,
  type NetworkPolicyList,
  type NetworkPolicyRule,
  type NetworkPolicyRuleList,
  type SuccessResponse,
} from './types/network-policies.js';

// ---------------------------------------------------------------------------
// Custom domains
// ---------------------------------------------------------------------------

export { Domains, type DomainTargetOptions, type RouteTargetInput } from './resources/domains.js';

export {
  DomainState,
  parseDomainRoute,
  parseDomainVerification,
  parseVerifyResult,
  RouteState,
  type DnsRecord,
  type DomainRoute,
  type DomainVerification,
  type RouteTarget,
  type VerifyResult,
} from './types/domains.js';

// ---------------------------------------------------------------------------
// Storage mounts
// ---------------------------------------------------------------------------

export {
  buildMountSpec,
  RuntimeMounts,
  Storage,
  StorageBuckets,
  type ConnectBucketOptions,
  type CreateBucketOptions,
  type MountInput,
  type StorageScopedOptions,
} from './resources/storage.js';

export {
  BUCKET_PROVIDERS,
  MountMode,
  type RuntimeMount,
  type RuntimeMountList,
  type StorageBucket,
  type StorageBucketList,
} from './types/storage.js';
