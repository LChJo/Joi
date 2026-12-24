import { noticeMessage, t, useI18n, useNotice } from "./i18n";
import {
  ArrowRightIcon,
  CaretDownIcon,
  CheckCircleIcon,
  LockKeyIcon,
  MoonIcon,
  ShieldCheckIcon,
  SunIcon,
} from "@phosphor-icons/react";
import { type CSSProperties, type ReactNode, type SyntheticEvent, useEffect, useState } from "react";
import { ADMIN_PASSWORD_MIN_LENGTH } from "../shared/product";
import { starterRoles, starterRoleFor, starterScenes, type StarterScene } from "../shared/starter-scenes";
import { ModelSourceSetup } from "./JoiHome";
import { ApiError, type DigitalLifeApi } from "./api";
import { LanguageSelector } from "./LanguageSelector";
import { Face, JoiArt, Wordmark } from "./ChatIdentity";
import { SplitHandle } from "./SplitHandle";
import { usePanelSizes } from "./usePanelSizes";
import { useTheme } from "./useTheme";

interface StageProps {
  mood?: string;
  title?: string;
  sub?: string;
  step?: 1 | 2;
  scene?: StarterScene;
  children: ReactNode;
  page: "setup" | "login" | "loading" | "error";
}

export function Stage({ mood = "idle", title, sub, step, scene, children, page }: StageProps) {
  useI18n();
  const { dark, choose } = useTheme();
  const sizes = usePanelSizes(false);
  const team = scene?.roles ?? [];
  return (
    <div className={"desktop-ui" + (dark ? " dark" : "")}>
      <main className={"journey " + page} style={{ "--panel-width": String(sizes.journey.value) + "px" } as CSSProperties}>
        <section className="visual-field" id="journey-art" aria-label={t("onboarding.aboutJoi")}>
          <div className="wordmark">
            <Wordmark />
          </div>
          <div className="illustration">
            <div className={`constellation ${team.length ? "orbit" : "solo"} team${String(team.length)}`}>
              <div className="track" />
              <div className="track inner" />
              <JoiArt size={192} mood={mood} />
              {team.map((role, i) => (
                <span key={role} className={"satellite p" + String(i)}>
                  <Face id={"scenario_starter_" + role} size={56} />
                </span>
              ))}
            </div>
            <div className="scene-copy">
              <b>{title ?? t("desk.introduce")}</b>
              <p>{sub ?? t("desk.introduceHint")}</p>
            </div>
          </div>
          <SplitHandle {...sizes.journey} />
        </section>
        <section className="setup-panel">
          <div className="journey-top">
            {step && (
              <div className="setup-steps">
                <span className={step === 1 ? "active" : ""}>
                  {step === 2 ? <CheckCircleIcon /> : 1} {t("desk.localSetup")}
                </span>
                <i />
                <span className={step === 2 ? "active" : ""}>2 {t("desk.connect")}</span>
              </div>
            )}
            <span className="spacer" />
            <button
              className="icon"
              type="button"
              aria-label={t("desk.appearance")}
              onClick={() => choose(dark ? "light" : "dark")}
            >
              {dark ? <SunIcon /> : <MoonIcon />}
            </button>
          </div>
          <div className="journey-inner">
            <div className="mini-joi">
              <JoiArt size={74} mood={mood} />
            </div>
            {children}
          </div>
          <div className="journey-bottom">
            <span>{import.meta.env.JOI_VERSION && "Joi · v" + String(import.meta.env.JOI_VERSION)}</span>
            <LanguageSelector />
          </div>
        </section>
      </main>
    </div>
  );
}

function Password({
  confirmation = false,
  login = false,
  value,
  change,
}: {
  confirmation?: boolean;
  login?: boolean;
  value: string;
  change: (v: string) => void;
}) {
  return (
    <label className="fake-field">
      {t(confirmation ? "onboarding.confirmPassword" : "onboarding.adminPassword")}
      <span className="secret-btn">
        <LockKeyIcon aria-hidden />
        <input
          type="password"
          minLength={ADMIN_PASSWORD_MIN_LENGTH}
          autoFocus={!confirmation}
          required
          value={value}
          autoComplete={login ? "current-password" : "new-password"}
          onChange={(event) => change(event.target.value)}
        />
      </span>
    </label>
  );
}

export function AccessScreen({ api, onAuthenticated }: { api: DigitalLifeApi; onAuthenticated: () => void }) {
  useI18n();
  const [password, setPassword] = useState("");
  const [error, setError] = useNotice();
  const [busy, setBusy] = useState(false);
  const submit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const grant = await api.login(password);
      api.setCsrfToken(grant.csrfToken);
      onAuthenticated();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.displayMessage : noticeMessage("onboarding.verificationFailedTryAgain"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stage page="login" mood={password ? "private" : "idle"} title={t("desk.pickUp")} sub={t("desk.pickUpHint")}>
      <h1>{t("desk.welcomeBack")}</h1>
      <p>{t("onboarding.enterTheAdminPasswordSavedDuringSetup")}</p>
      <form className="journey-password" onSubmit={(event) => void submit(event)}>
        <Password login value={password} change={setPassword} />
        {error && (
          <p className="issue" role="alert">
            {error}
          </p>
        )}
        <button className="pill primary next" disabled={busy} type="submit">
          {t(busy ? "onboarding.joiIsChecking" : "onboarding.backToJoi")}
          <ArrowRightIcon />
        </button>
      </form>
    </Stage>
  );
}

function LocalAccess() {
  return (
    <details className="local-info">
      <summary>
        <ShieldCheckIcon />
        {t("desk.localOnly")}
        <CaretDownIcon />
      </summary>
      <p>{t("desk.deviceHelp")}</p>
    </details>
  );
}

export interface JourneyProps {
  api: DigitalLifeApi;
  onComplete: (scene?: StarterScene) => void;
  reconnect?: boolean;
}

export function SetupJourney({ api, onComplete, reconnect = false }: JourneyProps) {
  useI18n();
  const [step, setStep] = useState<"local" | "connect" | "ready">(reconnect ? "connect" : "local");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saved, lock] = useState(false);
  const [error, setError] = useNotice();
  const [busy, wait] = useState(false);
  const [checking, check] = useState(false);
  const [scene, pick] = useState<StarterScene>(starterScenes[3]);
  const [installed, count] = useState<number>();
  const [retrying, retry] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!saved) return;
    let dead = false;
    void api
      .listPartners()
      .then((result) => {
        if (!dead)
          count(
            new Set(
              result.items
                .filter((p) => p.status === "ACTIVE")
                .map((p) => starterRoleFor(p.partnerId))
                .filter(Boolean),
            ).size,
          );
      })
      .catch(() => {
        if (!dead) count(0);
      });
    return () => {
      dead = true;
    };
  }, [api, saved, revision]);
  const retryInstall = async () => {
    retry(true);
    try {
      await api.ensureStarters();
    } catch {
      setError(noticeMessage("desk.installHint"));
    } finally {
      retry(false);
      refresh((i) => i + 1);
    }
  };
  const savePassword = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || saved) return;
    if (password !== confirmation) {
      setError(noticeMessage("onboarding.thePasswordsDoNotMatch"));
      return;
    }
    wait(true);
    setError(null);
    try {
      await api.setup(password);
      setPassword("");
      setConfirmation("");
      lock(true);
      setStep("connect");
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.displayMessage : noticeMessage("onboarding.couldNotSaveThePasswordTryAgain"));
    } finally {
      wait(false);
    }
  };
  const connected = async () => {
    try {
      const runtime = await api.joiRuntime();
      if (runtime.configured && (runtime.status === "READY" || !!runtime.modelHealth?.ready)) {
        setError(null);
        if (reconnect) onComplete();
        else setStep("ready");
      } else setError(noticeMessage("desk.noSource"));
    } catch {
      setError(noticeMessage("desk.noSource"));
    }
  };
  const issue = error && (
    <p className="issue" role="alert">
      {error}
    </p>
  );
  const complete = installed === Object.keys(starterRoles).length;
  const hint = complete ? t("desk.installed", { n: starterScenes.length, people: installed }) : installed === undefined ? t("desk.loading") : t("desk.installHint");
  const retryButton = !complete && installed !== undefined && (
    <button type="button" disabled={retrying} className="link starter-retry" onClick={() => void retryInstall()}>
      {t("desk.retryInstall")}
    </button>
  );
  return (
    <Stage
      page="setup"
      mood={step === "ready" ? "ready" : checking ? "thinking" : password || confirmation ? "private" : "idle"}
      title={t(step === "ready" ? "desk.ready" : step === "connect" ? "desk.modelTitle" : "desk.introduce")}
      sub={t(step === "ready" ? "desk.readyHint" : step === "connect" ? "desk.modelHint" : "desk.introduceHint")}
      {...(step === "ready" ? { scene } : { step: step === "local" ? (1 as const) : (2 as const) })}
    >
      {step === "local" ? (
        <>
          <h1>{t(saved ? "desk.passSaved" : "desk.passTitle")}</h1>
          <p>{t("desk.passHint", { n: ADMIN_PASSWORD_MIN_LENGTH })}</p>
          {saved ? (
            <>
              <div className="installed">
                <span className="team-faces">
                  {["lime", "mint", "note", "route"].map((role) => (
                    <Face key={role} id={"scenario_starter_" + role} size={27} />
                  ))}
                </span>
                <span>{hint}</span>
              </div>
              {retryButton}
              {issue}
              <LocalAccess />
              <button className="pill primary next" type="button" onClick={() => setStep("connect")}>
                {t("desk.next")}
                <ArrowRightIcon />
              </button>
            </>
          ) : (
            <form className="journey-password" onSubmit={(e) => void savePassword(e)}>
              <Password value={password} change={setPassword} />
              <Password confirmation value={confirmation} change={setConfirmation} />
              {issue}
              <LocalAccess />
              <button className="pill primary next" disabled={busy} type="submit">
                {t(busy ? "settings.saving" : "onboarding.saveAndContinue")}
                <ArrowRightIcon />
              </button>
            </form>
          )}
        </>
      ) : step === "connect" ? (
        <>
          <ModelSourceSetup
            api={api}
            changed={connected}
            journey={{ back: () => setStep("local"), skip: () => onComplete(), checking: check, reconnect }}
          />
          {issue}
        </>
      ) : (
        <>
          <div className="connected">
            <CheckCircleIcon />
            {t("desk.modelConnected")}
          </div>
          <h1>{t("desk.canTalk")}</h1>
          <p>{hint}</p>
          {retryButton}
          {issue}
          <div className="scene-pick">
            {starterScenes.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === scene.id}
                className={item.id === scene.id ? "active" : ""}
                onClick={() => pick(item)}
              >
                {t(`starters.${item.id}.title`)}
              </button>
            ))}
          </div>
          <div className="try-scene">
            {scene.roles.map((role) => (
              <div key={role}>
                <Face id={"scenario_starter_" + role} size={50} />
                <b>{starterRoles[role][0]}</b>
                <small>{t(`starters.${role}.duty`)}</small>
              </div>
            ))}
          </div>
          <div className="scene-sample">{t(`starters.${scene.id}.example`)}</div>
          <button type="button" className="pill primary next" onClick={() => onComplete(scene)}>
            {t("desk.openExample")}
            <ArrowRightIcon />
          </button>
          <button type="button" className="link skip" onClick={() => onComplete()}>
            {t("desk.startBlank")}
          </button>
        </>
      )}
    </Stage>
  );
}
