import type {
  ModelCapability,
  ModelSourceAccessMode,
  ModelSource,
  ModelSourceKind,
  ModelSourceProtocol,
  ModelSourceStatus,
} from "../../domain/model-sources/model-source.js";
import type { OutboxInput } from "./runtime-store.js";
import type { CodexAccountDto, CodexLoginMethod } from "../../../shared/joi.js";

export type PiCredentialType = "api_key" | "oauth";

export interface EncryptedPiCredentialRecord {
  encryptedBlob: Uint8Array;
  providerId: string;
  type: PiCredentialType;
  version: number;
}

export interface PiCredentialRecordStore {
  delete(providerId: string): Promise<void>;
  list(): Promise<{ providerId: string; type: PiCredentialType; version: number }[]>;
  read(providerId: string): Promise<EncryptedPiCredentialRecord | null>;
  write(record: EncryptedPiCredentialRecord): Promise<void>;
}

export interface ModelSourceRecord {
  /** A transport fact proven for the current endpoint and credential, absent for API Key auth. */
  anthropicAuthMode?: "bearer";
  baseUrl?: string;
  lastError?: string;
  lastValidatedAt?: string;
  local: boolean;
  order: number;
  presetVersion?: string;
  primary: boolean;
  reasonCode?: string;
  source: ModelSource;
}

export interface ModelSourceHealthRevision {
  sourceStatus?: ModelSourceStatus;
  credentialVersion: number;
  modelRevisionId: string;
  sourceRevisionId: string;
  sourceUpdatedAt: string;
}

export interface ModelSourceRepository {
  create(record: ModelSourceRecord): Promise<void>;
  delete(sourceId: string): Promise<void>;
  get(sourceId: string): Promise<ModelSourceRecord | null>;
  list(): Promise<ModelSourceRecord[]>;
  readySourceIds?(): Promise<string[]>;
  /** Remembers that the revision pair demonstrated structured tool calling; idempotent per pair. */
  recordToolProof?(input: { modelRevisionId: string; provenAt: string; sourceRevisionId: string }): Promise<void>;
  revise(record: ModelSourceRecord): Promise<void>;
  save(record: ModelSourceRecord): Promise<void>;
  /** Atomically writes health only when the active source/model/credential revision still matches. */
  saveHealthIfCurrent?(record: ModelSourceRecord, expected: ModelSourceHealthRevision): Promise<boolean>;
  setOrder(sourceIds: string[]): Promise<void>;
}

export interface ModelSourceSecretStore {
  delete(providerId: string): Promise<void>;
  describeOAuth?(providerId: string): Promise<CodexAccountDto | undefined>;
  /** Minimal read for lifecycle actions such as revocation; never exposes the access token. */
  readOAuthCredential?(providerId: string): Promise<{ refresh?: string } | undefined>;
  saveApiKey(providerId: string, apiKey: string | undefined): Promise<number>;
  saveOAuth?(providerId: string, credential: ModelSourceOAuthCredential): Promise<number>;
}

export interface ModelSourceOAuthCredential {
  access: string;
  refresh: string;
  expires: number;
  projectId?: string;
  /** Raw account identity; only the masked form ever leaves the encrypted blob. */
  accountEmail?: string;
  /** Granted scopes as short names without the googleapis URL prefix. */
  scopes?: string[];
}

/** Bounded facts of one subscription sign-in attempt; never carries provider text or credentials. */
export type SubscriptionLoginStage =
  | "client_credentials" | "callback_listener" | "browser_open" | "callback_received"
  | "token_exchange" | "project_discovery" | "userinfo" | "scope_check" | "credential_store";

export type SubscriptionLoginStageOutcome = "ok" | "fallback" | "failed" | "skipped";

export interface SubscriptionLoginStageEvent {
  stage: SubscriptionLoginStage;
  outcome: SubscriptionLoginStageOutcome;
  reasonCode?: string;
}

/** Attempt facts the authorization adapter reports; the raw email stays inside this process. */
export interface SubscriptionLoginFacts {
  accountEmail?: string;
  grantedScopes?: string[];
  missingScopes?: string[];
  clientSource?: "builtin" | "env";
}

export interface SubscriptionAuthorizationPort {
  authorize(input: {
    method: CodexLoginMethod;
    signal: AbortSignal;
    showBrowser(url: string): void;
    showDeviceCode(url: string, userCode: string): void;
    waitForCallback(signal: AbortSignal): Promise<string>;
    /** Optional sanitized stage reporter; adapters must work without it. */
    onStage?(event: SubscriptionLoginStageEvent): void;
    onFacts?(facts: SubscriptionLoginFacts): void;
  }): Promise<ModelSourceOAuthCredential>;
}

export type CodexAuthorizationPort = SubscriptionAuthorizationPort;

export interface ModelSourceCatalog {
  resolve(kind: ModelSourceKind, requestedModelId?: string, requestedAccessMode?: ModelSourceAccessMode, requestedProtocol?: ModelSourceProtocol): {
    accessMode: ModelSourceAccessMode;
    capability: ModelCapability;
    displayName: string;
    modelId: string;
    protocol: ModelSourceProtocol;
    presetVersion?: string;
  };
}

export interface ModelSourceEndpointPolicy {
  validate(url: string): Promise<{ local: boolean; url: string }>;
}

/** The size a route will actually be driven at, after every source of truth is folded in. */
export interface EffectiveModelLimits {
  contextWindow: number;
  maxOutputTokens: number;
}

/**
 * Read-only view of the limits a route resolves to. A provider that refuses an oversized request
 * states its real limit in the rejection, and joi holds the route to that figure for the life of
 * the process — overriding whatever the user configured. Without this the settings page would show
 * a value that is silently not in effect, and the user has no way to tell that from a broken
 * setting.
 */
export interface ModelLimitReader {
  effective(input: {
    accessMode: ModelSourceAccessMode;
    contextWindow?: number;
    kind: ModelSourceKind;
    maxOutputTokens?: number;
    modelId: string;
    protocol: ModelSourceProtocol;
    sourceId: string;
  }): EffectiveModelLimits | undefined;
}

export interface ModelSourceValidator {
  validate(record: ModelSourceRecord, signal?: AbortSignal): Promise<{
    anthropicAuthMode?: "bearer";
    error?: string;
    reasonCode?: string;
    status: Extract<ModelSourceStatus, "READY" | "DEGRADED" | "NEEDS_AUTH">;
    validatedAt: string;
  }>;
}

export interface ModelSourceRecoveryQueue {
  enqueueRecovery(input: OutboxInput): Promise<void>;
}
