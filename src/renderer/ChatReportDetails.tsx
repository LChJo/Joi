import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";
import type { DigitalLifeApi } from "./api";
import type { WorkbenchArtifactDto } from "../shared/joi";
import type { GoalArtifactPageDto } from "../shared/goal-artifacts";
import { ArtifactRow } from "./ArtifactRow";
import type { ChatReport } from "../shared/desktop-chat";
import { t } from "./i18n";
import type { DeskTask } from "./desktop-tasks";
import { Face, Badge } from "./ChatIdentity";
import { SafeMarkdown } from "./SafeMarkdown";
import { ResultExportMenu } from "./ResultExportMenu";
import { useDesk } from "./useDesktopChat";

export function ReportBasis({ report }: { report: ChatReport }) {
  const entries = report.contributions?.filter((item) => item.name && (item.summary || item.title));
  if (!entries?.length) return null;
  return (
    <details className="joi-decision">
      <summary>
        {t("desk.reportBasis")}
        <CaretDownIcon />
      </summary>
      {entries.map((item, i) => (
        <p key={i}>
          <strong>{item.name}</strong> · {item.summary || item.title}
        </p>
      ))}
    </details>
  );
}

function ReportFile({ goalId, workbenchId, file }: { goalId: string; workbenchId: string; file: WorkbenchArtifactDto }) {
  const { api } = useDesk();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <ArtifactRow file={file} desktop={api.desktop} onOpen={async (artifactId, mode) => {
        setFailed(false);
        try {
          await api.openWorkbenchArtifact(workbenchId, { mode, source: "GOAL", sourceId: goalId, artifactId });
        } catch {
          setFailed(true);
        }
      }} />
      {failed && (
        <small role="alert" className="file-warning">
          {t("desk.fileUnavailable")}
        </small>
      )}
    </>
  );
}

/** Pages are tied to a published version, including while another round of this task runs. */
export function ReportFiles({ report, workbenchId }: { report: ChatReport; workbenchId: string }) {
  const { api } = useDesk();
  const [cursors, move] = useState<string[]>([]);
  const [attempt, retry] = useState(0);
  const [data, loaded] = useState<{ cursor?: string; page?: GoalArtifactPageDto }>();
  const cursor = cursors.at(-1);
  const { goalId, resultId, hasFiles } = report;
  useEffect(() => {
    if (!hasFiles || !resultId) return;
    let alive = true;
    const key = cursor === undefined ? {} : { cursor };
    void api
      .joiGoalArtifacts(goalId, { resultId, ...key })
      .then((page) => {
        if (alive) loaded({ ...key, page });
      })
      .catch(() => {
        if (alive) loaded(key);
      });
    return () => {
      alive = false;
    };
  }, [api, hasFiles, resultId, goalId, cursor, attempt]);
  if (!hasFiles || !resultId || !data || cursor !== data.cursor) return null;
  const { page } = data;
  if (!page)
    return (
      <span role="alert" className="file-warning">
        {t("home.artifactPageFailed")}
        <button
          className="link"
          type="button"
          onClick={() => {
            loaded(undefined);
            retry((n) => n + 1);
          }}
        >
          {t("common.retry")}
        </button>
        {cursor && (
          <button className="link" type="button" onClick={() => move([])}>
            {t("common.previousPage")}
          </button>
        )}
      </span>
    );
  const next = page.nextCursor;
  return (
    <div className="report-files">
      {page.items.map((file) => (
        <ReportFile key={file.artifactId ?? file.name} file={file} goalId={goalId} workbenchId={workbenchId} />
      ))}
      {(cursor ?? next) && (
        <div className="actions report-pager">
          <button type="button" className="link" disabled={!cursor} onClick={() => move(cursors.slice(0, -1))}>
            {t("common.previousPage")}
          </button>
          <button type="button" className="link" disabled={!next} onClick={() => next && move([...cursors, next])}>
            {t("common.nextPage")}
          </button>
        </div>
      )}
    </div>
  );
}

type Contribution = NonNullable<ChatReport["contributions"]>[number];

/** Read the same run as the conversation pane. A long message can span multiple pages. */
async function lastMemberMessage(
  api: DigitalLifeApi, workbenchId: string, agentId: string, goalId: string, runId: string, active: () => boolean,
) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  let previous: string | undefined;
  const pieces: string[] = [];
  do {
    const page = await api.agentConversation(workbenchId, agentId, {
      goalId, runId, latest: true, view: "messages", ...(cursor ? { cursor } : {}),
    });
    for (let i = page.items.length - 1; i >= 0; i--) {
      const entry = page.items[i];
      if (entry?.role !== "AGENT" || entry.kind !== "MARKDOWN" || entry.text === undefined) continue;
      if (previous ? entry.entryId !== previous : !entry.text.trim()) continue;
      pieces.push(entry.text);
      const chunk = /^(?:terminal:)?agent_entry:.*:(\d+)$/u.exec(entry.entryId);
      if (!chunk || Number(chunk[1]) === 0) return pieces.reverse().join("");
      previous = entry.entryId.slice(0, entry.entryId.lastIndexOf(":") + 1) + String(Number(chunk[1]) - 1);
    }
    cursor = page.nextCursor;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  } while (active());
  return undefined;
}

interface MemberResultProps {
  goalId: string;
  workbenchId?: string;
  agentId?: string | undefined;
  workResultId?: string | undefined;
  workId?: string | undefined;
  runId?: string | undefined;
  summary?: string | undefined;
}

export function MemberResult({ goalId, workbenchId, agentId, workResultId, workId, runId, summary }: MemberResultProps) {
  const { api } = useDesk();
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; body?: string }>();
  const canRead = Boolean(workResultId) || Boolean(goalId && workbenchId && agentId && runId);
  const key = JSON.stringify([goalId, workbenchId, agentId, workId, runId, workResultId, attempt]);
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    async function read() {
      if (goalId && workbenchId && agentId && runId) {
        const text = await lastMemberMessage(api, workbenchId, agentId, goalId, runId, () => current)
          .catch((error: unknown) => {
            if (!workResultId) throw error;
            return undefined;
          });
        if (text || !current) return text;
      }
      // Published report contributions can have a result id but no conversation locator.
      if (!workResultId) return "";
      const value = await api.chatConclusion(goalId, workResultId);
      const matches = value.goalId === goalId && value.workResultId === workResultId
        && (!workId || value.workId === workId) && (!runId || value.runId === runId);
      return matches ? value.body : undefined;
    }
    void read().then(body => {
      if (current) setResult(body === undefined ? { key } : { key, body });
    }).catch(() => {
      if (current) setResult({ key });
    });
    return () => { current = false; };
  }, [api, key, canRead, goalId, workbenchId, agentId, workId, runId, workResultId]);

  if (canRead && result?.key !== key) return <p role="status">{t("desk.loading")}</p>;
  if (result?.key === key && result.body) return <SafeMarkdown>{result.body}</SafeMarkdown>;
  const failed = result?.key === key && result.body === undefined;
  return (
    <>
      {failed && <p role="alert" className="member-result-error">
        {t("desk.conclusionError")} <button type="button" onClick={() => retry(n => n + 1)}>{t("desk.retry")}</button>
      </p>}
      {summary ? <><small>{t("desk.conclusionPreview")}</small><p><SafeMarkdown preview>{summary}</SafeMarkdown></p></>
        : !failed && <p>{t("desk.conclusionEmpty")}</p>}
    </>
  );
}

function ContributionRow({ goalId, item }: { goalId: string; item: Contribution }) {
  const [expanded, expand] = useState(false);
  return (
    <div className="contribution">
      <button className="row" type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <Face id={item.partnerId} size={30} />
        <span className="grow">
          <strong>{item.title}</strong>
          <small>{item.name}</small>
        </span>
        {expanded ? <CaretDownIcon aria-hidden /> : <CaretRightIcon aria-hidden />}
      </button>
      {expanded && (
        <div className="desk-native joi-md contribution-copy">
          <MemberResult goalId={goalId} workResultId={item.workResultId} summary={item.summary} />
        </div>
      )}
    </div>
  );
}

function useReport(task: DeskTask, report: ChatReport) {
  const { api } = useDesk();
  const { resultId, goalId } = report;
  const [load, refresh] = useState(0);
  const [snapshot, settle] = useState<{ goalId: string; resultId: string; body: string }>();
  useEffect(() => {
    if (!resultId) return;
    let active = true;
    const finish = (body: string) => {
      if (active) settle({ goalId, resultId, body });
    };
    void api
      .joiGoalResult(goalId, resultId)
      .then((result) => finish(result.goalId === goalId && result.resultId === resultId ? result.body : ""))
      .catch(() => finish(""));
    return () => {
      active = false;
    };
  }, [api, resultId, goalId, load]);
  const body = resultId
    ? snapshot?.resultId === resultId && snapshot.goalId === goalId
      ? snapshot.body
      : undefined
    : (task.goal?.completionSummary ?? report.summary);
  return {
    body,
    retry: () => {
      settle(undefined);
      refresh((n) => n + 1);
    },
  };
}

export function ReportContent({ task, report, children }: { task: DeskTask; report: ChatReport; children?: ReactNode }) {
  const { api, locale } = useDesk();
  const { body, retry } = useReport(task, report);
  const [expanded, expand] = useState(false);
  const sources = report.contributions ?? [];
  useEffect(() => {
    if (!expanded) return;
    const closeExport = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        expand(false);
      }
    };
    document.addEventListener("keydown", closeExport, true);
    return () => document.removeEventListener("keydown", closeExport, true);
  }, [expanded]);
  return (
    <article className="report-detail">
      <div className="report-caption">
        <small>{t("desk.reportSource", { name: task.group.name, version: report.version })}</small>
        <time dateTime={report.completedAt}>{new Date(report.completedAt).toLocaleDateString(locale)}</time>
      </div>
      <h2>{task.title}</h2>
      {report.status === "COMPLETED_WITH_GAPS" && <Badge state="gaps" />}
      <h3>{t("desk.reportBody")}</h3>
      {body === undefined ? (
        <p role="status">{t("desk.loading")}</p>
      ) : body ? (
        <div className="desk-native">
          <div className="joi-md">
            <SafeMarkdown>{body}</SafeMarkdown>
          </div>
        </div>
      ) : (
        <p role="alert">
          {t("desk.emptyReport")}{" "}
          {report.resultId && (
            <button className="link" type="button" onClick={retry}>
              {t("desk.retry")}
            </button>
          )}
        </p>
      )}
      {report.hasFiles && (
        <>
          <h3>{t("desk.reportFiles")}</h3>
          <ReportFiles key={report.resultId} report={report} workbenchId={task.group.workbenchId} />
        </>
      )}
      {sources.length > 0 && (
        <>
          <h3>{t("desk.reportTeam")}</h3>
          {sources.map((item, i) => (
            <ContributionRow key={item.workResultId ?? i} item={item} goalId={report.goalId} />
          ))}
        </>
      )}
      <div className="actions report-origin">
        {children}
        {report.resultId && body && (
          <ResultExportMenu
            api={api}
            goalId={report.goalId}
            resultId={report.resultId}
            body={body}
            label={t("desk.reportExport")}
            expanded={expanded}
            onExpanded={expand}
          />
        )}
      </div>
    </article>
  );
}
