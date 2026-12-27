import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DigitalLifeApi } from "./api";
import type { WorkbenchArtifactDto } from "../shared/joi";
import { reportFileKey } from "./report-file-cache";
import { ArtifactRow } from "./ArtifactRow";
import type { ChatReport } from "../shared/desktop-chat";
import { t } from "./i18n";
import type { DeskTask } from "./desktop-tasks";
import { Face, Badge } from "./ChatIdentity";
import { MessageImages } from "./MessageImage";
import { SafeMarkdown } from "./SafeMarkdown";
import { ResultExportMenu } from "./ResultExportMenu";
import { useDesk } from "./useDesktopChat";
import { useHorizontalSelection } from "./useHorizontalSelection";

export function ReportBasis({ report }: { report: ChatReport }) {
  const [expanded, setExpanded] = useState(false);
  const entries = report.contributions;
  if (!entries?.some(item => item.name && (item.summary || item.title))) return null;
  return (
    <details className="joi-decision" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary onClick={() => setExpanded(!expanded)}>
        {t("desk.reportBasis")}
        <CaretDownIcon />
      </summary>
      {expanded && entries.map((item, i) => item.name && (item.summary || item.title) && (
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

interface ReportFilesProps {
  report: ChatReport;
  workbenchId: string;
  defer?: boolean;
}

export function ReportFiles(props: ReportFilesProps) {
  if (!props.report.hasFiles || !props.report.resultId) return null;
  const publication = reportFileKey(props.workbenchId, props.report);
  return <PublishedFiles key={publication} publication={publication} {...props} />;
}

function PublishedFiles({ publication, report, workbenchId, defer }: ReportFilesProps & { publication: string }) {
  const { reportFiles } = useDesk();
  const { goalId, resultId } = report;
  const surface = defer ? "timeline" : "drawer";
  const [current, show] = useState(() => reportFiles.resume(publication, surface));
  const [target, move] = useState<string[] | null>(() => current ? null : []);
  const [failed, fail] = useState(false);
  const marker = useRef<HTMLSpanElement>(null);
  // A restored page must contribute its height before the timeline restores the scroll position.
  const [visible, reveal] = useState(!!current || !defer || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!marker.current || visible) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        reveal(true);
      }
    }, { root: marker.current.closest("#stream"), rootMargin: "250px 0px" });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !target || failed) return;
    let alive = true;
    void reportFiles.read(publication, goalId, resultId, target.at(-1))
      .then(page => {
        if (!alive) return;
        reportFiles.remember(publication, surface, target, page);
        show({ page, cursors: target });
        move(null);
      })
      .catch(() => {
        if (alive) fail(true);
      });
    return () => { alive = false; };
  }, [visible, target, failed, reportFiles, publication, goalId, resultId, surface]);
  if (!visible) return <span aria-hidden="true" ref={marker} />;
  if (!current && !failed) return null;
  const cursors = current?.cursors ?? [];
  const next = current?.page.nextCursor;
  const navigate = (path: string[]) => {
    fail(false);
    move(path);
  };
  return (
    <div className="report-files" aria-busy={!!target && !failed}>
      {current?.page.items.map((file) => (
        <ReportFile key={file.artifactId ?? file.name} file={file} goalId={goalId} workbenchId={workbenchId} />
      ))}
      {failed && (
        <span role="alert" className="file-warning">
          {t("home.artifactPageFailed")}
          <button className="link" type="button" onClick={() => fail(false)}>
            {t("common.retry")}
          </button>
        </span>
      )}
      {(cursors.length > 0 || next) && (
        <div className="actions report-pager">
          <button type="button" className="link" disabled={!cursors.length} onClick={() => navigate(cursors.slice(0, -1))}>
            {t("common.previousPage")}
          </button>
          <button type="button" className="link" disabled={!next} onClick={() => next && navigate([...cursors, next])}>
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
  const { api, group } = useDesk();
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
  if (result?.key === key && result.body) return (
    <MessageImages api={api} workbenchId={workbenchId ?? group?.workbenchId ?? ""}
      source={workId ? "WORK" : runId ? "RUN" : "GOAL"} sourceId={workId ?? runId ?? goalId}>
      <SafeMarkdown>{result.body}</SafeMarkdown>
    </MessageImages>
  );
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

function ContributionRow({ goalId, workbenchId, item }: { goalId: string; workbenchId: string; item: Contribution }) {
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
          <MemberResult goalId={goalId} workbenchId={workbenchId} workResultId={item.workResultId} summary={item.summary} />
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

const REPORT_VERSION_COUNT = 99;

export function ReportVersions({ reports, selected, onSelect }: {
  reports: ChatReport[];
  selected: ChatReport;
  onSelect: (report: ChatReport) => void;
}) {
  const strip = useHorizontalSelection<HTMLDivElement>(selected.resultId, reports.length);
  if (reports.length < 2) return null;
  // The conversation and continuation target use the full chronological history.
  const recent = reports.slice(-REPORT_VERSION_COUNT).reverse();
  return (
    <div className="tabs report-versions" ref={strip} role="group" aria-label={t("desk.reportName")}>
      {recent.map(version => (
        <button
          type="button"
          key={version.resultId}
          aria-pressed={version.resultId === selected.resultId}
          onClick={() => onSelect(version)}
        >
          v{version.version}
        </button>
      ))}
    </div>
  );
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
            <MessageImages api={api} workbenchId={task.group.workbenchId} source="GOAL" sourceId={report.goalId}>
              <SafeMarkdown>{body}</SafeMarkdown>
            </MessageImages>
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
            <ContributionRow key={item.workResultId ?? i} item={item} goalId={report.goalId} workbenchId={task.group.workbenchId} />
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
