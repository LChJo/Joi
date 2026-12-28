import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { useEffect, useId, useState } from "react";
import type { GoalReplyHistoryEntry, JoiGoalDetailDto } from "../shared/joi";
import { taskRequestText, visibleMessageText } from "./desktop-tasks";
import { t } from "./i18n";
import { useDesk } from "./useDesktopChat";

const TEMPORARY_DISPLAY_LIMIT = 30;
const labels = { ADDITION: "chat.goalAddition", REVISION: "chat.goalRevision", LESSON: "chat.goalLesson" } as const;

function Requirement({ entry, inline }: { entry: GoalReplyHistoryEntry; inline?: boolean }) {
  const { replyState, makeTemporary } = useDesk();
  const textId = useId();
  const state = replyState(entry);
  const label = <strong>{t(labels[entry.kind])} {entry.sequence}</strong>;
  const action = state === "moved" ? (
    inline && <span className="reply-temporary">{t("desk.temporaryRequirements")}</span>
  ) : (
    <button type="button" aria-describedby={textId} disabled={state === "saving"} title={t("chat.makeOneTime")}
      onClick={() => void makeTemporary(entry.sequence)}>
      {t(state === "saving" ? "desk.busy" : "desk.makeTemporary")}
    </button>
  );
  const error = state === "failed" && <p role="alert">{t("chat.historyMoveFailed")}</p>;
  if (inline) return (
    <div className="reply-requirement">
      <span>{label} <span id={textId}>{entry.text}</span></span>
      {action}
      {error}
    </div>
  );
  return (
    <li>
      <div className="requirement-heading">{label}{action}</div>
      <p id={textId}>{entry.text}</p>
      {error}
    </li>
  );
}

export function ReplyRequirements({ entries }: { entries: GoalReplyHistoryEntry[] | undefined }) {
  if (!entries?.length) return null;
  return (
    <div className="reply-requirements" role="group" aria-label={t("chat.goalRequirementHistory")}>
      {entries.map(entry => <Requirement key={entry.sequence} entry={entry} inline />)}
    </div>
  );
}

export function TaskRequirements() {
  const { api, current, scoped, replyState, available } = useDesk();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(value => value + 1);
  const goal = current?.goal;
  const goalId = goal?.goalId;
  const [detail, setDetail] = useState<JoiGoalDetailDto>();
  const [failed, setFailed] = useState(false);
  // Feed snapshots also change for unrelated work. Only a change to this goal's history needs a fresh summary.
  const historyKey = JSON.stringify([goal?.requirementHistory, goal?.executionHistory]);
  useEffect(() => {
    if (!goalId) return;
    let active = true;
    void api.joiGoalDetail(goalId, { view: "summary" }).then(next => {
      if (!active) return;
      if (next.goalId === goalId) setDetail(next);
      setFailed(next.goalId !== goalId);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [api, goalId, historyKey, revision]);

  if (!current || !goal) return (
    <div className="drawer-body"><p>{t(available.length ? "desk.noTaskRequirements" : "desk.taskEmpty")}</p></div>
  );
  const original = visibleMessageText(taskRequestText(current, scoped?.task.original ?? ""));
  const history = detail?.replyHistory;
  const oneTime = (entry: GoalReplyHistoryEntry) => replyState(entry) === "moved";
  const changes = history?.filter(entry => !oneTime(entry)) ?? goal.requirementHistory ?? [];
  const temporary = (history?.filter(oneTime) ?? goal.executionHistory ?? []).slice(-TEMPORARY_DISPLAY_LIMIT);
  const legacy = (text: string) => <li key={text}><p>{text}</p></li>;
  return (
    <div className="drawer-body task-requirements" aria-label={t("desk.requirements")}>
      <section>
        <div className="requirement-heading">
          <h3>{t("desk.overallTask")}</h3>
          <button type="button" className="requirement-refresh" aria-label={t("chat.refresh")} title={t("chat.refresh")} onClick={refresh}>
            <ArrowClockwiseIcon aria-hidden />
          </button>
        </div>
        <p>{original || visibleMessageText(detail?.fullTitle) || goal.title || current.title}</p>
      </section>
      <section>
        <h3>{t("chat.goalRequirementHistory")}</h3>
        {failed && (
          <p role="alert">{t("home.goalDetailLoadFailed")} <button type="button" onClick={refresh}>{t("desk.retry")}</button></p>
        )}
        {!failed && !detail && <p role="status">{t("desk.loading")}</p>}
        {changes.length ? (
          <ol aria-label={t("chat.goalRequirementHistory")}>
            {changes.map(entry => typeof entry === "string" ? legacy(entry)
              : <Requirement key={entry.sequence} entry={entry} />)}
          </ol>
        ) : detail && <p className="requirement-empty">{t("desk.noRequirementChanges")}</p>}
      </section>
      {temporary.length > 0 && (
        <section>
          <h3>{t("desk.temporaryRequirements")}</h3>
          <ol aria-label={t("desk.temporaryRequirements")} aria-live="polite">
            {temporary.map(entry => typeof entry === "string" ? legacy(entry)
              : <Requirement key={entry.sequence} entry={entry} />)}
          </ol>
        </section>
      )}
    </div>
  );
}
