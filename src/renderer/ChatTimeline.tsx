import {
  CaretDownIcon,
  WarningCircleIcon,
  ArrowUpRightIcon,
  CaretRightIcon,
  ChatsCircleIcon,
  FileTextIcon,
} from "@phosphor-icons/react";
import { CardTime } from "./CardTime";
import { MailRequestCard, MiniLetter } from "./ChatMail";
import { ReportBasis, ReportFiles } from "./ChatReportDetails";
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./desktop-dispatch.css";
import { conclusionPreview } from "../shared/desktop-chat";
import type { ChatAssignment, ChatGroup, ChatMessage, ChatReport } from "../shared/desktop-chat";
import { starterScenes, starterRoleFor } from "../shared/starter-scenes";
import { ConversationPage } from "./ConversationPage";
import { mention, noteOwner, tryScene } from "./useChatSend";
import { ChatComposer } from "./ChatComposer";
import { Badge, Blank, Face, GroupFace, JoiArt, Team } from "./ChatIdentity";
import type { UserQuestionDto } from "../shared/user-questions";
import { GoalQuestion, GroupQuestions, HomeQuestion, JoiActivity, JoiTurn, Mine, Unassigned } from "./ChatQuestions";
import { Discussion, Exchange, SentFiles } from "./ChatSupplements";
import {
  assignmentState,
  workTitlePreview,
  concise,
  groupPurpose,
  suggestedDirectory,
  memberQuestionOwner,
  showsProgress,
  taskRequestText,
  visibleMessageText,
  type DeskTask,
} from "./desktop-tasks";
import { t } from "./i18n";
import { ApiError } from "./api";
import { goalFailureAdvice } from "./goal-failure-advice";
import { GoalArtifacts } from "./JoiHome";
import { taskActivity, thinkingActivity } from "./joi-activity";
import { MessageImage, MessageImages } from "./MessageImage";
import { MessagePaths } from "./MessagePath";
import { hasImageReference, imageLabels } from "../shared/message-images";
import { ImageText, SafeMarkdown } from "./SafeMarkdown";
import { chatFailure, useDesk, type Desk, type Supplement } from "./useDesktopChat";

function decisionNote(label: string, text?: string) {
  return (
    text && (
      <details className="joi-decision">
        <summary>
          {label}
          <CaretDownIcon />
        </summary>
        <p>{text}</p>
      </details>
    )
  );
}

function Greeting() {
  const desk = useDesk();
  const { group, members } = desk;
  return (
    <section id="stream" className="greeting">
      <div className="first-home">
        {group ? (
          <>
            <GroupFace ids={group.partnerIds} size={80} />
            <h1>{group.name}</h1>
            <p>{groupPurpose(group) || t(group.partnerIds.length ? "desk.groupIntro" : "desk.unstaffed")}</p>
            <div className="ideas">
              {group.partnerIds.map((id) => {
                const member = members.find((person) => person.partnerId === id);
                return (
                  member && (
                    <button key={id} type="button" className="pill" onClick={() => mention(desk, id)}>
                      <Face id={id} size={22} />@{member.displayName}
                    </button>
                  )
                );
              })}
            </div>
            {suggestedDirectory(group) && (
              <button
                className="link directory-suggestion"
                title={t("desk.directorySafe")}
                type="button"
                onClick={() => desk.setDrawer({ type: "workspace" })}
              >
                {suggestedDirectory(group)}
                <ArrowUpRightIcon />
              </button>
            )}
            <button className="link" type="button" onClick={() => desk.setDrawer({ type: "invite" })}>
              {t("desk.invite")}
            </button>
          </>
        ) : (
          <>
            <JoiArt size={96} mood="ready" />
            <h1>{t("desk.welcome")}</h1>
            <p>{t("desk.welcomeHint")}</p>
            <div className="ideas">
              <button
                className="pill"
                type="button"
                onClick={() => {
                  desk.update({ text: t("desk.askExample"), onlyChat: true });
                  desk.focusInput();
                }}
              >
                <ChatsCircleIcon />
                {t("desk.ask")}
              </button>
              {starterScenes
                .filter((scene) => scene.id === "meeting" || scene.id === "travel")
                .map((scene) => (
                  <button className="pill" key={scene.id} type="button" onClick={() => tryScene(desk, scene)}>
                    <Face id={"scenario_starter_" + scene.roles[0]} size={22} />
                    {t(scene.id === "meeting" ? "desk.sampleMeeting" : "desk.sampleTravel")}
                  </button>
                ))}
            </div>
            <button type="button" className="link" onClick={() => desk.setModal({ kind: "scenes" })}>
              {t("desk.seeScenes", { n: starterScenes.length })}
              <CaretRightIcon />
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function ReceiptHeader({ group, task }: { group: ChatGroup; task?: DeskTask | undefined }) {
  const desk = useDesk();
  return (
    <button type="button" className="receipt-head" onClick={() => desk.open(group, task)}>
      <GroupFace ids={group.partnerIds} size={32} />
      <strong>{group.name}</strong>
      <span className="spacer" />
      {t(group.archived || task?.archived ? "desk.viewArchive" : "desk.enter")}
      <ArrowUpRightIcon />
    </button>
  );
}

function FailedTurn({ task }: { task: DeskTask }) {
  const { group, api, refresh, busy, sending } = useDesk();
  const [error, setError] = useState("");
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const goal = task.goal;
  const failure = goal?.failure;
  if (!goal || !failure) return null;
  const { title, action } = goalFailureAdvice(failure);
  const key = "retry:" + goal.goalId;
  const retrying = sending.has(key);
  const noResult = failure.reasonCode === "joi_turn_outcome_uncommitted";
  const stalled = failure.reasonCode === "main_turn_data_stalled";
  const retrySuggested = !stalled && failure.suggestedAction === "RETRY_OR_EXPORT_DIAGNOSTICS";
  const retry = async () => {
    setError("");
    busy(key, true);
    try {
      await api.retryJoiMessage(goal.goalId);
      await refresh();
    } catch (reason) {
      setError(reason instanceof ApiError ? chatFailure(reason) : t("home.couldNotContinueThisGoalTryAgain"));
    } finally { busy(key, false); }
  };
  const content = (
    <div className="turn-failure" role="alert">
      {!group && <strong>{task.title}</strong>}
      <div className="turn-problem">{noResult ? t("desk.turnNoResult") : title}</div>
      {(!stalled || goal.work.completed > 0 || failure.executionStarted) && <p>{goal.work.completed > 0
        ? t("desk.turnWorkSaved", { count: goal.work.completed })
        : t(failure.executionStarted ? "home.executionHasStartedAndSomeWorkMayAlreadyHave" : "home.noAgentsHaveStartedAndNoWorkHasBeen")}</p>}
      {!retrySuggested && <p>{action}</p>}
      {error && <p role="status">{error}</p>}
      <div className="turn-actions">
        <button className="pill primary" type="button" disabled={retrying} onClick={() => void retry()}>
          {t(retrying ? "desk.retryingTurn" : "desk.retry")}
        </button>
        <button className="link" type="button" aria-controls={detailsId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t(expanded ? "desk.fold" : "desk.usageMore")} <CaretDownIcon aria-hidden />
        </button>
        {!expanded && <CardTime at={goal.updatedAt} />}
      </div>
      <div className="turn-diagnostics" id={detailsId} hidden={!expanded}>
        {noResult && <p>{title}</p>}
        {stalled ? <p>{t("desk.joiAttemptCount", { count: failure.attempts })}</p>
          : <p>{t("home.automaticAttempts")} {failure.attempts} {t("home.retriesHaveNowStopped")}</p>}
        {retrySuggested && <p>{action}</p>}
        <small>{t("home.diagnosticCode")} <code>{failure.reasonCode}</code></small>
        {expanded && <CardTime at={goal.updatedAt} />}
      </div>
    </div>
  );
  return (
    <JoiTurn label={<span className="turn-incomplete"><WarningCircleIcon aria-hidden />{t("desk.turnIncomplete")}</span>}>
      {group ? <article className="bubble result-card">{content}</article> : (
        <article className="receipt result-card home-report">
          <ReceiptHeader group={task.group} task={task} />
          <div className="report-body">{content}</div>
        </article>
      )}
    </JoiTurn>
  );
}

function Completion({ task, report }: { task: DeskTask; report: ChatReport }) {
  const { api, group, setDrawer } = useDesk();
  const open = () => setDrawer({ type: "report", task, report });
  const contributors = report.contributions ? [...new Set(report.contributions.map((c) => c.partnerId))] : task.participantIds;
  const body = (
    <>
      {group && report.status === "COMPLETED_WITH_GAPS" && <Badge state="gaps" />}
      <button type="button" className="result-copy" onClick={open}>
        {report.summary || task.title}
      </button>
      {report.previewImages?.length && (
        <MessageImages api={api} workbenchId={task.group.workbenchId} source="GOAL" sourceId={report.goalId}>
          {report.previewImages.map(({ alt, path }, i) => <MessageImage key={i} src={path} alt={alt} />)}
        </MessageImages>
      )}
      <ReportBasis report={report} />
      <div className="actions result-actions">
        {group && <ReportFiles defer key={report.resultId} report={report} workbenchId={task.group.workbenchId} />}
        <CardTime at={report.completedAt} />
        <button className="pill primary flow-result" type="button" onClick={open}>
          {t("desk.report")}
        </button>
      </div>
    </>
  );
  return (
    <JoiTurn ready label={t("desk.reportTitle", { version: report.version })}>
      {group ? (
        <article className="bubble result-card">{body}</article>
      ) : (
        <article className="receipt result-card home-report">
          <ReceiptHeader group={task.group} task={task} />
          <div className="report-body">
            <div className="report-subject">
              <Team ids={contributors} size={23} />
              <strong className="grow">{task.title}</strong>
              <Badge state={report.status === "COMPLETED" ? "done" : "gaps"} />
            </div>
            {body}
          </div>
        </article>
      )}
    </JoiTurn>
  );
}

function sentContent(input: string | undefined, files?: string[]) {
  const text = visibleMessageText(input);
  if (!text && !files?.length) return null;
  return <>{text}<SentFiles files={files} /></>;
}

function isBriefReply(text: string) {
  const body = text.trim();
  return /^.{0,60}$/su.test(body) && body.split(/\r\n?|\n/u).length <= 2;
}

function HomeReplyCard({ requestId, text, at }: { requestId: string; text: string; at: string }) {
  const { panel, setDrawer, closePanel } = useDesk();
  const previewId = useId();
  const expanded = panel.type === "reply" && panel.requestId === requestId;
  const action = t(expanded ? "desk.fold" : "desk.readFullText");
  return (
    <button
      type="button"
      className="receipt home-reply"
      aria-label={action}
      aria-describedby={previewId}
      aria-expanded={expanded}
      aria-controls={expanded ? "drawer" : undefined}
      onClick={() => expanded ? closePanel() : setDrawer({ type: "reply", requestId, body: text })}
    >
      <span className="reply-preview" id={previewId}><SafeMarkdown preview="compact">{text}</SafeMarkdown></span>
      <span className="actions">
        {action}<CaretRightIcon aria-hidden />
        <CardTime at={at} />
      </span>
    </button>
  );
}

function TranscriptMessage({ message }: { message: ChatMessage }) {
  const { api, groups, all, members, openTask, data } = useDesk();
  const group = groups.find((g) => g.workbenchId === message.workbenchId);
  const ids = message.goalIds ?? (message.goalId ? [message.goalId] : []);
  const tasks = ids.flatMap(
    (id) => all.find((item) => item.goal?.goalId === id && item.group.workbenchId === message.workbenchId) ?? [],
  );
  const task = tasks[0];
  const credit = (entry: DeskTask) =>
    entry.participantIds
      .map((id) => members.find((p) => p.partnerId === id)?.displayName)
      .filter(Boolean)
      .join("、");
  const names = tasks.length === 1 && task ? credit(task) : undefined;
  const prompt = message.questionId ? data?.chat.messages.find((m) => m.requestId === message.questionId)?.reply : undefined;
  const delegation =
    message.kind === "dispatched" && group
      ? tasks.length > 1
        ? t("desk.dispatchMany", { n: tasks.length, name: group.name })
        : names && task
          ? t(task.participantIds.length > 1 ? "desk.dispatchWithTeam" : "desk.dispatchWithMember", {
              name: group.name,
              team: names,
            })
          : t("desk.dispatchQueued", { name: group.name })
      : "";
  const question = message.kind === "ask" || message.kind === "choose";
  const reply = message.reply ?? delegation;
  return (
    <>
      <Mine at={message.createdAt} {...(prompt ? { note: t("desk.answerTo", { prompt: imageLabels(prompt) }) } : {})}>
        {sentContent(message.input, message.files)}
      </Mine>
      {(question || !!message.reply || !!group || !!delegation) && (
        <JoiTurn ready={!!message.answered} {...(message.answered ? { label: t("desk.answered") } : {})}>
          {question ? (
            <HomeQuestion message={message} />
          ) : (
            <>
              {message.kind === "reply" && !message.fromGroup && !isBriefReply(reply) ? (
                <HomeReplyCard requestId={message.requestId} text={reply} at={message.createdAt} />
              ) : reply && (
                <div className="bubble">
                  <MessagePaths api={api} workbenchId={message.fromGroup ?? message.workbenchId ?? ""}>
                    <SafeMarkdown>{reply}</SafeMarkdown>
                  </MessagePaths>
                  {delegation &&
                    decisionNote(
                      t("desk.basis"),
                      [group?.scopeSummary, ...tasks.map((entry) => entry.title)].filter(Boolean).join(" · "),
                    )}
                  <CardTime at={message.createdAt} />
                </div>
              )}
              {group && (
                <div className="receipt">
                  <ReceiptHeader group={group} task={task} />
                  {tasks.map((entry) => {
                    const people = credit(entry);
                    return (
                      <button type="button" key={entry.key} className="receipt-row" onClick={() => openTask(entry)}>
                        <Team ids={entry.participantIds} size={23} />
                        <span>
                          {people && people + "　"}
                          {entry.title}
                        </span>
                        <span className="spacer" />
                        {entry.archived ? t("desk.archived") : <Badge state={entry.state} />}
                      </button>
                    );
                  })}
                  <CardTime at={message.createdAt} />
                </div>
              )}
            </>
          )}
        </JoiTurn>
      )}
    </>
  );
}

function MentionWork({ partner, workId, name }: { partner: string; workId: string; name: string }) {
  const desk = useDesk();
  return (
    <button type="button" className="pill agent-at" onClick={() => mention(desk, partner, workId)}>
      @{name}
    </button>
  );
}

function Progress({ work, question, notes, members, setDrawer }: {
  work: ChatAssignment;
  members: Desk["members"];
  setDrawer: Desk["setDrawer"];
  question: UserQuestionDto | undefined;
  notes: Supplement[];
}) {
  const state = question ? "wait" : assignmentState(work);
  const partner = work.partnerId;
  const name = work.name ?? members.find((p) => p.partnerId === partner)?.displayName ?? t("desk.preparing");
  const role = starterRoleFor(partner ?? "");
  const label = t("desk.agentTurn", { name });
  const open = () => setDrawer({ type: "member", assignment: work });
  const done = state === "done";
  const live = state === "running";
  const pictureText = !live && work.result && hasImageReference(work.result)
    ? work.result : work.latest.filter(hasImageReference).join("\n\n");
  const preview = work.latest
    .map((text, index) => ({ text: concise(text.includes("![") ? conclusionPreview(text) : text), key: work.latestSequences?.[index] ?? index }))
    .filter((line) => line.text)
    .slice(-2);
  return (
    <div className="incoming">
      <button type="button" className="author" aria-label={label} onClick={open}>
        <Face id={partner ?? work.workId} state={state} size={34} />
      </button>
      <div className="stack">
        <button type="button" className="byline" onClick={open}>
          <b>{name}</b>
          {role && <small>{t(`starters.${role}.duty`)}</small>}
        </button>
        <article className="bubble task agent-progress" data-job={work.workId}>
          <button type="button" className="task-head" onClick={open}>
            <strong title={work.title}>{workTitlePreview(work.title)}</strong>
            <Badge state={state} />
            <CaretRightIcon />
          </button>
          {question && pictureText && !hasImageReference(question.question) && <ImageText imagesOnly>{pictureText}</ImageText>}
          {question ? (
            <GoalQuestion
              key={JSON.stringify([question.questionId, question.version])}
              inline
              question={question}
              anchor={"goal:" + question.scope.id}
            />
          ) : live ? (
            <button type="button" className="live-preview" onClick={open} aria-label={label}>
              <span className="live-window" key={preview.at(-1)?.key ?? "waiting"}>
                {preview.length
                  ? preview.map((line) => (
                      <span className="live-line" key={line.key}>
                        {line.text}
                      </span>
                    ))
                  : t("desk.awaitOutput")}
              </span>
            </button>
          ) : state === "queued" && !work.result && !preview.length ? null : (
            <button type="button" className="work-summary" onClick={open}>
              {work.result ? conclusionPreview(work.result) : preview.at(-1)?.text ?? t(`desk.${state}`)}
            </button>
          )}
          {!question && pictureText && <ImageText imagesOnly>{pictureText}</ImageText>}
          <div className="actions agent-actions">
            {done && (
              <button
                type="button"
                className="pill primary agent-conclusion"
                onClick={() => setDrawer({ type: "conclusion", assignment: work })}
              >
                {t("desk.viewResult")}
              </button>
            )}
            {partner && <MentionWork partner={partner} workId={work.workId} name={name} />}
            {live && work.tool && (
              <small className="live-tool">
                <FileTextIcon />
                <span>{work.tool}</span>
              </small>
            )}
            <CardTime at={question?.createdAt ?? (live ? work.startedAt : work.updatedAt) ?? work.createdAt} />
          </div>
          {notes.length > 0 && <Discussion items={notes} />}
        </article>
      </div>
    </div>
  );
}

function WorkbenchChanges() {
  const { data, api, refresh, onError, groups } = useDesk();
  const changes = data?.feed.workbenchChanges ?? [];
  const name = (id?: string) => groups.find((g) => g.workbenchId === id)?.name ?? id ?? "";
  return changes.map((change) => {
    const decide = (choice: "REJECT" | "CONFIRM") =>
      void api.decideWorkbenchChange(change.requestId, choice).then(refresh).catch(onError);
    const merge = change.kind === "MERGE";
    return (
      <JoiTurn key={change.requestId} label={t("desk.question")}>
        <article className="receipt joi-question" data-anchor="changes" tabIndex={-1}>
          <strong>{t(merge ? "desk.mergeGroups" : "desk.archiveGroup")}</strong>
          <p>
            {name(change.sourceWorkbenchId)}
            {merge && " → " + name(change.targetWorkbenchId)}
          </p>
          <p>{change.reason}</p>
          <div className="actions">
            <button className="pill" type="button" onClick={() => decide("REJECT")}>
              {t("home.keepAsIs")}
            </button>
            <button className="pill primary" type="button" onClick={() => decide("CONFIRM")}>
              {t(merge ? "home.confirmMerge" : "home.confirmArchive")}
            </button>
            <CardTime at={change.createdAt} />
          </div>
        </article>
      </JoiTurn>
    );
  });
}

interface StreamItem {
  key: string;
  at: string;
  body: ReactNode;
}

function assignmentText(jobs: ChatAssignment[]) {
  return jobs.flatMap((job) => job.name ? [t("desk.assignedTo", { name: job.name, title: job.title })] : []).join("\n");
}

function DispatchCard({ batch }: { batch: ChatAssignment[] }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const preview = batch.slice(0, 3);
  const more = batch.length > preview.length || preview.some(job => workTitlePreview(job.title) !== job.title);
  const partners = new Map<string, ChatAssignment[]>();
  for (const job of expanded ? batch : preview) {
    const key = job.partnerId ?? job.agentId ?? job.workId;
    const jobs = partners.get(key);
    if (jobs) jobs.push(job);
    else partners.set(key, [job]);
  }
  return (
    <article className="dispatch-card" aria-label={t("desk.arrangement")}>
      <div id={id}>
        {Array.from(partners, ([key, jobs]) => {
          const first = jobs[0];
          if (!first) return null;
          return (
            <div className="dispatch-owner" key={key}>
              <Face id={key} size={24} />
              {!more && jobs.length === 1 ? <span>{assignmentText(jobs)}</span> : (
                <div>
                  <strong>{first.name}</strong>
                  <ol>
                    {jobs.map(job => <li key={job.workId}>{expanded ? job.title : workTitlePreview(job.title)}</li>)}
                  </ol>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {more ? (
        <div className="dispatch-foot">
          <CardTime at={batch[0]?.createdAt} />
          <small>{t("desk.groupTasks", { n: batch.length })}</small>
          <button type="button" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {t(expanded ? "desk.fold" : "desk.usageMore")}
            <CaretDownIcon aria-hidden />
          </button>
        </div>
      ) : <CardTime at={batch[0]?.createdAt} />}
    </article>
  );
}

function ScheduledRequest({ task, original, children }: { task: DeskTask; original: string; children: ReactNode }) {
  const [expanded, expand] = useState(false);
  const id = useId();
  const text = visibleMessageText(taskRequestText(task, original));
  const label = [t("desk.scheduledTask"), task.routine?.name].filter(Boolean).join(" · ");
  if (!text) return <Mine at={task.createdAt}>{label}{children}</Mine>;
  const preview = text.length > 140 || text.split("\n", 5).length > 4 ? conclusionPreview(text) : text;
  return (
    <Mine at={task.createdAt} note={label}>
      <span id={id}>{expanded ? text : preview}</span>
      {preview !== text && (
        <button type="button" className="routine-toggle" aria-controls={id} aria-expanded={expanded}
          onClick={() => expand(!expanded)}>
          {t(expanded ? "desk.fold" : "desk.readFullText")}<CaretDownIcon aria-hidden />
        </button>
      )}
      {children}
    </Mine>
  );
}

function timeline(desk: Pick<Desk, "api" | "group" | "data" | "scoped" | "current" | "all" | "unassigned" | "active" | "folded" | "members" | "setDrawer">) {
  const { data, group, scoped, current, all, unassigned, active } = desk;
  const items: StreamItem[] = [];
  const add = (key: string, at: string, body: ReactNode) => items.push({ key, at, body });
  const messages = data?.chat.messages ?? [];
  const goal = current?.goal;
  for (const message of messages) {
    if (message.fromGroup !== group?.workbenchId || message.fromGoal !== goal?.goalId) continue;
    if (group && message.kind === "dispatched" && message.goalId && !message.questionId) continue;
    add("message:" + message.requestId, message.createdAt, <TranscriptMessage message={message} />);
  }
  for (const card of data?.chat.mail?.cards ?? []) {
    if (card.from === group?.workbenchId && card.goalId === goal?.goalId)
      add("mail:" + card.id, card.at, <MiniLetter card={card} />);
  }
  const destinations = group ? (current ? [current] : []) : all;
  for (const task of destinations)
    for (const report of task.reports) {
      add("result:" + task.key + ":" + report.resultId, report.completedAt, <Completion task={task} report={report} />);
    }
  if (!group) {
    for (const task of active) {
      if (task.goal?.failure) add("failure:" + task.key, task.updatedAt, <FailedTurn task={task} />);
    }
    for (const item of unassigned) add("waiting:" + item.inputId, item.acceptedAt, <Unassigned item={item} />);
    for (const item of data?.feed.thinking ?? []) {
      if (item.phase !== "settled" && !active.some((task) => task.goal?.goalId === item.goalId))
        add(
          "thinking:" + item.turnId,
          item.startedAt,
          <JoiActivity activity={thinkingActivity(item)} goalId={item.goalId} />,
        );
    }
    if (data?.feed.workbenchChanges?.length) add("changes", "z", <WorkbenchChanges />);
  }
  if (current && goal) {
    const viaHome = messages.find(
      (item) => !item.fromGroup && (item.goalId === goal.goalId || item.goalIds?.includes(goal.goalId)),
    );
    const original =
      scoped?.task.original ??
      scoped?.history?.fullTitle ??
      (viaHome ? "" : messages.find((item) => item.goalId === goal.goalId)?.input);
    const jobs = scoped?.task.assignments ?? [];
    const subject = current.mail && scoped?.task.mailSubject;
    const body = subject && original?.startsWith(subject + "\n") ? original.slice(subject.length + 1) : original;
    const request = sentContent(body, scoped?.task.files);
    if ((request && (!current.mail || scoped)) || (current.routine && scoped)) {
      add(
        "original",
        "",
        current.routine ? (
          <ScheduledRequest key={current.key} task={current} original={original ?? ""}>
            <SentFiles files={scoped?.task.files} />
          </ScheduledRequest>
        ) : current.mail ? (
          <MailRequestCard at={current.createdAt} job={current.mail} subject={subject ?? current.mail.title}>
            {original === (subject ?? current.mail.title) ? <SentFiles files={scoped?.task.files} /> : request}
          </MailRequestCard>
        ) : viaHome ? (
          <JoiTurn label={t("desk.assigned")}>
            <div className="bubble">
              {request}
              {decisionNote(t("desk.basis"), assignmentText(jobs))}
              <CardTime at={current.createdAt} />
            </div>
          </JoiTurn>
        ) : (
          <Mine at={current.createdAt}>{request}</Mine>
        ),
      );
    }
    for (const round of scoped?.task.continuations ?? []) {
      const content = sentContent(round.text, round.files);
      if (content) add("turn:" + round.id, round.at, <Mine at={round.at} requirements={round.requirements}>{content}</Mine>);
    }
    const inline = new Map<ChatAssignment, UserQuestionDto>();
    if (current.state === "wait" && (!goal.clarification || goal.clarification.reasonCode === "question_required")) {
      for (const question of goal.questions ?? []) {
        const owner = memberQuestionOwner(goal.goalId, jobs, question);
        if (owner) inline.set(owner, question);
      }
    }
    const pending: Supplement[] = [];
    const shared: Supplement[] = [];
    const discussions = new Map<string, Supplement[]>();
    for (const note of scoped?.supplements ?? []) {
      if (!desk.folded.has(note.interjectionId)) {
        pending.push(note);
        continue;
      }
      const owner = noteOwner(desk, note);
      if (!owner) shared.push(note);
      else {
        const groupNotes = discussions.get(owner);
        if (groupNotes) groupNotes.push(note);
        else discussions.set(owner, [note]);
      }
    }
    const byWorkId = new Map(jobs.map((job) => [job.workId, job]));
    // Parallel work shares its creation time. Run start times can change on resume.
    const dispatches = new Map<string, ChatAssignment[]>();
    for (const work of jobs) {
      if (!showsProgress(work) || !work.name || work.dependencies.length) continue;
      const batch = dispatches.get(work.createdAt);
      if (batch) batch.push(work);
      else dispatches.set(work.createdAt, [work]);
    }
    for (const [at, batch] of dispatches)
      add(
        "dispatch:" + at,
        at,
        <JoiTurn label={t("desk.arrangement")}>
          <DispatchCard batch={batch} />
        </JoiTurn>,
      );
    for (const work of jobs) {
      if (!showsProgress(work)) continue;
      const at = work.startedAt ?? work.createdAt;
      if (work.startedAt && work.name && work.dependencies.length) {
        const sources = work.dependencies
          .map((id) => byWorkId.get(id))
          .filter((item) => item?.status === "COMPLETED" && item.name);
        if (sources.length === work.dependencies.length) {
          const from = sources
            .map((source) => t("desk.handoffSource", { name: source?.name ?? "", title: source?.title ?? "" }))
            .join(t("desk.handoffSeparator"));
          add(
            "handoff:" + work.workId,
            at,
            <JoiTurn label={t("desk.handoff")}>
              <div className="bubble">{t("desk.handoffTo", { from, name: work.name, title: work.title })}<CardTime at={at} /></div>
            </JoiTurn>,
          );
        }
      }
      add("work:" + work.workId, at, (
        <MessageImages api={desk.api} workbenchId={current.group.workbenchId} source="WORK" sourceId={work.workId}>
          <Progress work={work} question={inline.get(work)} notes={discussions.get(work.workId) ?? []}
            members={desk.members} setDrawer={desk.setDrawer} />
        </MessageImages>
      ));
    }
    if (shared[0])
      add(
        "shared",
        shared[0].acceptedAt,
        <div className="flow-notes">
          <Discussion items={shared} />
        </div>,
      );
    for (const note of pending) add("update:" + note.interjectionId, note.acceptedAt, <Exchange note={note} batch={pending} />);
    for (const answer of scoped?.task.answers ?? []) {
      const text = visibleMessageText(answer.text);
      const prompt = visibleMessageText(answer.prompt);
      if (!text && !prompt) continue;
      add(
        "answer:" + answer.id,
        answer.at,
        <>
          {prompt && (
            <JoiTurn label={t("desk.answered")}>
              <div className="bubble">
                <MessageImages api={desk.api} workbenchId={current.group.workbenchId} source={answer.workId ? "WORK" : "GOAL"}
                  sourceId={answer.workId ?? goal.goalId}>
                  <ImageText>{prompt}</ImageText>
                </MessageImages>
                <CardTime at={answer.at} />
              </div>
            </JoiTurn>
          )}
          {answer.automatic && text ? (
            <JoiTurn label={t("desk.autoAnswered")}>
              <div className="bubble">{text}<CardTime at={answer.at} /></div>
            </JoiTurn>
          ) : (
            <Mine at={answer.at} requirements={answer.requirements}
              {...(prompt ? { note: t("desk.answerTo", { prompt: imageLabels(prompt) }) } : {})}>{text}</Mine>
          )}
        </>,
      );
    }
    if ((!current.reports.at(-1)?.hasFiles || current.state === "wait") && (goal.artifactCount || goal.artifacts?.length))
      add(
        "files",
        goal.completedAt ?? goal.updatedAt,
        <div className="desk-native desk-files">
          <GoalArtifacts key={JSON.stringify(goal.artifacts)} api={desk.api} goal={goal} />
        </div>,
      );
    if (current.state === "wait") add("question", "z", <GroupQuestions goal={goal} embedded={new Set(inline.values())} />);
    if (goal.failure) add("failure:" + current.key, "z", <FailedTurn task={current} />);
  }
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

function moveStream(el: HTMLElement, y: number) {
  el.scrollTop = y;
}

function Timeline() {
  const desk = useDesk();
  const { data, current, scope, stream, offsets, locate, setLocate, locale, scoped, sending } = desk;
  const { cardLimit, loadingEarlier, loadEarlier, folded, unassigned, active } = desk;
  const { group, all, api, members, setDrawer } = desk;
  const allItems = useMemo(
    () => timeline({ api, group, data, scoped, current, all, unassigned, active, folded, members, setDrawer }),
    [api, group, data, scoped, current, all, unassigned, active, folded, members, setDrawer],
  );
  const start = Math.max(0, allItems.length - cardLimit);
  const hasEarlier = start > 0 || scoped?.task.hasEarlier;
  const items = allItems.slice(start);
  // An unresolved request remains reachable even after later work has pushed its card out of view.
  if (start) {
    const required = new Set([
      ...desk.waitHome.map(message => "message:" + message.requestId),
      ...unassigned.map(message => "waiting:" + message.inputId),
      ...(scoped?.task.assignments.filter(work => work.pendingQuestion).map(work => "work:" + work.workId) ?? []),
    ]);
    if (required.size) items.unshift(...allItems.slice(0, start).filter(item => required.has(item.key)));
  }
  const beforePrepend = useRef<{ height: number; top: number; limit: number } | null>(null);
  const outgoing = desk.pendingHome;
  const confirmed = outgoing && data?.chat.messages.some(message => message.requestId === outgoing.requestId);
  if (outgoing && !confirmed) {
    items.push({
      key: "message:" + outgoing.requestId,
      at: outgoing.createdAt,
      body: <Mine at={outgoing.createdAt}>{sentContent(outgoing.input, outgoing.files)}</Mine>,
    });
  }
  if (desk.turnError) items.push({ key: "failed-submission", at: "z", body: (
    <JoiTurn label={t("desk.failed")}>
      <div className="bubble turn-failure" role="alert">
        <div className="turn-problem"><WarningCircleIcon aria-hidden />{desk.turnError.message}</div>
        {desk.turnError.draft && decisionNote(t("home.draft"), desk.turnError.draft)}
        <button type="button" className="link dismiss-error" onClick={desk.clearTurnError}>{t("desk.close")}</button>
      </div>
    </JoiTurn>
  ) });
  // A transient status must not displace a message from the current history page.
  const activity = current && taskActivity(current, scoped?.task.assignments,
    data?.feed.thinking.find(item => item.goalId === current.goal?.goalId));
  if (!desk.turnError && activity) {
    items.push({ key: "pending", at: "z", body: <JoiActivity activity={activity} task={current} /> });
  } else if (sending.has(scope) && !confirmed && !desk.turnError && !items.some(item => item.key.startsWith("thinking:"))) {
    items.push({ key: "sending", at: "z", body: <JoiActivity activity="processing" /> });
  }
  const last = items.at(-1);
  const ready = !current?.goal || !!scoped || !!data?.legacy;
  const signature = items.map((item) => item.key).join(";");
  useLayoutEffect(() => {
    const el = stream.current;
    if (!el || !ready) return;
    const previous = beforePrepend.current;
    if (previous && cardLimit > previous.limit) {
      beforePrepend.current = null;
      offsets.current.set(scope, previous.top + el.scrollHeight - previous.height);
    }
    const stored = offsets.current.get(scope);
    const save = () => {
      offsets.current.set(scope, el.scrollHeight - el.clientHeight - el.scrollTop < 6 ? -1 : el.scrollTop);
    };
    if (stored === undefined || stored === -1) moveStream(el, el.scrollHeight);
    else if (Math.abs(stored - el.scrollTop) > 1) moveStream(el, stored);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if ((offsets.current.get(scope) ?? -1) === -1) moveStream(el, el.scrollHeight);
          });
    if (el.lastElementChild) observer?.observe(el.lastElementChild);
    el.addEventListener("scroll", save, { passive: true });
    return () => {
      el.removeEventListener("scroll", save);
      observer?.disconnect();
    };
  }, [stream, scope, signature, ready, offsets, cardLimit]);
  useLayoutEffect(() => {
    if (!locate || !stream.current) return;
    const node = Array.from(stream.current.querySelectorAll<HTMLElement>("[data-anchor]")).find(
      (e) => e.dataset.anchor === locate.id,
    );
    if (!node) return;
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "center" });
    node.focus({ preventScroll: true });
    setLocate(undefined);
  }, [locate, stream, setLocate, signature, ready]);
  if (!data || (!ready && !items.length))
    return (
      <section id="stream">
        <Blank title={t("desk.loading")} />
      </section>
    );
  if (!last && !current) return <Greeting />;
  const foldedCount = scoped?.supplements.filter((note) => desk.folded.has(note.interjectionId)).length ?? 0;
  const stamp = (hasEarlier ? undefined : current?.createdAt) ?? items.find((item) => item.at && item.at !== "z")?.at;
  return (
    <section ref={stream} id="stream" aria-label={t("desk.messages")}>
      <span className="sr-only" aria-live="polite">
        {foldedCount > 0 ? t("desk.foldNotice", { n: foldedCount }) : ""}
      </span>
      <div className={"thread" + (items.length >= 100 ? " long-history" : "")}>
        {hasEarlier && (
          <button type="button" className="pill earlier-cards" disabled={loadingEarlier} onClick={() => {
            const el = stream.current;
            if (el) beforePrepend.current = { height: el.scrollHeight, top: el.scrollTop, limit: cardLimit };
            loadEarlier();
          }}>{t(loadingEarlier ? "desk.loading" : "chat.loadEarlier")}</button>
        )}
        {stamp && (
          <div className="stamp">
            {new Date(stamp).toDateString() === new Date().toDateString()
              ? t("desk.today") +
                "　" +
                new Date(stamp).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false })
              : new Date(stamp).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
          </div>
        )}
        {items.map((item) => (
          <Fragment key={item.key}>{item.body}</Fragment>
        ))}
      </div>
    </section>
  );
}

export function ChatTimeline() {
  const desk = useDesk();
  const { scope, group, current, direct } = desk;
  if (group && (direct || current?.conversation))
    return (
      <div className="desk-native desktop-direct">
        <ConversationPage
          key={scope}
          api={desk.api}
          onSettings={() => desk.go("settings")}
          host={{
            workbenchId: group.workbenchId,
            ...(current?.conversation ? { conversationId: current.conversation.conversationId } : {}),
            onSnapshot: desk.setSnapshot,
            onAccepted: (id) => {
              void desk.refresh().then(() => {
                if (desk.stillHere()) desk.open(group, "conversation:" + id);
              });
            },
            onBack: () => desk.open(group),
            onNew: () => {
              desk.setDirectGroup(group.workbenchId);
              desk.closePanel();
            },
          }}
        />
      </div>
    );
  return (
    <>
      <Timeline key={scope} />
      <ChatComposer />
    </>
  );
}
