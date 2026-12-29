import {
  ArchiveIcon,
  ArrowBendUpLeftIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CaretRightIcon,
  EnvelopeOpenIcon,
  EnvelopeSimpleIcon,
  FileIcon,
  PaperPlaneTiltIcon,
  StackIcon,
  TrayIcon,
} from "@phosphor-icons/react";
import type { MailLetter, MailTask } from "../shared/mailbox";
import { JoiArt, Team } from "./ChatIdentity";
import { MailClock, MailFace, MailRetention } from "./ChatMail";
import { useMailName } from "./useMailbox";
import { MailEditor, MailDownloads } from "./MailAttachments";
import { SafeMarkdown } from "./SafeMarkdown";
import { DrawerExportMenu } from "./ResultExportMenu";
import { t } from "./i18n";
import { useDesk } from "./useDesktopChat";
import type { MailboxController } from "./useMailbox";

export function MailStatus({ letter, owner }: { letter: MailLetter; owner: string }) {
  if (letter.from === owner)
    return (
      <span className="mail-status">
        {letter.sourceIds.length || letter.replyIds.length ? t("mail.replied") : t("mail.delivered")}
      </span>
    );
  return (
    <span className="mail-status">
      <i className={"mail-dot " + letter.phase} />
      {letter.failed ? t("letters.failed") : t(`mail.${letter.phase}`)}
    </span>
  );
}

function Back({ mail }: { mail: MailboxController }) {
  return (
    <button type="button" className="icon mail-small" aria-label={t("mail.back")} onClick={mail.back}>
      <ArrowLeftIcon />
    </button>
  );
}

function Compose({ mail }: { mail: MailboxController }) {
  const name = useMailName();
  const { draft, edit, identities } = mail;
  if (!draft) return null;
  const retired = !!draft.to && !identities.includes(draft.to);
  return (
    <>
      <div className="mail-tools">
        <Back mail={mail} />
        <strong>{draft.replyTo ? t("mail.supplement") : t("mail.compose")}</strong>
        <span className="spacer" />
        {draft === mail.saved && <span className="mail-status">{t("mail.saved")}</span>}
        <button type="button" onClick={mail.discard} disabled={mail.busy}>
          {t("mail.discard")}
        </button>
      </div>
      <form
        className="mail-compose"
        onSubmit={(event) => {
          event.preventDefault();
          mail.send();
        }}
      >
        <div>
          {t("mail.from")}
          <MailFace owner={mail.owner} size={28} />
          <b>{name(mail.owner)}</b>
        </div>
        <label>
          {t("mail.recipient")}
          <select
            aria-label={t("mail.recipient")}
            value={retired ? "" : draft.to}
            disabled={mail.busy || (!!draft.replyTo && !retired)}
            onChange={(event) => {
              const next = { ...draft, to: event.target.value };
              if (retired) delete next.replyTo;
              edit(next);
            }}
          >
            <option value="">{retired ? t("mail.invalidRecipient") : t("mail.recipientHint")}</option>
            {identities
              .filter((id) => id !== mail.owner)
              .map((id) => (
                <option key={id} value={id}>
                  {name(id)}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("mail.subject")}
          <input
            aria-label={t("mail.subject")}
            value={draft.subject}
            placeholder={t("mail.subjectHint")}
            disabled={mail.busy}
            onChange={(event) => edit({ ...draft, subject: event.target.value })}
          />
        </label>
        <MailEditor
          key={draft.id}
          files={draft.attachments ?? []}
          disabled={mail.busy}
          add={mail.attach}
          remove={index => edit({ ...draft, attachments: (draft.attachments ?? []).filter((_, i) => i !== index) })}
        >
          <textarea
            aria-label={t("mail.body")}
            placeholder={draft.replyTo ? t("mail.replyHint") : t("mail.bodyHint")}
            value={draft.body}
            disabled={mail.busy}
            onChange={(event) => edit({ ...draft, body: event.target.value })}
          />
        </MailEditor>
        <div>
          <button className="link" type="button" disabled={mail.busy} onClick={mail.saveDraft}>
            {t("mail.save")}
          </button>
          <span className="spacer" />
          <button className="pill primary" type="submit" disabled={mail.busy || retired}>
            <PaperPlaneTiltIcon />
            {t("mail.send")}
          </button>
        </div>
      </form>
    </>
  );
}

function Related({ ids, mail }: { ids: string[]; mail: MailboxController }) {
  return ids.map((id) => {
    const source = mail.letters.find((m) => m.id === id);
    return (
      source && (
        <button type="button" key={id} className="mail-related" onClick={() => mail.select(id)}>
          <EnvelopeSimpleIcon />
          {source.subject}
          <CaretRightIcon />
        </button>
      )
    );
  });
}

function CheckNotice({ mail, m }: { mail: MailboxController; m: MailLetter }) {
  const desk = useDesk();
  const host = desk.groups.find((g) => g.workbenchId === m.to);
  const reason = m.reason;
  return (
    <div className="letter-next">
      <JoiArt size={38} mood="thinking" />
      <div>
        <b>{t("mail.checking")}</b>
        <p>{reason ? t(reason === "archived" ? "mail.archivedReason" : `mail.${reason}`) : t("mail.checkHint")}</p>
        {mail.box?.nextCheckAt && reason !== "missing" && (
          <small>
            {t("mail.next")} <MailClock until={mail.box.nextCheckAt} />
          </small>
        )}
      </div>
      {reason === "model" && (
        <button type="button" className="pill" onClick={() => desk.go("connect")}>
          {t("mail.connect")}
        </button>
      )}
      {reason === "members" && host && (
        <button
          type="button"
          className="pill"
          onClick={() => {
            desk.open(host);
            desk.setDrawer({ type: "invite" });
          }}
        >
          {t("desk.invite")}
        </button>
      )}
      {reason === "archived" && host && (
        <button type="button" className="pill" onClick={() => desk.open(host)}>
          {t("mail.showArchive")}
        </button>
      )}
      {reason === "dispatch" && (
        <button type="button" className="pill" onClick={() => mail.act("retry")}>
          {t("mail.retry")}
        </button>
      )}
    </div>
  );
}

function TaskCard({ mail, job }: { mail: MailboxController; job: MailTask }) {
  const desk = useDesk();
  const name = useMailName();
  const task = desk.all.find((item) => item.goal?.goalId === job.goalId);
  const group = desk.groups.find((room) => room.workbenchId === job.workbenchId);
  const participants = task?.participantIds ?? [];
  const labels = participants.map((id) => desk.members.find((p) => p.partnerId === id)?.displayName).filter(Boolean);
  const status = job.replyId ? t("mail.replied") : task ? t(`desk.${task.state}`) : t("mail.running");
  const question = task?.goal?.questions?.find((q) => q.status === "ACTIVE")?.question ?? task?.goal?.clarification?.prompt;
  const description = job.unavailable
    ? t("mail.gone")
    : job.deliveryFailed
      ? t("mail.delivery")
      : job.replyId
        ? t("mail.published", { name: job.external ?? name(job.from) })
        : (question ?? task?.summary);
  return (
    <div className="letter-job">
      <div className="mail-line">
        <b>
          <StackIcon />
          {job.sourceIds.length > 1 ? t("mail.merged", { n: job.sourceIds.length }) : t("mail.task")}
        </b>
        <span className="mail-status">
          <i className={"mail-dot " + (job.replyId ? "done" : "running")} />
          {status}
        </span>
      </div>
      <Related ids={job.sourceIds.filter((id) => id !== mail.current?.id)} mail={mail} />
      <div className="mail-job-title">
        {participants.length ? <Team ids={participants} size={34} /> : <JoiArt size={34} />}
        <div>
          <strong>{task?.title ?? job.title}</strong>
          <p>{[job.owner !== job.workbenchId ? group?.name : undefined, labels.join("、"), description].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      {!job.unavailable && !!group && (
        <div className="letter-actions">
          {group.archived ? (
            <button type="button" className="pill" onClick={() => desk.open(group)}>
              {t("mail.showArchive")}
            </button>
          ) : (
            <button type="button" className="pill primary" disabled={mail.busy} onClick={() => mail.act("open", job)}>
              {t(question && !job.replyId ? "desk.locate" : "mail.openTask")}
              <ArrowUpRightIcon />
            </button>
          )}
          <MailRetention task={job} change={(action) => mail.act(action, job)} />
          {job.deliveryFailed && (
            <button type="button" className="pill" onClick={() => mail.act("retry")}>
              {t("mail.retryDelivery")}
            </button>
          )}
          {!job.replyId && task && ["failed", "stopped", "paused"].includes(task.state) && (
            <button type="button" className="pill" onClick={() => mail.act("resume", job)}>
              {t("desk.resume")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function MailboxReader({ mail }: { mail: MailboxController }) {
  const name = useMailName();
  const { locale, api } = useDesk();
  const { current: m, owner } = mail;
  if (mail.draft) return <Compose mail={mail} />;
  if (!m)
    return (
      <div className="mail-empty">
        <EnvelopeOpenIcon />
        {t("mail.select")}
      </div>
    );
  const incoming = m.to === owner;
  const canReply = incoming && !m.external && mail.identities.includes(m.from);
  const original = !m.sourceIds.length;
  return (
    <>
      <div className="mail-tools">
        <Back mail={mail} />
        <MailStatus letter={m} owner={owner} />
        <span className="spacer" />
        {incoming && m.phase === "done" && (
          <button
            type="button"
            onClick={() => mail.act("read")}
            className="mail-mark"
            title={t("mail.mark")}
            aria-label={t("mail.mark")}
          >
            <EnvelopeOpenIcon />
            <span>{t("mail.mark")}</span>
          </button>
        )}
        <DrawerExportMenu key={m.id} api={api} mailOwner={owner} mailId={m.id} body={m.body} />
        <button
          type="button"
          onClick={() => mail.act("archive")}
          title={t(m.archived ? "mail.moveBack" : "mail.archive")}
          aria-label={t(m.archived ? "mail.moveBack" : "mail.archive")}
        >
          {m.archived ? <TrayIcon /> : <ArchiveIcon />}
          <span>{t(m.archived ? "mail.moveBack" : "mail.archive")}</span>
        </button>
        {canReply && (
          <button type="button" onClick={() => mail.compose(m)} title={t("mail.reply")} aria-label={t("mail.reply")}>
            <ArrowBendUpLeftIcon />
            <span>{t("mail.reply")}</span>
          </button>
        )}
      </div>
      <div className="letter-scroll" key={m.id}>
        <article className="letter">
          <h1>{m.subject}</h1>
          <div className="mail-author">
            <MailFace owner={m.from} size={42} />
            <div>
              <b>{incoming && m.external ? m.external + " · " + t("letters.source") : name(m.from)}</b>
              <p>{t("mail.to", { name: !incoming && m.external ? m.external : name(m.to) })}</p>
            </div>
            <time dateTime={m.at}>
              {new Date(m.at).toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </time>
          </div>
          {m.body !== m.subject && (
            <div className="letter-body mail-markdown"><SafeMarkdown>{m.body}</SafeMarkdown></div>
          )}
          <MailDownloads files={m.attachments} load={index => api.mailAttachment(m.id, index)} />
          {!m.attachments?.length && m.files.map((file, index) => (
            <div className="mail-file" key={String(index) + file}>
              <FileIcon />
              {file}
            </div>
          ))}
          {m.replyIds.map((id) => {
            const reply = mail.letters.find((r) => r.id === id);
            if (!reply) return null;
            return (
              <div className="mail-reply" key={id}>
                <b>
                  <ArrowBendUpLeftIcon />
                  {t("mail.theirReply", { name: name(reply.from) })}
                </b>
                <div className="mail-markdown"><SafeMarkdown>{reply.body}</SafeMarkdown></div>
                <MailDownloads files={reply.attachments} load={index => api.mailAttachment(reply.id, index)} />
                <button type="button" className="link" onClick={() => mail.select(id)}>
                  {t("mail.viewReply")}
                  <ArrowUpRightIcon />
                </button>
              </div>
            );
          })}
          {incoming && original && (m.task ? <TaskCard mail={mail} job={m.task} /> : !m.failed && !m.replyIds.length && <CheckNotice mail={mail} m={m} />)}
          {!incoming && original && mail.identities.includes(m.to) && (
            <button type="button" className="link mail-visit" onClick={() => mail.chooseOwner(m.to, m.id)}>
              {t("mail.openOther", { name: name(m.to) })}
              <ArrowUpRightIcon />
            </button>
          )}
          {!original && (
            <div className="mail-reply">
              <b>{t("mail.related")}</b>
              <Related ids={m.sourceIds} mail={mail} />
            </div>
          )}
        </article>
      </div>
    </>
  );
}
