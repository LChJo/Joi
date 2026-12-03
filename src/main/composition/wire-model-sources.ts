import { lookup } from "node:dns/promises";
import { StatisticsService } from "../application/statistics/statistics-service.js";

import type { Clock, IdGenerator } from "../application/ports/runtime-store.js";
import { ModelSourceService } from "../application/model-sources/model-source-service.js";
import { CodexLoginService, SubscriptionLoginService } from "../application/model-sources/codex-login-service.js";
import { SubscriptionLoginDiagnostics } from "../application/model-sources/subscription-login-diagnostics.js";
import { ReasoningSourceSelector } from "../application/model-sources/reasoning-source-selector.js";
import { ModelSourceRecovery } from "../application/model-sources/model-source-recovery.js";
import { ModelSourceNetworkPolicy } from "../infrastructure/pi/model-source-network-policy.js";
import { PiModelLimitReader } from "../infrastructure/pi/pi-model-limit-reader.js";
import { PiModelSourceCatalog } from "../infrastructure/pi/pi-model-source-catalog.js";
import { PiModelSourceValidator } from "../infrastructure/pi/pi-model-source-validator.js";
import { SafeStoragePiCredentialStore } from "../infrastructure/pi/pi-credential-store-adapter.js";
import { RepositoryPiConfiguredModelResolver } from "../infrastructure/pi/pi-configured-model-resolver.js";
import { PiAntigravityAuthorization } from "../infrastructure/pi/pi-antigravity-authorization.js";
import { PiCodexAuthorization } from "../infrastructure/pi/pi-codex-authorization.js";
import { revokeAntigravityToken } from "../infrastructure/pi/antigravity-revocation.js";
import type { CredentialVault } from "../application/ports/a2a-ports.js";
import type { PersistenceBundle } from "./wire-persistence.js";

export function wireModelSources(input: {
  clock: Clock;
  ids: IdGenerator;
  persistence: PersistenceBundle;
  vault: CredentialVault;
}) {
  const { clock, ids, persistence, vault } = input;
  const statistics = new StatisticsService({ store: persistence.usageStore, now: () => clock.now().toISOString(), id: () => ids.next("usage") });
  statistics.recover();
  const piCredentials = new SafeStoragePiCredentialStore({
    records: persistence.piCredentialRepository,
    vault,
  });
  const validator = new PiModelSourceValidator({ clock, credentials: piCredentials, usage: statistics });
  const loginDiagnostics = new SubscriptionLoginDiagnostics(clock);
  const modelSources = new ModelSourceService({
    catalog: new PiModelSourceCatalog(),
    clock,
    endpointPolicy: new ModelSourceNetworkPolicy({
      resolve: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((record) => record.address),
    }),
    ids,
    limits: new PiModelLimitReader(),
    repository: persistence.modelSourceRepository,
    secrets: piCredentials,
    validator,
    revokeAntigravity: (refreshToken) => revokeAntigravityToken(refreshToken),
    revocations: loginDiagnostics,
  });
  return {
    antigravityLogin: new SubscriptionLoginService({ provider: "antigravity", authorization: new PiAntigravityAuthorization(), ids,
      diagnostics: loginDiagnostics,
      connect: (credential, signal, id) => modelSources.connectAntigravity(credential, signal, id) }),
    codexLogin: new CodexLoginService({ authorization: new PiCodexAuthorization(), ids, sources: modelSources }),
    recovery: new ModelSourceRecovery({ clock, repository: persistence.modelSourceRepository, queue: persistence.modelSourceRepository, validator }),
    statistics,
    configuredModelResolver: new RepositoryPiConfiguredModelResolver({
      credentials: piCredentials,
      repository: persistence.modelSourceRepository,
    }),
    modelSources,
    antigravityDiagnostics: loginDiagnostics,
    piCredentials,
    leaderSources: (routeOrder: () => Promise<readonly string[]>) => new ReasoningSourceSelector(persistence.modelSourceRepository, { clock, validator, routeOrder }),
    reasoningSources: new ReasoningSourceSelector(persistence.modelSourceRepository, { clock, validator }),
  };
}

export type ModelSourceBundle = ReturnType<typeof wireModelSources>;
