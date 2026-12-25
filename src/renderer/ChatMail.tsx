import { ArrowUpRightIcon, CheckCircleIcon, EnvelopeSimpleIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";
import { JOI_MAILBOX, type MailCard, type MailTask } from "../shared/mailbox";
import { conclusionPreview, type ChatGroup } from "../shared/desktop-chat";
import { JoiTurn } from "./ChatQuestions";
import { GroupFace, JoiArt } from "./ChatIdentity";
import { t } from "./i18n";
import { useMailName, useMailAction } from "./useMailbox";
import { useDesk } from "./useDesktopChat";
import { CardTime } from "./CardTime";

export function MailEntry({ group, shortcut }: { group?: ChatGroup; shortcut?: boolean }) {
  const desk = useDesk();
  const owner = group?.workbenchId ?? JOI_MAILBOX;
  const signal = desk.data?.chat.mail?.signals[owner];
  if ((shortcut && !signal) || desk.data?.legacy) return null;
  const label = t("mail.open", { name: group?.name ?? "Joi" });
  return (
    <button
      type="button"
      className={shortcut ? "mail-shortcut" : "icon mail-entry"}
      aria-label={label}
      title={signal ? label + " · " + t(`mail.${signal}`) : label}
      aria-description={signal ? t(`mail.${signal}`) : undefined}
      onClick={() => {
        desk.setMenu(null);
        desk.setMailTarget({ owner });
      }}
    >
      <EnvelopeSimpleIcon aria-hidden />
      {signal && !shortcut && <span className={"mail-dot " + signal} />}
    </button>
  );
}

export function MailTaskIcon() {
  return <EnvelopeSimpleIcon className="mail-task-icon" aria-label={t("mail.task")} />;
}

export function MailFace({ owner, size }: { owner: string; size: number }) {
  const { groups } = useDesk();
  if (owner === JOI_MAILBOX) return <JoiArt size={size} />;
  if (owner.startsWith("writer:")) return <EnvelopeSimpleIcon size={size} className="external-sender" aria-hidden />;
  return <GroupFace ids={groups.find((g) => g.workbenchId === owner)?.partnerIds ?? []} size={size} />;
}

export function MailClock({ until, expiry = false }: { until: string; expiry?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
  const name = [Math.floor(remaining / 60), remaining % 60].map((n) => String(n).padStart(2, "0")).join(":");
  return <span data-clock>{expiry ? t("mail.remaining", { name }) : name}</span>;
}

export function MailRetention({ task, change }: { task: MailTask; change: (action: "keep" | "hide") => void }) {
  if (!task.replyId && !task.kept) return null;
  return (
    <>
      {task.kept ? (
        <span className="mail-kept">
          <CheckCircleIcon />
          {t("mail.kept")}
        </span>
      ) : (
        task.hideAt && (
          <span className="mail-expiry">
            <MailClock until={task.hideAt} expiry />
            <button
              className="icon"
              type="button"
              title={t("mail.cancelHide")}
              aria-label={t("mail.cancelHide")}
              onClick={() => change("keep")}
            >
              <XIcon />
            </button>
          </span>
        )
      )}
      {task.replyId && !task.hidden && (
        <button type="button" className="link" onClick={() => change("hide")}>
          {t("mail.hide")}
        </button>
      )}
    </>
  );
}

function useMailSource(job: MailTask) {
  const { mailSources, setMailTarget } = useDesk();
  const name = useMailName();
  const id = job.sourceIds.find((source) => source === mailSources[job.goalId]) ?? job.sourceIds[0];
  return {
    label: t("mail.taskFrom", { name: job.external ?? name(job.from) }),
    open: id ? () => setMailTarget({ owner: job.owner, id }) : undefined,
  };
}

export function MailRequestCard({ job, subject, children, at }: { at: string; job: MailTask; subject: string; children: ReactNode }) {
  const { label, open } = useMailSource(job);
  return (
    <JoiTurn label={label}>
      <button type="button" className="mini-letter mail-request-card" onClick={open} disabled={!open} title={t("mail.return")}>
        <span className="mini-head">
          <EnvelopeSimpleIcon aria-hidden />
          <strong>{subject}</strong>
          {job.sourceIds.length > 1 && <small>{t("mail.merged", { n: job.sourceIds.length })}</small>}
          <ArrowUpRightIcon aria-hidden />
        </span>
        <span className="mini-request">{children}</span>
        <CardTime at={at} />
      </button>
    </JoiTurn>
  );
}

export function MailTaskBar({ job }: { job: MailTask }) {
  const { label, open } = useMailSource(job);
  const act = useMailAction();
  return (
    <div className="mail-taskbar">
      <MailTaskIcon />
      <span>{label}</span>
      {job.sourceIds.length > 1 && <span>{t("mail.merged", { n: job.sourceIds.length })}</span>}
      {open && (
        <button type="button" className="link" onClick={open}>
          {t("mail.return")}
        </button>
      )}
      <MailRetention task={job} change={(action) => void act(job, action)} />
    </div>
  );
}

export function MiniLetter({ card }: { card: MailCard }) {
  const { setMailTarget } = useDesk();
  const name = useMailName();
  const reply = card.replies.at(-1);
  return (
    <button type="button" className="mini-letter" onClick={() => setMailTarget({ owner: card.from, id: reply?.id ?? card.id })}>
      <span className="mini-head">
        <MailFace owner={card.to} size={28} />
        <strong>{name(card.to)}</strong>
        <small>
          <EnvelopeSimpleIcon />
          {reply ? t("mail.replied") : card.phase === "running" ? t("mail.running") : t("mail.delivered")}
        </small>
      </span>
      <span className="mini-request">{conclusionPreview(card.preview)}</span>
      {reply && (
        <>
          <span className="mini-answer">{conclusionPreview(reply.preview)}</span>
          <small>
            <CheckCircleIcon />
            <span>{t(card.goalId ? "mail.context" : "mail.pendingContext")}</span>
            <span className="spacer" />
            <span>{t("mail.viewReply")}</span>
            <ArrowUpRightIcon />
          </small>
        </>
      )}
      <CardTime at={card.at} />
    </button>
  );
}

export function MailContext() {
  const { data, current, setMailTarget } = useDesk();
  const name = useMailName();
  const goalId = current?.goal?.goalId;
  if (!goalId) return null;
  const replies = new Map(
    (data?.chat.mail?.cards ?? []).flatMap((card) =>
      card.goalId === goalId
        ? card.replies.map((reply) => [reply.id, { ...reply, from: card.from, to: card.to }] as const)
        : [],
    ),
  );
  if (!replies.size) return null;
  return (
    <details className="mail-context" open>
      <summary>{t("mail.responses", { n: replies.size })}</summary>
      {[...replies.values()].map((reply) => (
        <button
          key={reply.id}
          className="mail-context-item"
          type="button"
          onClick={() => setMailTarget({ owner: reply.from, id: reply.id })}
        >
          <b>{name(reply.to)}</b>
          <span>{conclusionPreview(reply.preview)}</span>
        </button>
      ))}
    </details>
  );
}
