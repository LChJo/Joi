import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CaretRightIcon,
  FolderOpenIcon,
  PencilSimpleIcon,
  SparkleIcon,
  UserPlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { ChatAssignment, ChatGroup, ChatReport } from "../shared/desktop-chat";
import type { WorkbenchAgentStatusDto, WorkbenchDetailDto } from "../shared/joi";
import { starterRoleFor, starterRoles } from "../shared/starter-scenes";
import { FileRowLabel } from "./ArtifactRow";
import { MemberResult, ReportContent } from "./ChatReportDetails";
import { Choices } from "./ChatComposer";
import { mention, useChatSend } from "./useChatSend";
import { Badge, Blank, Face, GroupFace, JoiArt, Row } from "./ChatIdentity";
import { Activity, GroupTools, TaskRow } from "./ChatNavigation";
import { Discussion } from "./ChatSupplements";
import {
  activeSections,
  activeTask,
  assignmentState,
  completedTask,
  memberQuestionOwner,
  emptyDraft,
  groupMembers,
  groupPurpose,
  suggestedDirectory,
  type DeskTask,
} from "./desktop-tasks";
import { ConversationWorkspace } from "./ConversationWorkspace";
import { WorkbenchEvolutionPanel } from "./EvolutionSettings";
import { AgentMessageStream } from "./JoiHome";
import { WorkspaceWait } from "./WorkspaceWait";
import { SplitHandle } from "./SplitHandle";
import { SafeMarkdown } from "./SafeMarkdown";
import { useDesk } from "./useDesktopChat";
import { t } from "./i18n";
import { submitComposerOnEnter } from "./composer-keyboard";

function Heading({ children, onBack }: { children: ReactNode; onBack?: () => void }) {
  const { back, closePanel } = useDesk();
  return (
    <div className="line drawer-head">
      <button className="icon" type="button" aria-label={t("desk.back")} onClick={onBack ?? back}>
        <ArrowLeftIcon />
      </button>
      <h2 className="grow">{children}</h2>
      <button className="icon" type="button" aria-label={t("desk.close")} onClick={closePanel}>
        <XIcon />
      </button>
    </div>
  );
}

function PlanLink({ from, to }: { from: number; to: number }) {
  const branches = (count: number, reverse: boolean) => {
    const lanes = count > 3 ? 1 : count;
    return Array.from({ length: lanes }, (_, i) => {
      const x = (100 * (i + 0.5)) / lanes;
      return (
        <path
          key={i}
          d={x === 50 ? "M50 0V17" : `M${String(x)} 0C${String(x)} 17 50 2 50 17`}
          transform={reverse ? "translate(0 34) scale(1 -1)" : undefined}
          vectorEffect="non-scaling-stroke"
        />
      );
    });
  };
  return (
    <svg className="plan-link" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden>
      {branches(from, false)}
      {branches(to, true)}
    </svg>
  );
}

function stages(items: ChatAssignment[]) {
  const map = new Map(items.map((job) => [job.workId, job]));
  const ranks = new Map<string, number>();
  const visit = (job: ChatAssignment): number => {
    const cached = ranks.get(job.workId);
    if (cached !== undefined) return cached;
    ranks.set(job.workId, 0);
    const rank =
      job.layer ??
      Math.max(
        0,
        ...job.dependencies.map((key) => {
          const next = map.get(key);
          return next ? visit(next) + 1 : 0;
        }),
      );
    ranks.set(job.workId, rank);
    return rank;
  };
  const grouped = new Map<number, ChatAssignment[]>();
  for (const item of items) {
    const rank = visit(item);
    const list = grouped.get(rank) ?? [];
    list.push(item);
    grouped.set(rank, list);
  }
  return [...grouped.entries()].sort(([a], [b]) => a - b).map(([, jobs]) => jobs);
}

function Plan({ jobs }: { jobs: ChatAssignment[] }) {
  const { setDrawer } = useDesk();
  const rows = stages(jobs);
  return (
    <section className={"work-plan" + (jobs.length === 1 ? " solo" : "")} aria-label={t("desk.arrangement")}>
      {rows.map((row, index) => (
        <div key={index} className="plan-step">
          {jobs.length > 1 && <PlanLink from={rows[index - 1]?.length ?? 1} to={row.length} />}
          <div
            className={"plan-stage " + (row.length === 1 ? "single" : row.length > 3 ? "many" : "parallel")}
            style={{ "--columns": row.length } as CSSProperties}
          >
            {row.map((item) => {
              const state = assignmentState(item);
              const next = state === "preparing";
              return (
                <button
                  key={item.workId}
                  type="button"
                  className={"agent-row" + (next ? " upcoming" : "")}
                  onClick={() => setDrawer({ type: state === "done" ? "conclusion" : "member", assignment: item })}
                >
                  {item.partnerId && <Face id={item.partnerId} size={34} state={state} />}
                  <span className="grow">
                    <b>{item.name ?? t("desk.preparing")}</b>
                    <small>{item.title}</small>
                  </span>
                  <Badge state={state} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

function Goal() {
  const desk = useDesk();
  const { current: task, scoped, setDrawer, api, refresh, onError } = desk;
  if (!task) return <Blank title={t("desk.taskEmpty")} hint={t("desk.firstHint")} />;
  const goal = task.goal;
  const completed = completedTask(task);
  const objective = goal?.harness?.destination ?? scoped?.history?.harness?.destination;
  const waits =
    task.state === "queued" || task.state === "running" ? (scoped?.history?.harness?.progress?.workspaceWaits ?? []) : [];
  const question = goal?.questions?.find((q) => q.status === "ACTIVE");
  const asker =
    question && goal
      ? (memberQuestionOwner(goal.goalId, scoped?.task.assignments ?? [], question)?.name ?? question.sourceName)
      : undefined;
  const report = task.reports.at(-1);
  const cutoff = task.reports.at(completed ? -2 : -1)?.completedAt;
  const recent = scoped?.task.assignments.filter((item) => !cutoff || item.createdAt > cutoff) ?? [];
  const notes = scoped?.supplements.filter((item) => !cutoff || item.acceptedAt > cutoff) ?? [];
  return (
    <div className="drawer-body goal-body" aria-label={t("desk.currentGoal")}>
      <section className="goal-summary">
        <Badge state={task.state} />
        <h2>{task.title}</h2>
        <p>
          {[objective, question?.question, task.summary, scoped?.task.original, task.group.scopeSummary].find((text) =>
            text?.trim(),
          )}
        </p>
        {waits.map((wait) => (
          <p key={wait.workId}>
            <WorkspaceWait wait={wait} detailed />
            {!wait.blockers.some((blocker) => blocker.kind === "QUARANTINE") && (
              <span className="wait-release">{t("desk.afterRelease")}</span>
            )}
          </p>
        ))}
        {!waits.length && task.state === "queued" && !!goal?.work.waitingReasons?.length && (
          <p>
            {goal.work.waitingReasons
              .map((reason) =>
                t(
                  reason === "CAPACITY"
                    ? "home.waitingForExecutionCapacity"
                    : reason === "WORKSPACE_READ"
                      ? "home.waitingForWorkspaceReadAccess"
                      : "home.waitingToWrite",
                ),
              )
              .join(" · ")}
          </p>
        )}
      </section>
      {recent.length > 0 && <Plan jobs={recent} />}
      {completed && report && (
        <div className="actions">
          <button type="button" className="pill primary" onClick={() => setDrawer({ type: "report", task, report })}>
            {t("desk.report")}
          </button>
        </div>
      )}
      {task.state === "wait" && (
        <div className="actions">
          <button type="button" className="pill" title={question?.question} onClick={() => desk.jump(task.key, task)}>
            {asker ? t("desk.answerWhere", { name: asker }) : t("desk.locate")}
          </button>
        </div>
      )}
      {goal && (task.state === "failed" || task.state === "stopped" || task.state === "paused") && (
        <div className="actions">
          <button type="button" className="pill primary" onClick={() => void api.retryJoiMessage(goal.goalId).then(refresh).catch(onError)}>
            {t(task.state === "failed" ? "desk.retry" : "desk.resume")}
          </button>
        </div>
      )}
      <Discussion items={notes} summary />
      {!!scoped?.task.files.length && (
        <details>
          <summary>{t("desk.attachmentList")}</summary>
          <div className="report-files">
            {scoped.task.files.map((name, index) => (
              <span className="result-file" key={index}>
                <FileRowLabel name={name} />
              </span>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function AllTasks() {
  const { available, go, setTasksArchived } = useDesk();
  const lists = [
    [t("desk.waitForYou"), available.filter((task) => task.state === "wait")],
    ...activeSections(available).map(({ title, items }) => [title, items] as const),
    [
      t("desk.tasks"),
      available
        .filter((task) => !activeTask(task) && task.state !== "wait")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    ],
  ] as const;
  return (
    <div className="drawer-body" aria-label={t("desk.goals")}>
      {lists.map(([title, items]) =>
        items.length ? (
          <section key={title}>
            <h3>
              {title} · {items.length}
            </h3>
            {items.map((item) => (
              <TaskRow item={item} key={item.key} />
            ))}
          </section>
        ) : null,
      )}
      {!available.length && <Blank title={t("desk.taskEmpty")} />}
      <div className="actions">
        <button
          type="button"
          className="link"
          onClick={() => {
            setTasksArchived(false);
            go("archive");
          }}
        >
          {t("desk.archiveHistory")}
        </button>
      </div>
    </div>
  );
}

function Report({ task, report }: { task: DeskTask; report: ChatReport }) {
  const { setDrawer, all, open, group, focusInput, closePanel, wide } = useDesk();
  const live = all.find((item) => item.key === task.key) ?? task;
  const archived = live.archived || live.group.archived;
  function toChat() {
    if (!group || archived) open(live.group, live);
    else {
      if (wide) setDrawer({ type: "goal" });
      else closePanel();
      focusInput();
    }
  }
  return (
    <>
      <Heading>{t("desk.reportName")}</Heading>
      <div className="drawer-body desk-report">
        {live.reports.length > 1 && (
          <div className="tabs">
            {live.reports.map((version) => (
              <button
                type="button"
                key={version.resultId}
                aria-pressed={version.resultId === report.resultId}
                onClick={() => setDrawer({ type: "report", task, report: version })}
              >
                v{version.version}
              </button>
            ))}
          </div>
        )}
        <ReportContent task={live} report={report}>
          <button type="button" className="pill" onClick={toChat}>
            {t(archived ? "desk.viewArchive" : group ? "desk.reportBack" : "desk.enterTask")}
          </button>
        </ReportContent>
      </div>
    </>
  );
}

function MemberPane({ assignment, conclusion }: { assignment: ChatAssignment; conclusion: boolean }) {
  const desk = useDesk();
  const { api, group, scoped, drafts, scope, update, sending } = desk;
  const { send } = useChatSend();
  const item =
    scoped?.task.assignments.find(
      (job) => job.workId === assignment.workId && (!assignment.runId || job.runId === assignment.runId),
    ) ?? assignment;
  const partner = item.partnerId;
  const state = assignmentState(item);
  const name = item.name ?? t("desk.preparing");
  const key = "member:" + JSON.stringify([scope, item.workId, item.runId]);
  const draft = drafts[key] ?? emptyDraft;
  const busy = sending.has("member:" + scope + ":" + (partner ?? ""));
  const active = state === "running" && scoped?.task.assignments.includes(item);
  const prepareMention = () => {
    if (partner) mention(desk, partner, item.workId);
    if (!desk.wide) desk.closePanel();
  };
  const submit = async () => {
    if (!partner || busy) return;
    const sent = await send({ ...draft, mentionWork: item.workId }, partner);
    if (sent) desk.setDrafts((old) => (old[key] === draft ? { ...old, [key]: emptyDraft } : old));
  };
  if (!group) return null;
  const status: WorkbenchAgentStatusDto =
    state === "running"
      ? "RUNNING"
      : state === "done"
        ? "COMPLETED"
        : state === "wait"
          ? "WAITING"
          : state === "failed"
            ? "FAILED"
            : state === "stopped"
              ? "CANCELED"
              : "IDLE";
  return (
    <div className="member-chat">
      <Heading>
        <Face id={partner ?? item.workId} size={32} state={state} />
        <span>
          <span className="member-heading">
            {name}
            <Badge state={state} />
          </span>
          <small>{item.title}</small>
        </span>
      </Heading>
      {conclusion ? (
        <div className="drawer-body member-conclusion" key={key}>
          <div className="desk-native joi-md">
            <MemberResult workbenchId={group.workbenchId} agentId={item.agentId} goalId={scoped?.task.goalId ?? ""} workId={item.workId} runId={item.runId}
              workResultId={item.workResultId} summary={item.result} />
          </div>
          <div className="actions">
            <button className="pill" type="button" onClick={() => desk.setDrawer({ type: "member", assignment: item })}>
              {t("desk.memberChat")}
            </button>
            {partner && (
              <button type="button" className="pill primary" onClick={prepareMention}>
                @{name}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="desk-agent-log">
            {item.agentId && item.runId && scoped ? (
              <AgentMessageStream
                faces={{ agent: <Face id={partner ?? item.workId} size={24} state={state} />, joi: <JoiArt size={24} /> }}
                agent={{ agentId: item.agentId, status }}
                api={api}
                goalId={scoped.task.goalId}
                runId={item.runId}
                workbenchId={group.workbenchId}
                live={state === "running" || state === "wait"}
              />
            ) : (
              <div className="desk-native desk-agent-fallback">
                <SafeMarkdown>{item.result ?? (item.latest.join("\n") || t("desk.privateNote"))}</SafeMarkdown>
              </div>
            )}
          </div>
          {!active && (
            <div className="chat-end">
              {state === "done" && (
                <button type="button" className="pill" onClick={() => desk.setDrawer({ type: "conclusion", assignment: item })}>
                  {t("desk.viewResult")}
                </button>
              )}
              {partner && (
                <button className="pill" type="button" onClick={prepareMention}>
                  @{name}
                </button>
              )}
            </div>
          )}
          {partner && (active === true || draft.text.length > 0) && (
            <div className="member-composer">
              <textarea
                className="chat-input"
                value={draft.text}
                onChange={(event) => update({ text: event.target.value }, key)}
                rows={1}
                aria-label={t("desk.agentTurn", { name })}
                placeholder={"@" + name + " · " + t(state === "done" ? "desk.newRound" : "desk.supplement")}
                onKeyDown={(event) => submitComposerOnEnter(event, () => void submit())}
              />
              <button
                type="button"
                className="icon send"
                aria-label={t("desk.sendToMember", { name })}
                disabled={busy || !draft.text.trim()}
                onClick={() => void submit()}
              >
                <ArrowUpIcon />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function GroupInfo({ group }: { group: ChatGroup }) {
  const { members, setDrawer, go, setModal, scoped } = useDesk();
  const people = groupMembers(group, members);
  return (
    <div className="drawer-body" aria-label={t("desk.info")}>
      <div className="identity">
        <GroupFace ids={group.partnerIds} size={72} />
        <h2>{group.fullName ?? group.name}</h2>
        <small>{[t("desk.groupCount", { n: group.partnerIds.length }), groupPurpose(group)].filter(Boolean).join(" · ")}</small>
      </div>
      <div className="line">
        <h3>{t("desk.members")}</h3>
        <span className="spacer" />
        <button type="button" className="pill" onClick={() => setDrawer({ type: "invite" })}>
          <UserPlusIcon />
          {t("desk.invite")}
        </button>
      </div>
      {people.map((member) => {
        const role = starterRoleFor(member.partnerId);
        const job = scoped?.task.assignments.findLast((item) => item.partnerId === member.partnerId);
        return (
          <Row
            key={member.partnerId}
            icon={<Face id={member.partnerId} />}
            title={member.displayName}
            hint={role ? starterRoles[role][1] : (member.description ?? member.engine)}
            onClick={() => (job ? setDrawer({ type: "member", assignment: job }) : go("agents"))}
          />
        );
      })}
      <Row
        icon={<PencilSimpleIcon />}
        title={t("desk.context")}
        hint={t("desk.contextHint")}
        onClick={() => setDrawer({ type: "context" })}
      />
      <Row
        icon={<FolderOpenIcon />}
        title={t("desk.workspace")}
        hint={suggestedDirectory(group) ?? group.workspace?.displayName ?? t("desk.workspaceHint")}
        onClick={() => setDrawer({ type: "workspace" })}
      />
      <Row icon={<SparkleIcon />} title={t("desk.evolution")} onClick={() => setDrawer({ type: "evolution" })} />
      <div className="actions">
        <button className="pill" type="button" onClick={() => setModal({ kind: "rename", group })}>
          {t("desk.edit")}
        </button>
        <button className="pill" type="button" onClick={() => go("agents")}>
          {t("desk.agentDirectory")}
        </button>
      </div>
    </div>
  );
}

function GroupContext({ group }: { group: ChatGroup }) {
  const { api, available, refresh, onError, back } = useDesk();
  const [details, set] = useState<WorkbenchDetailDto>();
  const [busy, wait] = useState(false);
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let dead = false;
    void api
      .getWorkbench(group.workbenchId)
      .then((data) => {
        if (!dead) set(data);
      })
      .catch(() => {
        if (!dead) fail(true);
      });
    return () => {
      dead = true;
    };
  }, [api, group.workbenchId, attempt]);
  const save = async (data: FormData) => {
    const read = (key: string) => {
      const value = data.get(key);
      return typeof value === "string" ? value.trim() : "";
    };
    const value = read("persona");
    wait(true);
    try {
      await api.updateWorkbench(group.workbenchId, {
        name: read("name"),
        projectLabel: read("project"),
        responsibility: read("scope"),
        ...(value ? { persona: value } : {}),
      });
      await refresh();
      back();
    } catch (error) {
      onError(error);
    } finally {
      wait(false);
    }
  };
  return (
    <>
      <Heading>{t("desk.context")}</Heading>
      <div className="drawer-body">
        {details ? (
          <form
            id="context"
            onSubmit={(e) => {
              e.preventDefault();
              void save(new FormData(e.currentTarget));
            }}
          >
            <label>
              {t("desk.groupName")}
              <input name="name" required defaultValue={details.name} />
            </label>
            <label>
              {t("desk.project")}
              <input name="project" defaultValue={details.projectLabel} />
            </label>
            <label>
              {t("desk.responsibility")}
              <textarea name="scope" defaultValue={details.responsibility} />
            </label>
            <label>
              {t("desk.persona")}
              <textarea name="persona" placeholder={t("desk.personaHint")} />
            </label>
            <button className="pill primary" disabled={busy} type="submit">
              {t("desk.save")}
            </button>
          </form>
        ) : failed ? (
          <button
            className="pill"
            type="button"
            onClick={() => {
              fail(false);
              retry((n) => n + 1);
            }}
          >
            {t("desk.retry")}
          </button>
        ) : (
          <p>{t("desk.loading")}</p>
        )}
        <h3>{t("desk.recentWork")}</h3>
        {available.map((item) => (
          <TaskRow key={item.key} item={item} />
        ))}
      </div>
    </>
  );
}

function Invite({ group }: { group: ChatGroup }) {
  const { api, refresh, back, onError, go, all, members } = useDesk();
  const [changes, setChanges] = useState<{ add: string[]; remove: string[] }>({ add: [], remove: [] });
  const ids = [...new Set([...group.partnerIds.filter((id) => !changes.remove.includes(id)), ...changes.add])];
  const set = (next: string[]) =>
    setChanges({
      add: next.filter((id) => !group.partnerIds.includes(id)),
      remove: group.partnerIds.filter((id) => !next.includes(id)),
    });
  const removed = group.partnerIds.filter((id) => !ids.includes(id));
  const affected = all.filter(
    (task) =>
      task.group.workbenchId === group.workbenchId &&
      !completedTask(task) &&
      task.participantIds.some((id) => removed.includes(id)),
  );
  const names = removed
    .map((id) => members.find((person) => person.partnerId === id)?.displayName ?? t("desk.removedMember"))
    .join("、");
  const [busy, wait] = useState(false);
  const save = async () => {
    wait(true);
    try {
      await api.manageChat({ action: removed.length ? "members" : "invite", workbenchId: group.workbenchId, partnerIds: ids });
      await refresh();
      back();
    } catch (error) {
      onError(error);
    } finally {
      wait(false);
    }
  };
  return (
    <>
      <Heading>{t("desk.members")}</Heading>
      <div className="drawer-body">
        <Choices ids={ids} change={set} />
        {!!removed.length && (
          <div className="member-impact" role="status">
            <strong>{t("desk.removeMembers", { names })}</strong>
            <p>{t("desk.removeMembersHint")}</p>
            {affected.map((task) => (
              <small key={task.key}>{task.title}</small>
            ))}
          </div>
        )}
        <div className="actions">
          <button type="button" disabled={busy} className="pill primary" onClick={() => void save()}>
            {t("desk.save")}
          </button>
          <button className="link" type="button" onClick={() => go("agents")}>
            {t("desk.agentDirectory")}
          </button>
        </div>
      </div>
    </>
  );
}

function Workspace({ group }: { group: ChatGroup }) {
  const { api, refresh, onError, available, snapshot, current, openTask } = useDesk();
  const [busy, wait] = useState(false);
  const bind = async (rebuild: boolean) => {
    wait(true);
    try {
      if (rebuild) await api.rebuildWorkbenchWorkspace(group.workbenchId);
      else await api.bindWorkbenchWorkspace(group.workbenchId);
      await refresh();
    } catch (error) {
      onError(error);
    } finally {
      wait(false);
    }
  };
  const directory = (
    <div className="binding-tools">
      <small className="grow">
        {group.workspace?.kind === "BOUND" ? group.workspace.displayName : (suggestedDirectory(group) ?? t("desk.managed"))}
      </small>
      {api.desktop && (
        <button type="button" className="link" disabled={busy} onClick={() => void bind(false)}>
          {t("desk.bind")}
        </button>
      )}
      {group.workspace?.status === "FAILED" && (
        <button type="button" className="link" disabled={busy} onClick={() => void bind(true)}>
          {t("desk.retry")}
        </button>
      )}
    </div>
  );
  const tasks = available.filter((item) => !!item.goal?.artifactCount || !!item.goal?.artifacts?.length);
  const artifacts = tasks.length ? (
    <div className="workspace-tasks">
      <h3>{t("desk.taskDeliveries")}</h3>
      {tasks.map((item) => (
        <button key={item.key} type="button" onClick={() => openTask(item)}>
          {item.title}
          <CaretRightIcon />
        </button>
      ))}
    </div>
  ) : null;
  return (
    <div className="drawer-body group-workspace" aria-label={t("desk.workspace")}>
      <div className="desk-native desk-workspace">
        {!api.desktop ? (
          <>
            <p>{t("desk.desktopFiles")}</p>
            {artifacts}
          </>
        ) : (
          <ConversationWorkspace
            drawer={{ directory, artifacts }}
            key={group.workbenchId}
            api={api}
            conversation={
              current?.conversation && snapshot?.conversationId === current.conversation.conversationId ? snapshot : null
            }
            workbenchId={group.workbenchId}
            workbenchName={group.name}
          />
        )}
      </div>
    </div>
  );
}

function Content() {
  const desk = useDesk();
  const { group, panel, api } = desk;
  if (panel.type === "activity") return <Activity />;
  if (panel.type === "report") return <Report key={panel.report.resultId} task={panel.task} report={panel.report} />;
  if (!group) return null;
  switch (panel.type) {
    case "goal":
      return <Goal />;
    case "goals":
      return <AllTasks />;
    case "member":
    case "conclusion":
      return <MemberPane key={panel.assignment.workId} assignment={panel.assignment} conclusion={panel.type === "conclusion"} />;
    case "workspace":
      return <Workspace group={group} />;
    case "info":
      return <GroupInfo group={group} />;
    case "context":
      return <GroupContext group={group} />;
    case "invite":
      return <Invite group={group} />;
    case "evolution":
      return (
        <>
          <Heading>{t("desk.evolution")}</Heading>
          <div className="drawer-body">
            <div className="desk-native">
              <WorkbenchEvolutionPanel api={api} workbenchId={group.workbenchId} />
            </div>
          </div>
        </>
      );
    default:
      return null;
  }
}

export function ChatDrawer() {
  const desk = useDesk();
  const { group, sizes, closePanel } = desk;
  return (
    <>
      <button type="button" className="backdrop" aria-label={t("desk.close")} onClick={closePanel} />
      <aside
        id="drawer"
        style={{ "--panel-width": String(sizes.drawer.value) + "px" } as CSSProperties}
        aria-label={t("desk.drawer")}
      >
        <SplitHandle {...sizes.drawer} />
        {group && <GroupTools />}
        <Content key={desk.scope} />
      </aside>
    </>
  );
}
