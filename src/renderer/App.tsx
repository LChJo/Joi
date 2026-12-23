import { t, useI18n, noticeMessage, translateNotice, type MessageNotice } from "./i18n";
import type { StarterScene } from "../shared/starter-scenes";
import { useEffect, useState } from "react";

import { createApi, type DigitalLifeApi } from "./api";
import { ConsoleApp } from "./Console";
import { AccessScreen, SetupJourney, Stage } from "./Onboarding";

type BootState =
  | { kind: "booting" }
  | { api?: DigitalLifeApi; kind: "error"; message: MessageNotice }
  | { api: DigitalLifeApi; kind: "login" }
  | { api: DigitalLifeApi; kind: "setup" }
  | { api: DigitalLifeApi; kind: "ready"; example?:StarterScene };

function Booting() {
  useI18n();
  return <Stage page="loading" mood="thinking">
    <h1>{t("desk.starting")}</h1><p role="status">{t("desk.startingHint")}</p><div className="progress"><i/></div>
  </Stage>;
}

function BootError({ message, retry }: { message: MessageNotice; retry: () => void }) {
  useI18n();
  return <Stage page="error">
    <h1>{t("onboarding.somethingWentWrong")}</h1><p role="alert">{translateNotice(message)}</p>
    <button className="pill primary next" onClick={retry} type="button">{t("onboarding.tryAgain")}</button>
  </Stage>;
}

export function App() {
  useI18n();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<BootState>({ kind: "booting" });

  useEffect(() => {
    let current = true;
    void createApi().then(({ api, configured, desktop }) => {
      if (!current) return;
      setState(configured ? (desktop ? { api, kind: "ready" } : { api, kind: "login" }) : desktop
        ? { api, kind: "setup" }
        : { api, kind: "error", message: noticeMessage("onboarding.completeTheInitialSetupInTheDesktopWindow") });
    }).catch(() => {
      if (!current) return;
      setState({ kind: "error", message: noticeMessage("onboarding.cannotConnectToTheLocalServiceMakeSureJoi") });
    });
    return () => { current = false; };
  }, [attempt]);

  if (state.kind === "booting") return <Booting />;
  if (state.kind === "error") return <BootError message={state.message} retry={() => { setState({ kind: "booting" }); setAttempt((value) => value + 1); }} />;
  if (state.kind === "login") return <AccessScreen api={state.api} onAuthenticated={() => setState({ api: state.api, kind: "ready" })} />;
  if (state.kind === "setup") return <SetupJourney api={state.api} onComplete={example => setState({ api: state.api, kind: "ready", ...(example ? {example}:{}) })} />;
  return <ConsoleApp api={state.api} {...(state.example?{example:state.example}:{})} />;
}
