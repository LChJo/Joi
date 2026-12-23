import {
  CaretDownIcon,
  ArrowUpRightIcon,
  CaretRightIcon,
  ChatsCircleIcon,
  FileTextIcon,
  PaperclipIcon,
} from "@phosphor-icons/react";
import { ReportBasis, ReportFiles } from "./ChatReportDetails";
import { Fragment, useLayoutEffect, type ReactNode } from "react";
import { conclusionPreview } from "../shared/desktop-chat";
import type { ChatAssignment, ChatGroup, ChatMessage, ChatReport } from "../shared/desktop-chat";
import { starterScenes, starterRoleFor, starterRoles } from "../shared/starter-scenes";
import { ConversationPage } from "./ConversationPage";
import { mention, noteOwner, tryScene } from "./useChatSend";
import { ChatComposer } from "./ChatComposer";
import { Badge, Blank, Face, GroupFace, JoiArt, Team } from "./ChatIdentity";
import type { UserQuestionDto } from "../shared/user-questions";
import { GoalQuestion, GroupQuestions, HomeQuestion, JoiTurn, Mine, Unassigned } from "./ChatQuestions";
import { Discussion, Exchange, SentFiles } from "./ChatSupplements";
import {
  assignmentState,
  concise,
  activeTask,
  groupPurpose,
  suggestedDirectory,
  memberQuestionOwner,
  showsProgress,
  type DeskTask,
} from "./desktop-tasks";
import { t } from "./i18n";
import { GoalArtifacts, GoalFailureNotice, ThinkingRow } from "./JoiHome";
import { SafeMarkdown } from "./SafeMarkdown";
import { useDesk, type Desk } from "./useDesktopChat";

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

function Completion({ task, report }: { task: DeskTask; report: ChatReport }) {
  const { group, setDrawer } = useDesk();
  const open = () => setDrawer({ type: "report", task, report });
  const contributors = report.contributions ? [...new Set(report.contributions.map((c) => c.partnerId))] : task.participantIds;
  const body = (
    <>
      {group && report.status === "COMPLETED_WITH_GAPS" && <Badge state="gaps" />}
      <button type="button" className="result-copy" onClick={open}>
        {report.summary || task.title}
      </button>
      <ReportBasis report={report} />
      <div className="actions result-actions">
        {group && <ReportFiles key={report.resultId} report={report} workbenchId={task.group.workbenchId} />}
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

function TranscriptMessage({ message }: { message: ChatMessage }) {
  const { groups, all, members, openTask, data } = useDesk();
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
  return (
    <>
      <Mine {...(prompt ? { note: t("desk.answerTo", { prompt }) } : {})}>
        {message.input}
        <SentFiles files={message.files} />
      </Mine>
      {(question || !!message.reply || !!group || !!delegation) && (
        <JoiTurn ready={!!message.answered} {...(message.answered ? { label: t("desk.answered") } : {})}>
          {question ? (
            <HomeQuestion message={message} />
          ) : (
            <>
              {(message.reply ?? delegation) && (
                <div className="bubble">
                  <SafeMarkdown>{message.reply ?? delegation}</SafeMarkdown>
                  {delegation &&
                    decisionNote(
                      t("desk.basis"),
                      [group?.scopeSummary, ...tasks.map((entry) => entry.title)].filter(Boolean).join(" · "),
                    )}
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
                </div>
              )}
            </>
          )}
        </JoiTurn>
      )}
    </>
  );
}

function Progress({ work, question }: { work: ChatAssignment; question: UserQuestionDto | undefined }) {
  const desk = useDesk();
  const state = question ? "wait" : assignmentState(work);
  const partner = work.partnerId;
  const name = work.name ?? desk.members.find((p) => p.partnerId === partner)?.displayName ?? t("desk.preparing");
  const role = starterRoleFor(partner ?? "");
  const label = t("desk.agentTurn", { name });
  const open = () => desk.setDrawer({ type: "member", assignment: work });
  const done = state === "done";
  const live = state === "running";
  const preview = work.latest
    .map((text, index) => ({ text: concise(text), key: work.latestSequences?.[index] ?? index }))
    .filter((line) => line.text)
    .slice(-2);
  const notes =
    desk.scoped?.supplements.filter((note) => desk.folded.has(note.interjectionId) && noteOwner(desk, note) === work.workId) ??
    [];
  return (
    <div className="incoming">
      <button type="button" className="author" aria-label={label} onClick={open}>
        <Face id={partner ?? work.workId} state={state} size={34} />
      </button>
      <div className="stack">
        <button type="button" className="byline" onClick={open}>
          <b>{name}</b>
          {role && <small>{starterRoles[role][1]}</small>}
        </button>
        <article className="bubble task agent-progress" data-job={work.workId}>
          <button type="button" className="task-head" onClick={open}>
            <strong>{work.title}</strong>
            <Badge state={state} />
            <CaretRightIcon />
          </button>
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
          ) : (
            <button type="button" className="work-summary" onClick={open}>
              {work.result ? conclusionPreview(work.result) : preview.at(-1)?.text ?? t(`desk.${state}`)}
            </button>
          )}
          {(done || !!partner || !!work.tool) && (
            <div className="actions agent-actions">
              {done && (
                <button
                  type="button"
                  className="pill primary agent-conclusion"
                  onClick={() => desk.setDrawer({ type: "conclusion", assignment: work })}
                >
                  {t("desk.viewResult")}
                </button>
              )}
              {partner && (
                <button type="button" className="pill agent-at" onClick={() => mention(desk, partner, work.workId)}>
                  @{name}
                </button>
              )}
              {live && work.tool && (
                <small className="live-tool">
                  <FileTextIcon />
                  <span>{work.tool}</span>
                </small>
              )}
            </div>
          )}
          <Discussion items={notes} />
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

function timeline(desk: Desk) {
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
  const destinations = group ? (current ? [current] : []) : all;
  for (const task of destinations)
    for (const report of task.reports) {
      add("result:" + task.key + ":" + report.resultId, report.completedAt, <Completion task={task} report={report} />);
    }
  if (!group) {
    for (const item of unassigned) add("waiting:" + item.inputId, item.acceptedAt, <Unassigned item={item} />);
    for (const item of data?.feed.thinking ?? []) {
      if (!active.some((task) => task.goal?.goalId === item.goalId))
        add(
          "thinking:" + item.turnId,
          item.startedAt,
          <div className="desk-native">
            <ThinkingRow item={item} />
          </div>,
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
    if (original) {
      const attachments = scoped?.task.files.map((name, index) => (
        <span key={index} className="sent-file">
          <PaperclipIcon />
          {name}
        </span>
      ));
      const request = (
        <>
          {original}
          {attachments}
        </>
      );
      add(
        "original",
        "",
        viaHome ? (
          <JoiTurn label={t("desk.assigned")}>
            <div className="bubble">
              {request}
              {decisionNote(t("desk.basis"), assignmentText(jobs))}
            </div>
          </JoiTurn>
        ) : (
          <Mine>{request}</Mine>
        ),
      );
    }
    for (const round of scoped?.task.continuations ?? [])
      add(
        "turn:" + round.id,
        round.at,
        <Mine>
          {round.text}
          <SentFiles files={round.files} />
        </Mine>,
      );
    const inline = new Map<ChatAssignment, UserQuestionDto>();
    if (current.state === "wait" && (!goal.clarification || goal.clarification.reasonCode === "question_required")) {
      for (const question of goal.questions ?? []) {
        const owner = memberQuestionOwner(goal.goalId, jobs, question);
        if (owner) inline.set(owner, question);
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
          <div className="bubble">{assignmentText(batch)}</div>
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
              <div className="bubble">{t("desk.handoffTo", { from, name: work.name, title: work.title })}</div>
            </JoiTurn>,
          );
        }
      }
      add("work:" + work.workId, at, <Progress work={work} question={inline.get(work)} />);
    }
    const notes = scoped?.supplements ?? [];
    const pending = notes.filter((note) => !desk.folded.has(note.interjectionId));
    const shared = notes.filter((note) => !noteOwner(desk, note) && desk.folded.has(note.interjectionId));
    if (shared[0])
      add(
        "shared",
        shared[0].acceptedAt,
        <div className="flow-notes">
          <Discussion items={shared} />
        </div>,
      );
    for (const note of pending) add("update:" + note.interjectionId, note.acceptedAt, <Exchange note={note} batch={pending} />);
    for (const answer of scoped?.task.answers ?? [])
      add(
        "answer:" + answer.id,
        answer.at,
        <>
          {answer.prompt && (
            <JoiTurn label={t("desk.answered")}>
              <div className="bubble">{answer.prompt}</div>
            </JoiTurn>
          )}
          {answer.automatic ? (
            <JoiTurn label={t("desk.autoAnswered")}>
              <div className="bubble">{answer.text}</div>
            </JoiTurn>
          ) : (
            <Mine {...(answer.prompt ? { note: t("desk.answerTo", { prompt: answer.prompt }) } : {})}>{answer.text}</Mine>
          )}
        </>,
      );
    if (scoped && !jobs.length && activeTask(current))
      add(
        "pending",
        goal.updatedAt,
        <JoiTurn>
          <div className="bubble">
            <Badge state={current.state} />
          </div>
        </JoiTurn>,
      );
    if ((!current.reports.at(-1)?.hasFiles || current.state === "wait") && (goal.artifactCount || goal.artifacts?.length))
      add(
        "files",
        goal.completedAt ?? goal.updatedAt,
        <div className="desk-native desk-files">
          <GoalArtifacts key={JSON.stringify(goal.artifacts)} api={desk.api} goal={goal} />
        </div>,
      );
    if (current.state === "wait") add("question", "z", <GroupQuestions goal={goal} embedded={new Set(inline.values())} />);
    if (goal.failure)
      add(
        "failure",
        "z",
        <div className="desk-native">
          <GoalFailureNotice failure={goal.failure} completedWork={goal.work.completed} />
        </div>,
      );
  }
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

function moveStream(el: HTMLElement, y: number) {
  el.scrollTop = y;
}

function Timeline() {
  const desk = useDesk();
  const { data, current, scope, stream, offsets, locate, setLocate, locale, scoped, sending } = desk;
  const items = timeline(desk);
  const last = items.at(-1);
  const ready = !current?.goal || !!scoped || !!data?.legacy;
  const signature = items.map((item) => item.key).join(";");
  useLayoutEffect(() => {
    const el = stream.current;
    if (!el || !ready) return;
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
    el.addEventListener("scroll", save);
    return () => {
      el.removeEventListener("scroll", save);
      observer?.disconnect();
    };
  }, [stream, scope, signature, ready, offsets]);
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
  if (!last && !current && !sending.has(scope)) return <Greeting />;
  const foldedCount = scoped?.supplements.filter((note) => desk.folded.has(note.interjectionId)).length ?? 0;
  const stamp = current?.createdAt ?? items.find((item) => item.at && item.at !== "z")?.at;
  return (
    <section ref={stream} id="stream" aria-label={t("desk.messages")}>
      <span className="sr-only" aria-live="polite">
        {foldedCount > 0 ? t("desk.foldNotice", { n: foldedCount }) : ""}
      </span>
      <div className="thread">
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
        {sending.has(scope) && (
          <div className="event" role="status">
            {t("desk.resolving")}
          </div>
        )}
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
