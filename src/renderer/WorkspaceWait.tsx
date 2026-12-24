import { useEffect, useState } from "react";
import type { WorkspaceWaitDto } from "../shared/joi.js";
import { t, useI18n } from "./i18n.js";

export function WorkspaceWait({
  wait, detailed = false, grouped = false,
}: { wait: WorkspaceWaitDto; detailed?: boolean; grouped?: boolean }) {
  const { locale } = useI18n();
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const minutes = Math.max(0, Math.floor((now - Date.parse(wait.waitingSince)) / 60_000));
  const label = t(wait.reason === "WORKSPACE_WRITE" ? "home.waitingToWrite" : "home.waitingForWorkspaceReadAccess");
  return <span>
    {!grouped && label + " · "}{t("home.workspaceWaitElapsed", { minutes: Number.isFinite(minutes) ? String(minutes) : "—" })}
    {wait.queuePosition === undefined ? null : ` · ${t("home.workspaceWaitPosition", { position: String(wait.queuePosition) })}`}
    {!detailed ? null : <>
      {!grouped && wait.blockers.map(blocker => <span key={`${blocker.kind}:${blocker.workId}`}><br />{t("home.workspaceBlockedBy", { title: blocker.title ?? t("home.workspaceAnotherTask") })}
        {blocker.kind === "QUARANTINE" ? ` · ${t("home.workspaceQuarantined")}` : null}</span>)}
      {wait.blockerCount <= wait.blockers.length ? null : <span><br />{t("home.workspaceMoreBlockers", { count: String(wait.blockerCount - wait.blockers.length) })}</span>}
      <br />{wait.lastProgressAt === undefined || !Number.isFinite(Date.parse(wait.lastProgressAt)) ? t("home.workspaceProgressUnavailable")
        : t("home.workspaceLastProgress", { time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(wait.lastProgressAt)) })}
    </>}
  </span>;
}
