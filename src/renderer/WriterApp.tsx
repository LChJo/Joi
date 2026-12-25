import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRightIcon,
  CaretDownIcon,
  EnvelopeIcon,
  EnvelopeOpenIcon,
  KeyIcon,
  NotePencilIcon,
  PaperPlaneTiltIcon,
  PlugsConnectedIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { LetterAddress, NewLetter } from "../shared/letters";
import { JoiArt, Wordmark } from "./ChatIdentity";
import { t, useI18n } from "./i18n";
import { DeliveryTime, LetterFace, LetterModal, RecipientChooser } from "./LetterControls";
import { finished, recipientName, statusLabel } from "./letter-format";
import { MailEditor } from "./MailAttachments";
import { LetterDetailView } from "./LetterDetailView";
import { FeishuPanel } from "./FeishuPanel";
import {
  addressId,
  LetterClient,
  LetterError,
  recipientFor,
  requestId,
  rememberWriter,
  rememberedWriter,
  writerMarker,
} from "./letter-client";
import { useLetterList } from "./useLetterList";

interface Session {
  client: LetterClient;
  recipients: LetterAddress[];
}
interface Draft extends NewLetter {
  id: string;
  phase: "ready" | "sending" | "uncertain" | "rejected";
  files: File[];
  rejection?: string;
}
function blank(): Draft {
  return { subject: "", body: "", files: [], recipient: { kind: "joi" }, id: requestId(), phase: "ready" };
}
const hasContent = (d: Draft) => d.subject || d.body || d.files.length || d.recipient.kind === "group";
function Brand() {
  return (
    <div className="brand">
      <JoiArt size={36} />
      <Wordmark />
      <span>{t("letters.title")}</span>
    </div>
  );
}

export function WriterApp() {
  const { locale } = useI18n();
  const [session, set] = useState<Session>();
  const [busy, wait] = useState(() => !!rememberedWriter());
  const opening = useRef<AbortController | undefined>(undefined);
  const [error, fail] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<LetterClient | undefined>(undefined);
  useEffect(() => {
    document.title = "Joi · " + t("letters.title");
  }, [locale]);
  function clear(message = "") {
    opening.current?.abort();
    opening.current = undefined;
    active.current?.close();
    active.current = undefined;
    set(undefined);
    fail(message);
    wait(false);
    if (input.current) input.current.value = "";
  }
  const enter = useCallback(async (value: string, existing = "") => {
    if ((!value && !existing) || opening.current || active.current) return;
    const controller = new AbortController();
    opening.current = controller;
    wait(true);
    fail("");
    try {
      const client = await LetterClient.open(value, existing, controller.signal, () => clear(t("letters.invalid")));
      if (controller.signal.aborted) return;
      if (existing && rememberedWriter() !== existing) return clear();
      rememberWriter(client.id);
      active.current = client;
      const recipients = await client.recipients();
      if (!client.closed) set({ client, recipients });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof LetterError && error.status === 401) {
        if (existing && rememberedWriter() === existing) rememberWriter("");
        clear(t("letters.invalid"));
      } else clear(t("letters.unavailable"));
    } finally {
      if (opening.current === controller) {
        opening.current = undefined;
        wait(false);
      }
    }
  }, []);
  useEffect(() => {
    const restore = () => {
      const saved = rememberedWriter();
      if (saved) void enter("", saved);
      else wait(false);
    };
    const close = () => clear();
    const changed = (event: StorageEvent) => {
      if (event.key === writerMarker && event.newValue !== active.current?.id) close();
    };
    restore();
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", restore);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("storage", changed);
      opening.current?.abort();
      opening.current = undefined;
      active.current?.close();
      active.current = undefined;
    };
  }, [enter]);
  if (session)
    return (
      <WritingDesk
        {...session}
        logout={() => {
          session.client.logout();
          clear();
        }}
      />
    );
  return (
    <div className="desktop-ui letters">
      <header id="headbar">
        <div className="bar">
          <Brand />
        </div>
      </header>
      <main id="paper">
        {busy && rememberedWriter() ? (
          <section className="gate" role="status">
            {t("letters.loading")}
          </section>
        ) : (
          <section className="gate">
            <JoiArt size={86} mood="happy" />
            <h1>{t("letters.access")}</h1>
            <p>{t("letters.accessDetails")}</p>
            <form
              autoComplete="off"
              onSubmit={(event) => {
                event.preventDefault();
                void enter(input.current?.value.trim() ?? "");
              }}
            >
              <label>
                {t("letters.key")}
                <input
                  ref={input}
                  required
                  type="password"
                  autoComplete="off"
                  placeholder={t("letters.placeholderKey")}
                  spellCheck={false}
                />
              </label>
              {error && (
                <p className="letter-error" role="alert">
                  {error}
                </p>
              )}
              <button type="submit" className="pill primary" disabled={busy}>
                {t("letters.login")}
                <ArrowRightIcon />
              </button>
            </form>
            <small>{t("letters.keyNote")}</small>
          </section>
        )}
      </main>
    </div>
  );
}

type Panel = "lookup" | "choose" | "recent" | "feishu";
function WritingDesk({ client, recipients, logout }: Session & { logout: () => void }) {
  const { rows, state, heartbeat, retry } = useLetterList(client);
  const [addresses, replace] = useState(recipients);
  const [drafts, save] = useState(() => [blank()]);
  const [selection, choose] = useState(() => drafts[0]?.id ?? "");
  const [panel, show] = useState<Panel>();
  const [lookup, find] = useState("");
  const [narrow, narrowTo] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia("(max-width: 820px)").matches,
  );
  const [notice, announce] = useState("");
  const reading = useRef<HTMLElement>(null);
  const directoryRequest = useRef(0);
  const draft = drafts.find((d) => d.id === selection);
  const busy = draft?.phase === "sending";
  const locked = busy || draft?.phase === "uncertain";
  const unsent = drafts.filter((d) => d.id !== selection && hasContent(d));
  const unread = rows.filter((row) => row.unread).length;
  const running = rows.filter((row) => !finished(row)).length;
  const selected = rows.find((row) => row.id === selection);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 820px)");
    const change = () => narrowTo(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (reading.current) reading.current.scrollTop = 0;
  }, [selection]);

  function refresh() {
    const request = ++directoryRequest.current;
    void client
      .recipients()
      .then((value) => {
        if (directoryRequest.current === request) replace(value);
      })
      .catch(() => undefined);
  }
  function modal(name?: Panel) {
    if (name === "choose" || name === "feishu") refresh();
    show(name);
  }
  function select(id: string) {
    choose(id);
    show(undefined);
    announce("");
    save((prev) => prev.filter((d) => d.id === id || hasContent(d)));
  }
  function create() {
    show(undefined);
    announce("");
    if (draft && !hasContent(draft)) return;
    const fresh = blank();
    save((prev) => [fresh, ...prev.filter(hasContent)]);
    choose(fresh.id);
  }
  function patch(id: string, data: Partial<Draft>) {
    save((prev) => prev.map((d) => (d.id === id ? { ...d, ...data } : d)));
  }
  function edit(data: Partial<Pick<Draft, "recipient" | "subject" | "body" | "files">>) {
    if (draft && !locked) patch(draft.id, { ...data, phase: "ready" });
  }
  async function send({ id, subject, recipient, body, phase, files }: Draft) {
    if (!subject.trim() || !body.trim() || phase === "sending") return;
    patch(id, { phase: "sending" });
    try {
      const receipt = await client.send({ subject, recipient, body }, id, files);
      save((prev) => prev.filter((row) => row.id !== id));
      choose((previous) => (previous === id ? receipt.id : previous));
      announce(t("letters.queued") + " · " + subject);
    } catch (e) {
      const status = e instanceof LetterError ? e.status : 0;
      const rejected = [400, 404, 409, 413, 422].includes(status);
      const rejection = status === 413 ? t("mail.fileLimit") : status === 422 ? t("mail.fileReadError") : t("letters.unaccepted");
      patch(id, { phase: rejected ? "rejected" : "uncertain", rejection });
      if (rejected && status !== 413 && status !== 422) refresh();
    }
  }

  const list = (
    <aside id="recent" aria-label={t("letters.recent")}>
      <div className="list-top">
        <button id="new-mail" className="pill primary" onClick={create}>
          <PlusIcon />
          {t("letters.new")}
        </button>
        {narrow && (
          <button className="icon" aria-label={t("letters.close")} onClick={() => show(undefined)}>
            <XIcon />
          </button>
        )}
      </div>
      {!!unsent.length && (
        <>
          <div className="section-label">{t("letters.drafts")}</div>
          {unsent.map((d) => (
            <button key={d.id} className="draft-link" onClick={() => select(d.id)}>
              <NotePencilIcon />
              <span>{d.subject || t("letters.untitled")}</span>
              {d.phase !== "ready" && (
                <small>{d.phase === "sending" ? t("letters.sending") : t("letters.sendAgain")}</small>
              )}
            </button>
          ))}
        </>
      )}
      <div className="section-label">
        {t("letters.recent")}
        {running > 0 && <small>{t("letters.inProgress", { count: running })}</small>}
      </div>
      {!rows.length && <p className="empty-mails">{state === "connecting" ? t("letters.loading") : t("letters.empty")}</p>}
      {rows.map((row) => (
        <button
          key={row.id}
          className="mail-preview-row"
          aria-current={selection === row.id}
          onClick={() => select(row.id)}
        >
          <LetterFace to={row.recipient} addresses={addresses} />
          <span className="grow">
            <span className="mail-route">
              <b>{row.subject}</b>
              <DeliveryTime value={row.acceptedAt} />
            </span>
            <span className="mail-route">
              <small>
                {row.source === "feishu" && t("letters.feishu") + " · "}
                {row.recipientName}
              </small>
              <small className={row.unread ? "unseen" : finished(row) ? "" : "in-flight"}>
                {row.unread && row.state === "replied" ? t("letters.unseen") : statusLabel(row)}
              </small>
            </span>
          </span>
        </button>
      ))}
      {rows.length === 100 && <p className="list-end">{t("letters.lastHundred")}</p>}
    </aside>
  );

  return (
    <div className="desktop-ui letters with-rail">
      <header id="headbar">
        <div className="bar">
          <div className="bar-tools">
            <Brand />
            <button className="feishu-link" onClick={() => modal("feishu")}>
              <PlugsConnectedIcon />
              {t("letters.bind")}
            </button>
          </div>
          <div className="bar-tools">
            {narrow && (
              <button className="link" onClick={() => show("recent")}>
                <EnvelopeIcon />
                {t("letters.mail")}
                {unread > 0 && <b>{unread}</b>}
              </button>
            )}
            <button className="link" onClick={() => show("lookup")}>
              <EnvelopeOpenIcon />
              {narrow ? t("letters.lookupShort") : t("letters.lookup")}
            </button>
            <span className="key-tail">
              <KeyIcon />
              •••• {client.tail}
            </span>
            <button className="link" onClick={logout}>
              {t("letters.logout")}
            </button>
          </div>
        </div>
      </header>
      <div className="sr-only" role="status">
        {notice} {unread > 0 ? t("letters.unread", { count: unread }) : ""}
      </div>
      <div id="write-space">
        {!narrow && list}
        <main id="reading" ref={reading}>
          <div id="paper">
            {state === "offline" && (
              <p role="status" className="letter-error">
                {t("letters.offline")}{" "}
                <button className="text-action" onClick={retry}>
                  {t("letters.retry")}
                </button>
              </p>
            )}
            {narrow && !draft && (
              <button className="text-action mobile-compose" onClick={create}>
                <PlusIcon />
                {t("letters.new")}
              </button>
            )}
            {draft ? (
              <>
                <div className="heading">
                  <h1>{t("letters.compose")}</h1>
                  {narrow && hasContent(draft) && (
                    <button className="text-action" onClick={create}>
                      <PlusIcon />
                      {t("letters.new")}
                    </button>
                  )}
                </div>
                <form
                  id="letter"
                  className="letter"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send(draft);
                  }}
                >
                  <div className="address">
                    {t("letters.to")}
                    <button type="button" className="who" disabled={locked} onClick={() => modal("choose")}>
                      <LetterFace to={draft.recipient} addresses={addresses} size={32} />
                      <span>{recipientName(draft.recipient, addresses)}</span>
                      <CaretDownIcon />
                    </button>
                  </div>
                  <label className="address">
                    {t("letters.subject")}
                    <input
                      required
                      readOnly={locked}
                      value={draft.subject}
                      onChange={(e) => edit({ subject: e.target.value })}
                      placeholder={t("letters.subjectHint")}
                    />
                  </label>
                  <MailEditor
                    key={draft.id}
                    files={draft.files.map(file => ({ filename: file.name, size: file.size }))}
                    disabled={locked}
                    add={batch => edit({ files: [...draft.files, ...batch] })}
                    remove={index => edit({ files: draft.files.filter((_, i) => i !== index) })}
                  >
                    <textarea
                      required
                      readOnly={locked}
                      aria-label={t("letters.body")}
                      value={draft.body}
                      onChange={(e) => edit({ body: e.target.value })}
                      placeholder={t("letters.bodyHint")}
                    />
                  </MailEditor>
                  {(draft.phase === "uncertain" || draft.phase === "rejected") && (
                    <p className="letter-error" role="alert">
                      {draft.phase === "uncertain" ? t("letters.uncertain") : draft.rejection}
                    </p>
                  )}
                  <div className="send-row">
                    <small>{draft.recipient.kind === "joi" ? t("letters.joiHint") : t("letters.groupHint")}</small>
                    <button
                      id="send"
                      type="submit"
                      className="pill primary"
                      disabled={busy || !draft.body.trim() || !draft.subject.trim()}
                    >
                      {busy ? t("letters.sending") : locked ? t("letters.verify") : t("letters.send")}
                      <PaperPlaneTiltIcon />
                    </button>
                  </div>
                </form>
                <p className="aside-note">
                  <EnvelopeIcon />
                  {t("letters.concurrent")}
                </p>
              </>
            ) : (
              <LetterDetailView
                key={selection}
                id={selection}
                client={client}
                addresses={addresses}
                summary={selected}
                heartbeat={heartbeat}
              />
            )}
          </div>
        </main>
      </div>
      {panel === "lookup" && (
        <LetterModal name={t("letters.lookup")} onClose={() => show(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (lookup.trim()) {
                select(lookup.trim());
                find("");
              }
            }}
          >
            <label>
              {t("letters.receipt")}
              <input value={lookup} required autoComplete="off" onChange={(e) => find(e.target.value)} />
            </label>
            <div className="letter-actions">
              <button type="submit" disabled={!lookup.trim()} className="pill primary">
                {t("letters.check")}
              </button>
            </div>
          </form>
        </LetterModal>
      )}
      {panel === "recent" && narrow && (
        <LetterModal name={t("letters.recent")} mobile onClose={() => show(undefined)}>
          {list}
        </LetterModal>
      )}
      {panel === "choose" && draft && (
        <RecipientChooser
          to={draft.recipient}
          addresses={addresses}
          onClose={() => show(undefined)}
          onPick={(item) => {
            edit({ recipient: recipientFor(addressId(item)) });
            show(undefined);
          }}
        />
      )}
      {panel === "feishu" && <FeishuPanel client={client} addresses={addresses} close={() => show(undefined)} />}
    </div>
  );
}
