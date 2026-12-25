import { errorNotice, translateNotice, currentLocale, noticeMessage, t, useI18n, useNotice } from "./i18n";
import {
  ArrowLeftIcon,
  PlugIcon, MagicWandIcon, DevicesIcon, LockSimpleIcon, SunIcon, WrenchIcon,
  XIcon,
  ArrowClockwiseIcon,
  ClockCounterClockwiseIcon,
  NetworkIcon,
  ShieldWarningIcon,
  WarningCircleIcon,
  DeviceMobileIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { type KeyboardEvent as ReactKeyboardEvent, type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

import { ADMIN_PASSWORD_MIN_LENGTH } from "../shared/product";
import { ApiError, type DigitalLifeApi } from "./api";
import { ModelSourceManager } from "./JoiHome";
import { PartnerPage } from "./PartnerPage";
import { JoiSkillSettings } from "./JoiSkillSettings";
import { AutomationPanel } from "./AutomationPanel";
import { LetterSettings } from "./LetterSettings";
import { scheduleGoals } from "./desktop-tasks";
import { listenerStatusLabel } from "./copy";
import type { DiagnosticsDto, InteractionDto } from "./types";
import type { SystemSettingsDto } from "../shared/system-settings";
import { StatisticsPage } from "./StatisticsPage";
import { ChatDialog, ChatMenu, DeskArchive } from "./ChatMenus";
import { ChatHeader, Rail, RailFoot } from "./ChatNavigation";
import { CreateGroup } from "./ChatComposer";
import { ChatDrawer } from "./ChatDrawer";
import { ChatTimeline } from "./ChatTimeline";
import { MailboxHost } from "./MailboxWindow";
import { DesktopContext, useDesktopController, useDesk } from "./useDesktopChat";
import { DesktopFrame, SplitHandle } from "./SplitHandle";
import { retainIfEqual } from "./desktop-cache";
import {usePanelSizes} from "./usePanelSizes";
import type { CSSProperties } from "react";
import { LanguageSelector } from "./LanguageSelector";
import { DesktopUpdateSettings } from "./DesktopUpdateSettings";

type SettingsTab = "connections" | "diagnostics" | "models" | "security" | "skills" | "version";

const SESSION_DISPLAY_LIMIT = 10;
const REMOTE_STATUS_REFRESH_MS = 1_000;
const DIAGNOSTICS_REFRESH_MS = 10_000;

const settingsIcons={models:PlugIcon,skills:MagicWandIcon,connections:DevicesIcon,security:LockSimpleIcon,version:SunIcon,diagnostics:WrenchIcon};
const SETTINGS_TABS = [
  { key: "models", get label() { return t("settings.modelConnections"); } },
  { key: "skills", get label() { return t("settings.skills"); } },
  { key: "connections", get label() { return t("settings.deviceConnections"); } },
  { key: "security", get label() { return t("settings.security"); } },
  { key: "version", get label() { return t("settings.version"); } },
  { key: "diagnostics", get label() { return t("settings.diagnostics"); } },
] as const satisfies readonly { key: SettingsTab; label: string }[];

function Notice({ children, tone = "info" }: { children: React.ReactNode; tone?: "danger" | "info" | "success" }) {
  useI18n();
  return <div className={`inline-notice ${tone}`} role={tone === "danger" ? "alert" : "status"}>{children}</div>;
}

function LoadingPage() {
  useI18n();
  return <div className="content-state" role="status" aria-label={t("settings.joiIsPreparingThePage")}><span className="load-line wide" /><span className="load-line" /><span className="load-block" /></div>;
}

function remoteStatusLabel(status: "connected" | "connecting" | "disabled" | "error"): string {
  if (status === "connected") return t("settings.mobileConnectionReady");
  if (status === "connecting") return t("settings.establishingASecureConnection");
  if (status === "disabled") return t("settings.notEnabled");
  return t("settings.theNativeConnectionIsTemporarilyUnavailable");
}

export function RemoteAccessSettings({ api }: { api: DigitalLifeApi }) {
  useI18n();
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [status, setStatus] = useState<Awaited<ReturnType<DigitalLifeApi["remoteAccessStatus"]>> | null>(null);
  const [notice, setNotice] = useNotice();
  const load = useCallback(async () => {
    const next = await api.remoteAccessStatus();
    setStatus(next);
    return next;
  }, [api]);
  useEffect(() => {
    const timer = setTimeout(() => void load().catch(() => setNotice(noticeMessage("settings.couldNotLoadRemoteConnectionStatus"))), 0);
    return () => clearTimeout(timer);
  }, [load, setNotice]);
  useEffect(() => {
    if (status?.enabled !== true || (status.status === "connected" && !diagnosticsOpen)) return;
    let refreshing = false;
    const timer = setInterval(() => {
      if (refreshing) return;
      refreshing = true;
      void load()
        .then((next) => { if (status.status !== "connected" && next.status === "connected") setNotice(noticeMessage("settings.theJoiMobileConnectionIsReady")); })
        .catch(() => setNotice(noticeMessage("settings.couldNotLoadRemoteConnectionStatus")))
        .finally(() => { refreshing = false; });
    }, REMOTE_STATUS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, status?.enabled, status?.status, diagnosticsOpen, setNotice]);
  const save = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const relayUrl = form.get("relayUrl");
    setNotice(noticeMessage("settings.savingRemoteSettings"));
    try {
      const next = await api.updateRemoteAccess({
        enabled: form.get("enabled") === "on",
        relayUrl: typeof relayUrl === "string" ? relayUrl : "",
      });
      setStatus(next);
      setNotice(next.status === "connected" ? noticeMessage("settings.theJoiMobileConnectionIsReady") : noticeMessage("settings.settingsSavedJoiIsEstablishingASecureConnection"));
    } catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.remoteSettingsCouldNotBeSaved")); }
  };
  const createPairing = async () => {
    setNotice(noticeMessage("settings.generatingASingleUsePairingQrCode"));
    try { setStatus(await api.createRemotePairing()); setNotice(noticeMessage("settings.theQrCodeExpiresIn10MinutesOrImmediately")); }
    catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.couldNotGenerateThePairingQrCode")); }
  };
  const revoke = async (deviceId: string) => {
    try { setStatus(await api.revokeRemoteDevice(deviceId)); setNotice(noticeMessage("settings.thisPhoneHasBeenRemoved")); }
    catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.couldNotRemoveThisPhone")); }
  };
  return <section className="remote-access-settings"><DeviceMobileIcon aria-hidden /><div>
    <h2>{t("settings.joiMobile")}</h2>
    <p>{t("settings.theAndroidAppConnectsDirectlyOverLanWhenPossible")}</p>
    {status === null ? <span className="status-dot muted">{t("settings.loading")}</span> : <>
      <span className={`status-dot ${status.status === "connected" ? "ok" : status.status === "error" ? "warn" : "muted"}`}>{remoteStatusLabel(status.status)}</span>
      <form className="inline-settings remote-access-form" key={`${status.hostId}:${status.relayUrl}`} onSubmit={(event) => void save(event)}>
        <label><input defaultChecked={status.enabled} name="enabled" type="checkbox" />{t("settings.allowPairedJoiAndroidAppsToConnect")}</label>
        <label>{t("settings.irohRelayUrl")}<input defaultValue={status.relayUrl} name="relayUrl" placeholder="https://remote.joilab.top" required type="url" /></label>
        <div className="row-actions"><button className="button quiet" type="submit">{t("settings.saveRemoteSettings")}</button><button className="button primary" disabled={!status.enabled || status.status !== "connected"} onClick={() => void createPairing()} type="button">{t("settings.generatePairingQrCode")}</button></div>
      </form>
      {status.pairing === undefined ? null : <div className="remote-pairing"><div aria-label={t("settings.joiAndroidAppPairingQrCode")}><QRCodeSVG bgColor="transparent" fgColor="currentColor" level="M" marginSize={2} size={184} value={status.pairing.qrUrl} /></div><div><strong>{t("settings.scanWithTheJoiApp")}</strong><span>{new Date(status.pairing.expiresAt).toLocaleTimeString(currentLocale())}  {t("settings.expirySingleUseOnly")}</span><small>{t("settings.pairingKeysExistOnlyInTheQrCodeAnd")}</small></div></div>}
      {status.devices.length === 0 ? <small>{t("settings.noPhonesPairedYet")}</small> : <div className="remote-device-list">{status.devices.map((device) => <div key={device.deviceId}><span><strong>{device.name}</strong><small>{t("settings.lastConnected")} {new Date(device.lastSeenAt).toLocaleString(currentLocale())}</small></span><button aria-label={t("settings.removeValue", { p0: device.name })} className="icon-button danger" onClick={() => void revoke(device.deviceId)} type="button"><TrashIcon aria-hidden /></button></div>)}</div>}
    </>}
    {status?.diagnostics === undefined ? null : <details onToggle={(event) => setDiagnosticsOpen(event.currentTarget.open)}><summary>{t("settings.connectionDiagnosticsLatest50")}</summary>
      <small>{t("settings.onlyStagesAndErrorCodesAreRecordedWithoutQr")}</small>
      {status.diagnostics.length === 0 ? <p>{t("settings.noConnectionEventsInThisSession")}</p> : <ol>{status.diagnostics.map((entry) =>
        <li key={entry.sequence}><time>{new Date(entry.at).toLocaleTimeString(currentLocale())}</time> · {entry.code}</li>)}</ol>}
    </details>}
    {notice === null ? null : <div className="remote-settings-notice" role="status">{notice}</div>}
  </div></section>;
}

function PartnerMemoryDebug({ api }: { api: DigitalLifeApi }) {
  useI18n();
  void api;
  return <section className="memory-debug-section">
    <h2>{t("settings.privateExecutionContext")}</h2>
    <p>{t("settings.partnerInstancesWorkingMemoryAndResultsAreIsolatedBy")}</p>
  </section>;
}

export function SystemPanel({ api, diagnostics, interactions, onIntegrityCheck }: { api?: DigitalLifeApi; diagnostics: DiagnosticsDto | null; interactions: InteractionDto[]; onIntegrityCheck?: () => Promise<void> }) {
  useI18n();
  const [notice, setNotice] = useNotice();
  const dataHealthy = diagnostics?.database.integrity === undefined || diagnostics.database.integrity === "ok";
  const checkIntegrity = async () => {
    if (onIntegrityCheck === undefined) return;
    setNotice(noticeMessage("settings.checkingLocalDataInTheBackground"));
    try { await onIntegrityCheck(); setNotice(noticeMessage("settings.localDataCheckCompleted")); }
    catch { setNotice(noticeMessage("settings.theLocalDataCheckCouldNotBeCompleted")); }
  };
  const integrityLabel = diagnostics?.database.integrityChecking === true
    ? t("settings.checking")
    : diagnostics?.database.integrity === "ok" ? t("settings.healthy") : diagnostics?.database.integrity === "unknown" || diagnostics?.database.integrity === undefined ? t("settings.notChecked") : t("settings.checkNeeded");
  const integrityUnknown = diagnostics?.database.integrity === undefined || diagnostics.database.integrity === "unknown";
  const lan = diagnostics?.web.lan;
  const staleActions = diagnostics?.runtime.staleWakeTurns ?? 0;
  return <section className="page-section diagnostics-panel">
    <header className="diagnostics-heading">
      <h2>{t("settings.joiRuntimeStatus")}</h2>
      {api === undefined ? null : <div className="diagnostics-action-row"><a className="button ghost" download href={api.diagnosticsExportUrl()}>{t("settings.exportDiagnostics")}</a>
        {diagnostics !== null ? null : <button className="button danger" onClick={() => void api.emergencyStopAll().then(() => setNotice(noticeMessage("settings.allWorkHasBeenStoppedUnconfirmedPartnerActivityIs")))} type="button">{t("settings.emergencyStopAllWork")}</button>}
      </div>}
    </header>
    {notice === null ? null : <Notice tone={notice.includes(t("settings.unavailable")) ? "danger" : "info"}>{notice}</Notice>}
    {diagnostics === null ? <LoadingPage /> : <>
      <section className="diagnostics-card" aria-label={t("settings.runtimeActivity")}>
        <header className="diagnostics-card-header"><h3>{t("settings.runtimeActivity")}</h3>
          {api === undefined ? null : <button className="button danger" onClick={() => void api.emergencyStopAll().then(() => setNotice(noticeMessage("settings.allWorkHasBeenStoppedUnconfirmedPartnerActivityIs")))} type="button">{t("settings.emergencyStopAllWork")}</button>}
        </header>
        <dl className="diagnostics-metrics">
          <div><dt>{t("settings.workPartners")}</dt><dd>{diagnostics.agents.connections}</dd></div>
          <div><dt>{t("settings.collaborating")}</dt><dd>{diagnostics.agents.activeInvocations ?? 0}</dd></div>
          <div><dt>{t("settings.takingAction")}</dt><dd>{diagnostics.runtime.activeWakes ?? 0}</dd></div>
        </dl>
      </section>
      <section className="diagnostics-card" aria-label={t("settings.healthAndAccess")}>
        <h3>{t("settings.healthAndAccess")}</h3>
        <div className="diagnostic-table">
          <div><span>{t("settings.waitingForYourDecision")}</span><strong>{interactions.length} {t("settings.pendingItems")}</strong>{interactions.length > 0 ? <i className="warn">{t("settings.needsAttention")}</i> : null}</div>
          <div><span>{t("settings.localData")}</span><strong className={diagnostics.database.integrityChecking || integrityUnknown ? "" : dataHealthy ? "ok" : "warn"}>{integrityUnknown || diagnostics.database.integrityChecking ? integrityLabel : dataHealthy ? t("settings.dataHealthy") : t("settings.dataNeedsAttention")}</strong>{api === undefined || onIntegrityCheck === undefined ? null : <button className="button ghost" disabled={diagnostics.database.integrityChecking === true} onClick={() => void checkIntegrity()} type="button">{t("settings.checkLocalDataAgain")}</button>}</div>
          <div><span>{t("settings.dailySchedule")}</span><strong>{diagnostics.runtime.enabledSchedules ?? 0} {t("settings.routines")} {diagnostics.runtime.scheduledAlarms ?? 0} {t("settings.alarms")}</strong><i className={staleActions > 0 ? "warn" : "ok"}>{staleActions > 0 ? t("settings.valueActionsNeedConfirmation", { p0: String(staleActions) }) : t("settings.healthy")}</i></div>
          <div><span>{t("settings.accessFromOtherDevices")}</span><strong className={lan !== undefined && lan.status !== "listening" ? "warn" : ""}>{listenerStatusLabel(lan)}</strong></div>
          <div><span>{t("settings.signedInDevices")}</span><strong>{diagnostics.web.sessions} {t("settings.activeDevices")}</strong></div>
        </div>
      </section>
      <details className="diagnostics-details settings-disclosure"><summary>{t("settings.technicalDetails")}</summary>
        <dl className="diagnostics-metrics">
          <div><dt>{t("settings.dataVersion")}</dt><dd>v{diagnostics.schemaVersion}</dd></div>
          <div><dt>{t("settings.waitingToProcess")}</dt><dd>{diagnostics.runtime.pendingOutbox}</dd></div>
          <div><dt>{t("settings.statusUpdates")}</dt><dd>{diagnostics.sse.events}</dd></div>
        </dl>
        <p>{t("settings.aBriefStatusOverviewWithoutMessageContentCredentialsOr")}</p>
        {api === undefined ? null : <PartnerMemoryDebug api={api} />}
      </details>
    </>}
  </section>;
}

export function SettingsPanel({ api, diagnostics, interactions = [], initialTab="models", appearance }: { initialTab?:SettingsTab; appearance?: React.ReactNode; api: DigitalLifeApi; diagnostics: DiagnosticsDto | null; interactions?: InteractionDto[] }) {
  useI18n();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const desktop=appearance!==undefined;
  const sizes=usePanelSizes(false);
  const [currentDiagnostics, setCurrentDiagnostics] = useState<DiagnosticsDto | null>(diagnostics);
  const [backups, setBackups] = useState<Awaited<ReturnType<DigitalLifeApi["listBackups"]>>["items"]>([]);
  const [sessions, setSessions] = useState<Awaited<ReturnType<DigitalLifeApi["listSessions"]>>["items"]>([]);
  const [settings, setSettings] = useState<SystemSettingsDto | null>(null);
  const [lanDraft, setLanDraft] = useState<{ address: string; enabled: boolean; launchAtLogin: boolean; port: number; riskAccepted: boolean } | null>(null);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [notice, setNotice] = useNotice();
  const diagnosticsInFlight = useRef<Promise<void> | null>(null);
  const loadDiagnostics = useCallback((): Promise<void> => {
    if (diagnosticsInFlight.current !== null) return diagnosticsInFlight.current;
    const pending = api.diagnostics().then((next) => { setCurrentDiagnostics(next); }).finally(() => {
      if (diagnosticsInFlight.current === pending) diagnosticsInFlight.current = null;
    });
    diagnosticsInFlight.current = pending;
    return pending;
  }, [api]);
  const loadOperations = useCallback(async () => {
    const [backupPage, sessionPage, runtimeSettings] = await Promise.all([api.listBackups(), api.listSessions(), api.settings()]);
    setBackups(backupPage.items); setSessions(sessionPage.items); setSettings(runtimeSettings); setLanDraft({ ...runtimeSettings.lan, launchAtLogin: runtimeSettings.launchAtLogin });
  }, [api]);
  useEffect(() => {
    const timer = setTimeout(() => void loadOperations().catch(() => setNotice(noticeMessage("settings.couldNotLoadTheseSettings"))), 0);
    return () => clearTimeout(timer);
  }, [loadOperations, setNotice]);
  useEffect(() => {
    if (diagnostics !== null) return;
    const timer = setTimeout(() => void loadDiagnostics().catch(() => setNotice(noticeMessage("settings.couldNotLoadRuntimeStatus"))), 0);
    return () => clearTimeout(timer);
  }, [diagnostics, loadDiagnostics, setNotice]);
  useEffect(() => {
    if (activeTab !== "diagnostics") return;
    const initial = setTimeout(() => void loadDiagnostics().catch(() => setNotice(noticeMessage("settings.couldNotRefreshRuntimeStatus"))), 0);
    const interval = setInterval(() => void loadDiagnostics().catch(() => setNotice(noticeMessage("settings.couldNotRefreshRuntimeStatus"))), DIAGNOSTICS_REFRESH_MS);
    return () => { clearTimeout(initial); clearInterval(interval); };
  }, [activeTab, loadDiagnostics, setNotice]);
  const checkDatabaseIntegrity = async () => {
    await api.checkDatabaseIntegrity();
    await loadDiagnostics();
  };
  const createBackup = async () => {
    setNotice(noticeMessage("settings.savingABackup"));
    try { await api.createBackup(); await loadOperations(); setNotice(noticeMessage("settings.backupCompletedAndVerifiedByJoi")); }
    catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.backupFailed")); }
  };
  const restore = async (backupId: string) => {
    if (!window.confirm(t("settings.joiWillIsolateCurrentDataAndSignOutOther"))) return;
    setNotice(noticeMessage("settings.checkingTheBackupAndPreparingToRestart"));
    try { await api.restoreBackup(backupId); setNotice(noticeMessage("settings.restoreQueuedTheAppWillRestartShortly")); }
    catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.restoreCouldNotBeStarted")); }
  };
  const updateRuntimeSettings = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (lanDraft === null) return;
    if (!Number.isInteger(lanDraft.port) || lanDraft.port < 1024 || lanDraft.port > 65_535) { setNotice(noticeMessage("settings.theAccessPortMustBeBetween1024And65535")); return; }
    if (lanDraft.enabled && lanDraft.address === "") { setNotice(noticeMessage("settings.chooseThisComputerSLanAddressFirst")); return; }
    if (lanDraft.enabled && !lanDraft.riskAccepted) { setNotice(noticeMessage("settings.acknowledgeTheRisksOfUnencryptedLanAccessFirst")); return; }
    setNotice(noticeMessage("settings.savingLocalSettings"));
    setSettingsSaving(true);
    try {
      const next = await api.updateSettings({
        lan: { address: lanDraft.address, enabled: lanDraft.enabled, port: lanDraft.port, riskAccepted: lanDraft.riskAccepted },
        launchAtLogin: lanDraft.launchAtLogin,
      });
      setSettings(next); setLanDraft({ ...next.lan, launchAtLogin: next.launchAtLogin });
      const effective = next.lan.effective ?? (next.lan.enabled
        ? { status: "blocked" as const, reasonCode: "lan_not_applied" as const, message: t("settings.theLanConfigurationHasNotBeenAppliedToThe") }
        : { status: "disabled" as const });
      if (effective.status === "listening" && effective.pending === undefined) setNotice(noticeMessage("settings.settingsSavedLanAccessIsNowActive"));
      else if (effective.status === "listening" && effective.pending !== undefined) setNotice(noticeMessage("settings.settingsSavedButTheNewAddressIsNotActive"));
      else if (effective.status === "blocked") setNotice(noticeMessage("settings.settingsSavedButTheAddressOrPortCannotBe"));
      else setNotice(noticeMessage("settings.settingsSavedLanAccessIsNowDisabled"));
    } catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.settingsCouldNotBeSaved")); }
    finally { setSettingsSaving(false); }
  };
  const changePassword = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Capture the form element before awaiting: event.currentTarget is nulled once dispatch returns.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const current = form.get("currentPassword"); const next = form.get("newPassword");
    const currentPassword = typeof current === "string" ? current : ""; const newPassword = typeof next === "string" ? next : "";
    try { await api.changePassword(currentPassword, newPassword); formElement.reset(); await loadOperations(); setNotice(noticeMessage("settings.adminPasswordUpdatedOtherDevicesMustSignInAgain")); }
    catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.passwordCouldNotBeUpdated")); }
  };
  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const tabCount = SETTINGS_TABS.length;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key==="ArrowDown") nextIndex = (index + 1) % tabCount;
    if (event.key === "ArrowLeft" || event.key==="ArrowUp") nextIndex = (index - 1 + tabCount) % tabCount;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = tabCount - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = SETTINGS_TABS[nextIndex];
    if (nextTab === undefined) return;
    setActiveTab(nextTab.key);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(nextIndex).focus();
  };
  const refreshLanSettings = async () => {
    try {
      const next = await api.settings();
      setSettings(next); setLanDraft({ ...next.lan, launchAtLogin: next.launchAtLogin }); setNotice(noticeMessage("settings.lanAddressListRefreshed"));
    } catch (error) { setNotice(error instanceof ApiError ? error.displayMessage : noticeMessage("settings.couldNotRefreshLanAddresses")); }
  };
  const addressOptions = settings === null ? [] : [
    ...(settings.lan.availableAddresses ?? []),
    ...(settings.lan.address !== "" && !(settings.lan.availableAddresses ?? []).some((item) => item.address === settings.lan.address)
      ? [{ address: settings.lan.address, available: false }]
      : []),
  ];
  const effective = settings?.lan.effective ?? (settings?.lan.enabled
    ? { status: "blocked" as const, reasonCode: "lan_not_applied" as const, message: t("settings.theLanConfigurationHasNotBeenAppliedToThe") }
    : settings === null ? undefined : { status: "disabled" as const });
  const effectiveLabel = effective === undefined || effective.status === "disabled"
    ? t("settings.localAccessOnly")
    : effective.status === "blocked" ? t("settings.sharingIsTemporarilyUnavailable") : effective.pending === undefined ? t("settings.availableToTrustedDevices") : t("settings.newConfigurationNotApplied");
  const selectedTab = SETTINGS_TABS.find((tab) => tab.key === activeTab) ?? SETTINGS_TABS[0];
  return <section className="page-section settings-page" style={{"--panel-width":String(sizes.settings.value)+"px"} as CSSProperties}>
    <header className="page-title-row settings-page-header"><div className="settings-page-heading">{desktop ? <h1>{t("desk.settings")}</h1> : <><p className="eyebrow">{t("settings.makeJoiWorkYourWay")}</p><h1>{t("settings.joiSettings")}</h1><p>{t("settings.manageModelConnectionsDevicesSecurityAndData")}</p></>}</div><LanguageSelector /></header>
    {notice === null ? null : <Notice>{notice}</Notice>}
    <div aria-label={t("settings.settingsCategories")} className="settings-tabs" role="tablist" id="settings-nav">
      {SETTINGS_TABS.map((tab, index) => {
        const Icon=settingsIcons[tab.key];
        const label=desktop && tab.key==="models" ? t("desk.modelConnections") : desktop && tab.key==="version"? t("desk.version"):tab.label;
        return <button
        aria-controls={`settings-panel-${tab.key}`}
        aria-selected={activeTab === tab.key}
        id={`settings-tab-${tab.key}`}
        key={tab.key}
        onClick={() => setActiveTab(tab.key)}
        onKeyDown={(event) => handleTabKeyDown(event, index)}
        role="tab"
        tabIndex={activeTab === tab.key ? 0 : -1}
        type="button"
      >{desktop && <Icon aria-hidden/>}{label}</button>;
      })}
      <SplitHandle {...sizes.settings}/>
    </div>
    <div
      aria-labelledby={`settings-tab-${selectedTab.key}`}
      className="settings-sections settings-tab-panel"
      id={`settings-panel-${selectedTab.key}`}
      role="tabpanel"
      tabIndex={0}
    >
      {activeTab === "models" ? <ModelSourceManager api={api} desktop={desktop} {...(settings ? { leaderOrder:settings.joiModelSources ?? [],onLeaderSaved:(order:string[])=>setSettings(current=>current && ({...current,joiModelSources:order})) } : {})} /> : null}
      {activeTab === "skills" ? <JoiSkillSettings api={api} /> : null}
      {activeTab === "connections" ? <>
        {api.desktop && <LetterSettings api={api} url={effective?.status === "listening" ? new URL("/write", effective.url).href : undefined} />}
        <RemoteAccessSettings api={api} />
        <section><NetworkIcon aria-hidden /><div><h2>{t("settings.accessFromOtherDevices")}</h2><p>{t("settings.devicesOnTheSameTrustedNetworkCanAccessJoi")}</p>{settings === null || lanDraft === null ? <span className="status-dot muted">{t("settings.loading")}</span> : <>
          <span className={`status-dot ${effective?.status === "blocked" ? "warn" : effective?.status === "listening" ? "ok" : "muted"}`}>{effectiveLabel}</span>
          {effective?.status === "listening" ? <small>{effective.pending === undefined ? t("settings.currentAddressValueValue", { p0: effective.address, p1: String(effective.port) }) : t("settings.stillListeningOnValueValueTheNewConfigurationIs", { p0: effective.address, p1: String(effective.port) })}</small> : null}
          {effective?.status === "blocked" ? <small className="field-hint">{translateNotice(errorNotice(effective.reasonCode))}</small> : null}
          <form className="inline-settings" noValidate onSubmit={(event) => void updateRuntimeSettings(event)}>
            <label className="inline-check" htmlFor="lan-enabled"><input checked={lanDraft.enabled} id="lan-enabled" name="lanEnabled" onChange={(event) => setLanDraft((current) => current === null ? current : { ...current, enabled: event.target.checked })} type="checkbox" />{t("settings.allowLanDeviceAccess")}</label>
            <label htmlFor="lan-address">{t("settings.thisComputerSLanAddress")}<select required={lanDraft.enabled} id="lan-address" name="lanAddress" onChange={(event) => setLanDraft((current) => current === null ? current : { ...current, address: event.target.value })} value={lanDraft.address}><option value="">{t("settings.chooseAnAddress")}</option>{addressOptions.map((item) => <option disabled={!item.available} key={item.address} value={item.address}>{item.address}{item.available ? "" : t("settings.currentlyUnavailable")}</option>)}</select></label>
            <label htmlFor="lan-port">{t("settings.accessPort")}<input id="lan-port" min="1024" name="lanPort" onChange={(event) => setLanDraft((current) => current === null ? current : { ...current, port: Number(event.target.value) })} type="number" value={lanDraft.port} /></label>
            {lanDraft.enabled ? <label className="inline-check" htmlFor="lan-risk"><input checked={lanDraft.riskAccepted} id="lan-risk" name="lanRiskAccepted" onChange={(event) => setLanDraft((current) => current === null ? current : { ...current, riskAccepted: event.target.checked })} type="checkbox" />{t("settings.iUnderstandThatOthersOnThisNetworkMaySee")}</label> : null}
            <label className="inline-check" htmlFor="launch-at-login"><input checked={lanDraft.launchAtLogin} id="launch-at-login" name="launchAtLogin" onChange={(event) => setLanDraft((current) => current === null ? current : { ...current, launchAtLogin: event.target.checked })} type="checkbox" />{t("settings.launchJoiAtLogin")}</label>
            <div className="row-actions"><button className="button quiet" disabled={settingsSaving} type="submit">{settingsSaving ? t("settings.saving") : t("settings.saveAccessSettings")}</button><button className="button ghost" disabled={settingsSaving} onClick={() => void refreshLanSettings()} type="button">{t("settings.refreshAddresses")}</button></div>
          </form>
        </>}</div></section>
      </> : null}
      {activeTab === "security" ? <section><ShieldWarningIcon aria-hidden /><div><h2>{t("settings.passwordAndDevices")}</h2><p>{t("settings.joiShowsOnlyDeviceTypesAndRecentActivityChanging")}</p><div className="session-list">{sessions.slice(0, SESSION_DISPLAY_LIMIT).map((session, index) => <span key={session.deviceId}>{session.current ? t("settings.currentDevice") : session.kind === "desktop" ? t("settings.anotherDesktopWindow") : t("settings.lanDeviceValue", { p0: String(index + 1) })} · {new Date(session.lastActivityAt).toLocaleString(currentLocale())}</span>)}</div><form className="inline-settings" onSubmit={(event) => void changePassword(event)}><label>{t("settings.currentPassword")}<input autoComplete="current-password" minLength={ADMIN_PASSWORD_MIN_LENGTH} name="currentPassword" required type="password" /></label><label>{t("settings.newPassword")}<input autoComplete="new-password" minLength={ADMIN_PASSWORD_MIN_LENGTH} name="newPassword" required type="password" /></label><div className="row-actions"><button className="button quiet" type="submit">{t("settings.changePassword")}</button><button className="button ghost" onClick={() => void api.logoutAllLan().then(loadOperations).then(() => setNotice(noticeMessage("settings.allLanDevicesHaveBeenSignedOut")))} type="button">{t("settings.signOutAllLanDevices")}</button></div></form><span className={`status-dot ${currentDiagnostics?.storage?.state === "low" ? "warn" : "ok"}`}>{currentDiagnostics?.storage?.state === "low" ? t("settings.lowDiskSpace") : t("settings.credentialsStoredSeparately")}</span></div></section> : null}
      {activeTab === "version" ? <>
        {appearance}
        <DesktopUpdateSettings api={api} />
        <section className="backup-settings"><ClockCounterClockwiseIcon aria-hidden /><div><h2>{t("settings.backupAndRestore")}</h2><p>{t("settings.backupsExcludePartnerCredentialsAfterRestoringOtherDevicesMust")}</p><span className="status-dot muted">{t("settings.dataFormatV")}{currentDiagnostics?.schemaVersion ?? "-"} · {backups.length}  {t("settings.availableBackups")}</span>{backups.slice(0, 3).map((backup) => <div className="backup-row" key={backup.backupId}><span>{new Date(backup.createdAt).toLocaleString(currentLocale())} · {(backup.databaseBytes / 1024 / 1024).toFixed(1)} MB</span><button className="button ghost" onClick={() => void restore(backup.backupId)} type="button">{t("common.resume")}</button></div>)}</div><button className="button quiet" onClick={() => void createBackup()} type="button">{t("settings.createBackup")}</button></section>
      </> : null}
      {activeTab === "diagnostics" ? <SystemPanel api={api} diagnostics={currentDiagnostics} interactions={interactions} onIntegrityCheck={checkDatabaseIntegrity} /> : null}
    </div>
  </section>;
}

import { useTheme } from "./useTheme";
import { SetupJourney } from "./Onboarding";
import type { StarterScene } from "../shared/starter-scenes";

function ShellEscape() {
  const desk=useDesk();
  useEffect(()=>{
    const escape=(event:KeyboardEvent)=>{
      if (event.key!=="Escape" || event.defaultPrevented || event.isComposing || desk.mailTarget) return;
      if (desk.modal) {event.preventDefault();desk.setModal(null);desk.setError("");}
      else if (desk.menu) {desk.menu.trigger.focus();desk.setMenu(null);}
      else if (desk.railOpen) desk.showRail(false);
      else if (desk.page!=="chat") desk.go("chat");
      else if (desk.panelOpen) desk.back();
    };
    document.addEventListener("keydown",escape);
    return ()=>document.removeEventListener("keydown",escape);
  },[desk]);
  return null;
}

function ModelConnections({ api }: { api: DigitalLifeApi }) {
  const [order, setOrder] = useState<string[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void api.settings().then(settings => {
      if (live) setOrder(settings.joiModelSources ?? []);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [api]);
  return <div className="desk-native desk-panel desk-settings">
    {failed && <p role="alert">{t("settings.couldNotLoadTheseSettings")}</p>}
    <ModelSourceManager api={api} desktop standalone {...(order ? { leaderOrder: order, onLeaderSaved: setOrder } : {})} />
  </div>;
}

function Management({interactions,appearance}:{interactions:InteractionDto[];appearance:React.ReactNode}) {
  const desk=useDesk();
  const {page,go,api,scheduleTarget}=desk;
  const scheduleTasks = useMemo(() => page === "automations" && desk.data && !desk.offline
    ? scheduleGoals(desk.active) : undefined, [page, desk.data, desk.offline, desk.active]);
  const counts=new Map<string,number>();
  for(const {group} of desk.active) counts.set(group.workbenchId,(counts.get(group.workbenchId)??0)+1);
  const [tab,setTab]=useState<"partners"|"scenarios">("partners");
  return <div className="full">
    <header><button type="button" className="link" onClick={()=>go("chat")}><ArrowLeftIcon/>{t("desk.returnChat")}</button>
    </header>
    {desk.error && !desk.modal && <div role="alert" className="notice">{desk.error}</div>}
    <div className="desk-scroll">
    {page==="archive" ? <DeskArchive/> : page==="agents" ? <PartnerPage desktop api={api} tab={tab} onTabChange={setTab} onManageProviders={()=>go("settings")}/>
        : page==="statistics" ? <StatisticsPage api={api} desktop={{groups:desk.groups,counts,open:group=>{
            desk.open(group);
            if(!group.archived)desk.setDrawer({type:"goals"});
          }}} onOpenGoal={id=>{
            const task=desk.all.find(item=>item.goal?.goalId===id);
            if(task)desk.openTask(task);else desk.home();
          }}/>
        : page==="models" ? <ModelConnections api={api}/>
        : page==="automations" ? <AutomationPanel api={api} groupList={desk.groups} fallbackData={desk.data}
            goalList={scheduleTasks} taskOrder={desk.order}
            {...scheduleTarget} onOpenJoi={desk.home} onGoalBound={() => void desk.reload()}/>
        : <div className="desk-native desk-panel desk-settings"><SettingsPanel key={page} api={api} diagnostics={null} interactions={interactions} initialTab={page==="version" || page==="connections" ? page : "models"} appearance={appearance}/></div>}
    </div>
    <RailFoot/>
  </div>;
}

function useAppearance() {
  const {dark,choose,value,motion,chooseMotion}=useTheme();
  const appearance=<section className="desk-appearance"><div><h2>{t("desk.appearance")}</h2>
    <div className="actions">{(["light","dark","system"] as const).map(theme=><button type="button" aria-pressed={theme===value} key={theme}
      className={"button "+(theme===value?"primary":"quiet")} onClick={()=>choose(theme)}>{t(`desk.${theme}`)}</button>)}</div></div>
    <div role="group" aria-label={t("desk.joiMotion")}>
      <h2>{t("desk.joiMotion")}</h2>
      <div className="actions">{(["system","on","off"] as const).map(mode=><button type="button" aria-pressed={mode===motion}
        key={mode} className={"button "+(mode===motion?"primary":"quiet")} onClick={()=>chooseMotion(mode)}>
        {t(mode === "system" ? "desk.system" : mode === "on" ? "desk.joiMotionOn" : "desk.joiMotionOff")}
      </button>)}</div>
    </div>
  </section>;
  return {appearance,dark,motion};
}

export function ConsoleApp({ api, example }: { api: DigitalLifeApi;example?:StarterScene }) {
  useI18n();
  const [interactions, setInteractions] = useState<InteractionDto[]>([]);
  const [error, setError] = useNotice();
  const [streamState, setStreamState] = useState<"connected" | "connecting" | "reconnecting">("connecting");
  const [modelRuntime, setModelRuntime] = useState<Awaited<ReturnType<DigitalLifeApi["joiRuntime"]>>>();
  const statusInFlight = useRef<Promise<void> | null>(null);
  const load = useCallback((): Promise<void> => {
    if (statusInFlight.current !== null) return statusInFlight.current;
    const pending = Promise.all([api.listInteractions(), api.joiRuntime()])
      .then(([interactionPage, runtime]) => { setInteractions(previous => retainIfEqual(previous, interactionPage.items)); setModelRuntime(previous => retainIfEqual(previous, runtime)); setError(null); setStreamState("connected"); })
      .catch((reason: unknown) => { setError(reason instanceof ApiError ? reason.displayMessage : noticeMessage("settings.couldNotLoadTheLatestStatus")); setStreamState("reconnecting"); })
      .finally(() => {
        if (statusInFlight.current === pending) statusInFlight.current = null;
      });
    statusInFlight.current = pending;
    return pending;
  }, [api, setError]);
  // SSE transport retired (ADR 0009): the console converges state by polling.
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    const interval = setInterval(() => void load(), 2_500);
    return () => { clearTimeout(timer); clearInterval(interval); };
  }, [load]);
  const reconnectStream = () => { setStreamState("connecting"); void load(); };
  const health = modelRuntime?.modelHealth;
  const modelWarning = health === undefined || health.unavailable === 0 ? undefined
    : health.ready > 0
      ? health.recovering > 0 ? t("settings.modelsPartialRecovering") : t("settings.modelsPartialUnavailable")
      : health.recovering > 0 ? t("settings.modelsRecovering") : t("settings.modelsUnavailable");
  const desk=useDesktopController(api,modelRuntime,example);
  const {dark,appearance,motion}=useAppearance();
  const disconnected=desk.offline || !!(desk.current?.goal && desk.workOffline) || streamState==="reconnecting";
  const status=!disconnected && modelWarning ? <button className="model-health-status" type="button" aria-label={modelWarning}
    title={t("settings.openModelSettings")} onClick={()=>desk.go("settings")}><WarningCircleIcon/>{modelWarning}</button> : null;
  return <DesktopContext.Provider value={desk}>
    <DesktopFrame open={desk.panelOpen} dark={dark} motion={motion}>
      <ShellEscape/>
      {desk.page==="connect" ? <SetupJourney api={api} reconnect onComplete={()=>{desk.go("chat");void load();void desk.refresh();desk.focusInput();}}/> :
      desk.page!=="chat" && desk.page!=="create" ? <Management key={desk.page} interactions={interactions} appearance={appearance}/> :
      <div id="shell" className={desk.railOpen?"show-rail":""}>
        <Rail status={status}/>
        {desk.railOpen && <button type="button" className="shade" aria-label={t("desk.close")} onClick={()=>desk.showRail(false)}/>}
        <main>
          <ChatHeader/>
          {disconnected && <div className="notice" role="status"><span>{error ?? t("desk.disconnected")}</span>
            <button type="button" className="pill" aria-label={t("settings.reconnectStatusUpdates")} onClick={()=>{reconnectStream();void desk.refresh();}}>
              <ArrowClockwiseIcon/>{t("desk.reconnect")}
            </button></div>}
          {desk.error && !desk.modal && <div className="notice" role="alert">{desk.error}<button className="icon" type="button" aria-label={t("desk.close")} onClick={()=>desk.setError("")}><XIcon/></button></div>}
          {desk.page==="create" ? <CreateGroup/> : <ChatTimeline/>}
        </main>
        {desk.panelOpen && <ChatDrawer/>}
      </div>}
      <MailboxHost/>
      {desk.menu && <ChatMenu menu={desk.menu}/>}
      {desk.modal && <ChatDialog key={desk.modal.kind} modal={desk.modal}/>}
    </DesktopFrame>
  </DesktopContext.Provider>;
}
