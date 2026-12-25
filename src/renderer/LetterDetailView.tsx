import { useEffect, useState } from "react";
import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import type { LetterAddress, LetterDetail, LetterSummary } from "../shared/letters";
import { type LetterClient, LetterError } from "./letter-client";
import { MailDownloads } from "./MailAttachments";
import { SafeMarkdown } from "./SafeMarkdown";
import { JoiArt } from "./ChatIdentity";
import { t } from "./i18n";
import { CopyText, DeliveryTime, LetterFace, OriginalLetter } from "./LetterControls";
import { finished, statusLabel } from "./letter-format";

export function LetterDetailView({
  client,
  id,
  summary,
  heartbeat,
  addresses,
}: {
  client: LetterClient;
  id: string;
  summary: LetterSummary | undefined;
  heartbeat: number;
  addresses: LetterAddress[];
}) {
  const [mail, set] = useState<LetterDetail>();
  const [error, report] = useState("");
  const [attempt, retry] = useState(0);
  const [visible, setVisible] = useState(!document.hidden);
  const state = summary?.state;
  const change = summary?.handler;
  const terminal = !!mail && finished(mail);
  // A receipt can stay open after it has dropped out of the latest hundred.
  const check = !summary && !terminal ? heartbeat : 0;
  useEffect(() => {
    if (terminal) return;
    let cancelled = false;
    void client
      .letter(id)
      .then((value) => {
        if (!cancelled) {
          set(value);
          report("");
        }
      })
      .catch((e: unknown) => {
        if (!cancelled)
          report(e instanceof LetterError && e.status === 404 ? t("letters.missing") : t("letters.unavailable"));
      });
    return () => {
      cancelled = true;
    };
  }, [id, client, state, change, attempt, check, terminal]);
  useEffect(() => {
    const see = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", see);
    return () => document.removeEventListener("visibilitychange", see);
  }, []);
  const unread = summary?.unread ?? mail?.unread;
  useEffect(() => {
    if (!terminal || !visible || !unread) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const mark = () => {
      void client.read(id).catch(() => {
        if (!disposed && !client.closed) timer = setTimeout(mark, 5000);
      });
    };
    mark();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [client, id, terminal, visible, unread]);
  return (
    <>
      <div className="heading">
        <h1>
          {terminal && mail.state === "replied" ? t("letters.answer") : mail ? statusLabel(mail) : t("letters.lookup")}
        </h1>
      </div>
      <section className="letter response">
        {error && (
          <p className="letter-error" role="alert">
            {error}{" "}
            <button className="text-action" onClick={() => retry((n) => n + 1)}>
              {t("letters.retry")}
            </button>
          </p>
        )}
        {!mail && !error && <p>{t("letters.loading")}</p>}
        {mail && (
          <>
            <div className="from">
              <LetterFace to={mail.recipient} addresses={addresses} size={42} />
              <div className="grow">
                <b>{mail.subject}</b>
                <small>
                  {mail.recipientName} · <DeliveryTime value={mail.acceptedAt} />
                  {mail.source === "feishu" && " · " + t("letters.feishu")}
                  {mail.sourceBot && " · " + mail.sourceBot}
                </small>
              </div>
              <span role="status" className="phase">
                {mail.state === "failed" ? <WarningCircleIcon /> : mail.state === "replied" ? <CheckCircleIcon /> : null}
                {statusLabel(mail)}
              </span>
            </div>
            {mail.handler && mail.handler !== mail.recipientName && (
              <small className="letter-handler">
                {t("letters.handler")} · {mail.handler}
              </small>
            )}
            {terminal ? (
              <div className="answer mail-markdown">
                {mail.state === "failed" ? t("letters.failHint") : <SafeMarkdown>{mail.reply ?? ""}</SafeMarkdown>}
              </div>
            ) : (
              <div className="waiting">
                <JoiArt size={72} mood="thinking" />
                <p>{t("letters.waitingHint")}</p>
              </div>
            )}
            <MailDownloads files={mail.attachments} load={index => client.attachment(mail.id, index)} />
            <OriginalLetter body={mail.body} />
          </>
        )}
        <div className="letter-code">
          <div className="grow">
            <small>{t("letters.receipt")}</small>
            <code>{id}</code>
          </div>
          <CopyText value={id} />
        </div>
      </section>
    </>
  );
}
