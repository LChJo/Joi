import { CaretDownIcon } from "@phosphor-icons/react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { CardTime } from "./CardTime";
import { actionFor } from "./tool-actions";
import { useLiveTurn, type LiveTurn } from "./useJoiProgress";
import { needsWorkbenchChoice } from "../shared/workbench-choice";
import { createForChoice, questionKey, routeAnswer } from "./useChatSend";
import type { ChatMessage } from "../shared/desktop-chat";
import type { AnswerUserQuestionInput, UserQuestionDto, UserQuestionOption } from "../shared/user-questions";
import type { GoalReplyHistoryEntry, JoiGoalCardDto } from "../shared/joi";
import { ReplyRequirements } from "./TaskRequirements";
import { Badge, Face, JoiArt } from "./ChatIdentity";
import { visibleMessageText, type DeskTask } from "./desktop-tasks";
import { TaskWait } from "./TaskWait";
import { CancelInputButton, ClarificationActions } from "./JoiHome";
import { UserQuestionCard } from "./UserQuestionCard";
import { t } from "./i18n";
import { expressions, type Activity } from "./joi-activity";
import { MessageImages } from "./MessageImage";
import { ImageText, SafeMarkdown } from "./SafeMarkdown";
import { useDesk, type Desk, type PendingChoice } from "./useDesktopChat";

export function JoiTurn({ children, label, ready, mood }: {
  children: ReactNode;
  label?: ReactNode;
  ready?: boolean;
  mood?: "thinking" | "waiting" | "reading";
}) {
  const { group, home } = useDesk();
  const face = <JoiArt size={mood ? 38 : 28} mood={mood ?? (ready ? "ready" : "idle")} />;
  const subtitle = label && <small>{label}</small>;
  return (
    <div className={"incoming joi-turn " + (group ? "group-turn" : "home-turn")}>
      <div className="stack">
        <button type="button" onClick={home} title={t("desk.talk")} className="byline joi-signature">
          {group ? subtitle : face}
          <b>Joi</b>
          {group ? face : subtitle}
        </button>
        {children}
      </div>
    </div>
  );
}

const stages = {
  PREPARING: "desk.joiPreparing",
  MODEL: "desk.joiModel",
  THINKING: "desk.joiThinking",
  TOOL: "desk.actionTools",
  FINALIZING: "desk.joiSummarizing",
  STOPPING: "desk.joiStopping",
} as const;

const pad = (n: number) => String(n).padStart(2, "0");
function TurnTime({ live }: { live: LiveTurn }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  const seconds = Math.max(0, Math.floor((live.elapsedMs + Math.max(0, now - live.receivedAt)) / 1000));
  const duration = [...(seconds >= 3600 ? [Math.floor(seconds / 3600)] : []),
    Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(":");
  const date = new Date(live.turn.lastDataAt);
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":");
  return <small aria-live="off">{t("desk.joiElapsed", { duration })} · {t("desk.joiLastUpdate", { time })}</small>;
}

export function JoiActivity({ activity, goalId, task }: { activity: Activity; goalId?: string; task?: DeskTask }) {
  const live = useLiveTurn(useDesk().progress, task?.live ? task.goal?.goalId : goalId);
  const [mood, key] = expressions[activity];
  const phase = live?.turn.phase;
  const tool = live?.turn.tool;
  const label = tool ? t(actionFor(tool)?.label ?? "desk.actionTools") + " · " + tool : t(phase ? stages[phase] : key);
  return (
    <JoiTurn mood={phase === "FINALIZING" || phase === "TOOL" ? "reading" : phase ? "thinking" : mood}>
      <div className="bubble joi-activity" role="status">
        <span className="activity-label">
          {!live && activity === "queued" && task?.goal ? <TaskWait goal={task.goal} /> : <span>{label}</span>}
          {live && <TurnTime key={`${live.turn.turnId}:${String(live.turn.phaseStartedAt)}`} live={live} />}
        </span>
        <span aria-hidden="true" className="activity-dots"><i /><i /><i /></span>
      </div>
    </JoiTurn>
  );
}

export function Mine({ children, note, at, requirements }: {
  at: string;
  children: ReactNode;
  note?: string;
  requirements?: GoalReplyHistoryEntry[] | undefined;
}) {
  const content = typeof children === "string" ? visibleMessageText(children) : children;
  if (!content) return null;
  return (
    <div className={requirements?.length ? "mine with-requirements" : "mine"}>
      <div className="bubble">
        {note && <small>{note}</small>}
        {content}
        <CardTime at={at} />
      </div>
      <ReplyRequirements entries={requirements} />
    </div>
  );
}

function RoomQuestion({ message, anchor, at }: { at: string; message: PendingChoice; anchor: string }) {
  const desk = useDesk();
  const key = questionKey(message);
  const proposed = desk.groups.find((group) => !group.archived && group.workbenchId === desk.proposedRooms[key]);
  const choose = () => desk.setModal({ kind: "choose", question: message });
  const pending = desk.sending.has(key);
  const host = "inputId" in message;
  const prompt = host ? message.clarificationPrompt : message.reply;
  return (
    <article className="receipt joi-question" tabIndex={-1} data-anchor={anchor} aria-busy={pending}>
      <strong><ImageText>{prompt ?? t("desk.chooseTarget")}</ImageText></strong>
      {proposed && <p>{t("desk.suggestedRoom", { name: proposed.name })}</p>}
      <div className="actions">
        {proposed ? (
          <>
            <button
              type="button"
              className="pill primary"
              disabled={pending}
              onClick={() => void routeAnswer(desk, message, proposed)}
            >
              {t("desk.sendToRoom")}
            </button>
            <button type="button" className="pill" disabled={pending} onClick={choose}>
              {t("desk.other")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="pill primary" disabled={pending} onClick={choose}>
              {t("desk.choose")}
            </button>
            <button type="button" className="pill" disabled={pending} onClick={() => createForChoice(desk, message)}>
              {t("desk.newGroup")}
            </button>
            {!host && (
              <button type="button" className="link" disabled={pending} onClick={() => void routeAnswer(desk, message)}>
                {t("desk.onlyChat")}
              </button>
            )}
          </>
        )}
      </div>
      <CardTime at={at} />
    </article>
  );
}

export function HomeQuestion({ message }: { message: ChatMessage }) {
  const desk = useDesk();
  const key = questionKey(message);
  const choose = () => desk.setModal({ kind: "choose", question: message });
  if (message.answered) return <div className="bubble"><ImageText>{message.reply ?? t("desk.chooseTarget")}</ImageText><CardTime at={message.createdAt} /></div>;
  if (message.kind === "choose") return <RoomQuestion at={message.createdAt} message={message} anchor={message.requestId} />;
  const proposed = desk.groups.find((g) => g.workbenchId === desk.proposedRooms[key] && !g.archived);
  const target = proposed ?? desk.groups.find((g) => g.workbenchId === message.workbenchId && !g.archived);
  return (
    <AnswerForm
      at={message.createdAt}
      title={message.reply ?? t("desk.question")}
      anchor={message.requestId}
      draftKey={key}
      hint={target ? t("desk.askRoute", { name: target.name }) : t("desk.askRouteMissing")}
      options={(message.options ?? []).map((label) => ({ id: label, label }))}
      allowCustom
      {...(proposed ? { reselect: choose } : {})}
      onAnswer={() => (target ? routeAnswer(desk, message, target) : choose())}
    />
  );
}

interface AnswerFormProps {
  at: string;
  title: string;
  hint: string;
  anchor: string;
  draftKey: string;
  options: UserQuestionOption[];
  allowCustom: boolean;
  multiple?: boolean;
  defaults?: UserQuestionDto;
  inline?: boolean;
  reselect?: () => void;
  onAnswer: (input: Omit<AnswerUserQuestionInput, "version">) => void | Promise<void>;
}

function AnswerForm({
  at,
  title,
  hint,
  anchor,
  draftKey,
  options,
  multiple,
  allowCustom,
  defaults,
  inline,
  reselect,
  onAnswer,
}: AnswerFormProps) {
  const desk = useDesk();
  const id = useId();
  const draft = desk.responses[draftKey] ?? { text: "" };
  const chosen = draft.options ?? [];
  const [custom, showCustom] = useState(false);
  const expanded = !inline || !options.length || !!chosen.length || !!draft.text || custom;
  const change = (text: string, selected: string[]) =>
    desk.setResponses((old) => ({ ...old, [draftKey]: { text, options: selected } }));
  const pending = desk.sending.has(draftKey);
  const text = draft.text.trim();
  const pick = (choice: string) =>
    change(
      draft.text,
      chosen.includes(choice) ? chosen.filter((item) => item !== choice) : multiple ? [...chosen, choice] : [choice],
    );
  const Container = inline ? "section" : "article";
  return (
    <Container
      className={inline ? "member-question joi-question" : "receipt joi-question"}
      tabIndex={-1}
      aria-labelledby={id}
      data-anchor={anchor}
    >
      {inline ? (
        <p id={id}><ImageText>{title}</ImageText></p>
      ) : (
        <>
          <div className="line">
            <strong id={id}><ImageText>{title}</ImageText></strong>
            <Badge state="wait" />
          </div>
          <p>{hint}</p>
        </>
      )}
      {options.length > 0 && (
        <div className="joi-options" role="group" aria-label={t(multiple ? "chat.questionChooseMany" : "chat.questionChooseOne")}>
          {options.map((option) => (
            <button
              className="pill joi-option"
              title={option.description}
              type="button"
              key={option.id}
              disabled={pending}
              aria-pressed={chosen.includes(option.id)}
              onClick={() => pick(option.id)}
            >
              {option.label}
              {option.recommended && <small> · {t("desk.suggested")}</small>}
            </button>
          ))}
          {!expanded && allowCustom && (
            <button className="link answer-custom" type="button" onClick={() => showCustom(true)}>
              {t("desk.compactCustom")}
            </button>
          )}
        </div>
      )}
      {options
        .filter((option) => option.description && chosen.includes(option.id))
        .map((option) => (
          <p key={option.id}><ImageText>{option.description ?? ""}</ImageText></p>
        ))}
      {expanded && (
        <div className="joi-reply">
          {allowCustom && (
            <textarea
              autoFocus={custom}
              rows={1}
              aria-label={t("desk.answerLabel")}
              placeholder={t("desk.answerHint")}
              value={draft.text}
              disabled={pending}
              onChange={(event) => change(event.target.value, chosen)}
            />
          )}
          <button
            type="button"
            className="pill primary"
            disabled={pending || !(chosen.length || text)}
            onClick={() => void onAnswer({ selectedOptionIds: chosen, ...(text ? { text } : {}) })}
          >
            {t(reselect ? "desk.sendToRoom" : "desk.answer")}
          </button>
        </div>
      )}
      {reselect && (
        <button type="button" className="link" disabled={pending} onClick={reselect}>
          {t("desk.other")}
        </button>
      )}
      {defaults && !!(defaults.defaultAnswer || defaults.defaultOptionIds.length) && (
        <details className="joi-decision">
          <summary>
            {defaults.expiresAt
              ? t("chat.questionDeadline", { time: new Date(defaults.expiresAt).toLocaleString(desk.locale) })
              : t("chat.questionDefaultLabel")}
            <CaretDownIcon />
          </summary>
          <p>{defaults.defaultAnswer}</p>
          <button className="pill" type="button" disabled={pending} onClick={() => void onAnswer({ useDefault: true })}>
            {t("desk.useDefault")}
          </button>
        </details>
      )}
      {!inline && <CardTime at={at} />}
    </Container>
  );
}

export function GoalQuestion({
  question,
  anchor,
  inline = false,
}: {
  question: UserQuestionDto;
  anchor: string;
  inline?: boolean;
}) {
  const { api, refresh, scoped, onError, busy, current } = useDesk();
  const key = JSON.stringify([question.scope, question.questionId, question.version]);
  const onAnswer = async (input: AnswerUserQuestionInput) => {
    busy(key, true);
    try {
      await api.answerQuestion(question.scope, question.questionId, input);
      await refresh();
    } catch (error) {
      onError(error);
      throw error;
    } finally {
      busy(key, false);
    }
  };
  const native =
    question.explicitApproval === true ||
    question.kind === "CONFIRM" ||
    question.status !== "ACTIVE" ||
    question.delivery === "INTERRUPTED";
  const joi = question.sourceName === "Joi";
  const next = scoped?.task.assignments
    .filter((item) => item.status === "PLANNED" || item.status === "READY")
    .map((item) => item.name)
    .filter(Boolean);
  const hint = !joi
    ? t("desk.answerForAgent", { name: question.sourceName })
    : next?.length
      ? t("desk.answerHandoff", { name: [...new Set(next)].join("、") })
      : current
        ? t("desk.answerInTask", { name: current.title })
        : t("desk.answerReading");
  const body = native ? (
    <div className="desk-native desk-question" data-anchor={anchor} tabIndex={-1}>
      {question.explicitApproval &&
        question.status === "ACTIVE" &&
        current?.goal?.goalId === question.scope.id &&
        current.goal.completionSummary && (
          <section className="pending-result">
            <strong>{t("home.currentResult")}</strong>
            <SafeMarkdown>{current.goal.completionSummary}</SafeMarkdown>
          </section>
        )}
      <UserQuestionCard compact question={question} onAnswer={onAnswer} />
      {!inline && <CardTime at={question.createdAt} />}
    </div>
  ) : (
    <AnswerForm
      at={question.createdAt}
      inline={inline}
      title={question.question}
      hint={hint}
      anchor={anchor}
      draftKey={key}
      options={question.options}
      multiple={question.multiSelect}
      allowCustom={question.allowCustom}
      defaults={question}
      onAnswer={(input) => onAnswer({ ...input, version: question.version }).catch(() => undefined)}
    />
  );
  if (inline) return body;
  const questionBody = joi && current && current.goal?.goalId === question.scope.id
    ? <MessageImages api={api} workbenchId={current.group.workbenchId} source="GOAL" sourceId={question.scope.id}>{body}</MessageImages>
    : body;
  if (joi) return <JoiTurn>{questionBody}</JoiTurn>;
  return (
    <div className="incoming">
      <Face id={question.ownerId} />
      <div className="stack">
        <strong className="byline">{question.sourceName}</strong>
        {questionBody}
      </div>
    </div>
  );
}

export function GroupQuestions({ goal, embedded }: { goal: JoiGoalCardDto; embedded: ReadonlySet<UserQuestionDto> }) {
  const { api, members, groups, refresh, data } = useDesk();
  const q = goal.clarification;
  const questions = goal.questions?.filter((item) => item.status === "ACTIVE" || item.status === "QUEUED") ?? [];
  const anchor = "goal:" + goal.goalId;
  if (q && !data?.legacy && needsWorkbenchChoice(q.reasonCode))
    return (
      <JoiTurn label={t("desk.question")}>
        <RoomQuestion
          at={goal.updatedAt}
          anchor={anchor}
          message={{
            inputId: goal.goalId,
            ...(q.prompt ? { clarificationPrompt: q.prompt } : {}),
            ...(q.questionId ? { questionId: q.questionId } : {}),
            ...(q.questionVersion ? { questionVersion: q.questionVersion } : {}),
          }}
        />
      </JoiTurn>
    );
  if (questions.length && (!q || q.reasonCode === "question_required"))
    return (
      <>
        {questions
          .filter((question) => !embedded.has(question))
          .map((question) => (
            <GoalQuestion key={question.questionId + ":" + String(question.version)} anchor={anchor} question={question} />
          ))}
      </>
    );
  return (
    q && (
      <JoiTurn label={t("desk.question")}>
        <div tabIndex={-1} className="desk-native desk-question" data-anchor={anchor}>
          <ClarificationActions
            key={JSON.stringify([goal.goalId, q.questionId, q.questionVersion])}
            api={api}
            partners={members}
            workbenchId={goal.workbench.workbenchId}
            workbenches={groups.filter((g) => !g.archived)}
            inputId={goal.goalId}
            onResolved={() => void refresh()}
            prompt={q.prompt}
            questionId={q.questionId}
            questionVersion={q.questionVersion}
            reasonCode={q.reasonCode}
            suggestionSeed={goal.title}
            continuationSummary={goal.completionSummary}
            autoContinueAt={q.autoContinueAt}
          />
          <CardTime at={goal.updatedAt} />
        </div>
      </JoiTurn>
    )
  );
}

export function Unassigned({ item }: { item: Desk["unassigned"][number] }) {
  const { api, members, groups, refresh, data } = useDesk();
  const questions = item.questions?.filter((q) => q.status === "ACTIVE" || q.status === "QUEUED") ?? [];
  return (
    <>
      {item.textPreview && <Mine at={item.acceptedAt}>{item.textPreview}</Mine>}
      {!data?.legacy && needsWorkbenchChoice(item.clarificationReasonCode) ? (
        <JoiTurn label={t("desk.question")}>
          <RoomQuestion at={item.acceptedAt} message={item} anchor={item.inputId} />
          <div className="desk-native">
            <CancelInputButton api={api} inputId={item.inputId} onCanceled={() => void refresh()} />
          </div>
        </JoiTurn>
      ) : questions.length > 0 ? (
        questions.map((q) => <GoalQuestion key={q.questionId} anchor={item.inputId} question={q} />)
      ) : (
        <JoiTurn label={t("desk.question")}>
          <div className="desk-native desk-question" data-anchor={item.inputId} tabIndex={-1}>
            <ClarificationActions
              api={api}
              partners={members}
              workbenchId={item.workbenchId}
              workbenches={groups.filter((g) => !g.archived)}
              inputId={item.inputId}
              onResolved={() => void refresh()}
              prompt={item.clarificationPrompt}
              questionId={item.questionId}
              questionVersion={item.questionVersion}
              reasonCode={item.clarificationReasonCode}
              {...(item.textPreview ? { suggestionSeed: item.textPreview } : {})}
            />
            <CancelInputButton api={api} inputId={item.inputId} onCanceled={() => void refresh()} />
            <CardTime at={item.acceptedAt} />
          </div>
        </JoiTurn>
      )}
    </>
  );
}
