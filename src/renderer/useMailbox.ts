import { useCallback, useEffect, useRef, useState } from "react";
import {
  JOI_MAILBOX,
  type MailboxDto,
  type MailCommand,
  type MailDraft,
  type MailEditableDraft,
  MAX_MAIL_ATTACHMENT_BYTES,
  type MailFolder,
  type MailLetter,
  type MailTask,
} from "../shared/mailbox";
import { t } from "./i18n";
import { randomUuid } from "./random-uuid";
import { useDesk, type MailTarget } from "./useDesktopChat";

const folderOf = (owner: string, letter: MailLetter): MailFolder =>
  letter.archived ? "archived" : letter.from === owner ? "sent" : "inbox";

function submission({ attachments, id, from, to, body, subject, replyTo }: MailEditableDraft): MailDraft {
  return {
    id, from, to, body, subject,
    ...(replyTo ? { replyTo } : {}),
    ...(attachments?.length ? { attachmentIds: attachments.map(file => file.attachmentId) } : {}),
  };
}

export function useMailbox(target: MailTarget) {
  const desk = useDesk();
  const { api, groups, setMailTarget, reload: reloadDesk } = desk;
  const { owner } = target;
  const [box, setBox] = useState<MailboxDto>();
  const [folder, setFolder] = useState<MailFolder>("inbox");
  const [selected, setSelected] = useState("");
  const [detail, showDetail] = useState(!!target.id);
  const [query, search] = useState("");
  const [error, setError] = useState("");
  const [draft, edit] = useState<MailEditableDraft>();
  const [saved, setSaved] = useState<MailEditableDraft>();
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const initial = useRef(target.id);
  const pending = useRef(Promise.resolve());
  const active = useRef(false);
  const identities = [JOI_MAILBOX, ...groups.filter((room) => !room.archived).map((room) => room.workbenchId)];
  const reload = useCallback(async () => {
    const seq = ++version.current;
    const currentRequest = () => active.current && seq === version.current;
    try {
      const next = await api.mailbox(owner);
      if (!currentRequest() || owner !== next.owner) return;
      const focus = initial.current && next.letters.find((letter) => letter.id === initial.current);
      initial.current = undefined;
      setBox(next);
      setError((reason) => (reason === t("mail.readFailed") ? "" : reason));
      if (focus) {
        setSelected(focus.id);
        setFolder(folderOf(owner, focus));
        if (!target.previewOnly && focus.to === owner && focus.phase === "done") {
          await api.writeMail({ action: "read", owner, id: focus.id });
          void reloadDesk();
          if (currentRequest()) {
            setBox({ ...next, letters: next.letters.map((m) => (m.id === focus.id ? { ...m, phase: "read" } : m)) });
          }
        }
      }
    } catch {
      if (currentRequest()) setError(t("mail.readFailed"));
    }
  }, [api, owner, reloadDesk, target.previewOnly]);
  useEffect(() => {
    active.current = true;
    const timer = setTimeout(() => void reload(), 0);
    return () => {
      clearTimeout(timer);
      active.current = false;
    };
  }, [desk.data?.chat.mail?.revision, reload]);

  const letters = box?.letters ?? [];
  const rows = folder === "drafts" ? (box?.drafts ?? []) : letters.filter((letter) => folderOf(owner, letter) === folder);
  const names = new Map(groups.map((g) => [g.workbenchId, g.name]));
  names.set(JOI_MAILBOX, "Joi");
  const needle = query.trim().toLocaleLowerCase();
  const visible = needle
    ? rows.filter((m) =>
        [m.subject, m.body, "external" in m ? m.external : undefined, names.get(m.from), names.get(m.to)].some((value) => value?.toLocaleLowerCase().includes(needle)),
      )
    : rows;
  const item = visible.find((m) => m.id === selected) ?? visible[0];
  const current = item && "phase" in item ? item : undefined;

  // Serialize autosaves and submissions so an in-flight save cannot resurrect a discarded draft.
  const write = useCallback(
    (action: MailCommand) => {
      const attempt = pending.current.then(() => api.writeMail(action));
      pending.current = attempt.catch(() => undefined);
      return attempt;
    },
    [api],
  );
  const save = useCallback(
    async (value: MailEditableDraft) => {
      await write({ ...submission(value), action: "draft" });
      if (active.current) setSaved(value);
    },
    [write],
  );
  const dirty = draft && draft !== saved && !!(saved?.id === draft.id || draft.to || draft.subject || draft.body || draft.attachments?.length);
  useEffect(() => {
    if (!draft || !dirty || busy) return;
    const timer = setTimeout(() => {
      void save(draft).catch(() => setError(t("mail.writeFailed")));
    }, 500);
    return () => clearTimeout(timer);
  }, [draft, dirty, busy, save]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch {
      if (active.current) setError(t("mail.writeFailed"));
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const leave = (next: () => void) => {
    const done = () => {
      if (draft) {
        edit(undefined);
        if (dirty || saved) void reload();
      }
      setError("");
      next();
    };
    if (!busy && draft && dirty)
      void run(async () => {
        await save(draft);
        done();
      });
    else if (!busy || !draft) done();
  };
  const navigate = (to: MailFolder, id = "") => {
    setFolder(to);
    setSelected(id);
    showDetail(!!id);
    search("");
  };
  const close = () => leave(() => setMailTarget(null));
  const back = () => leave(() => showDetail(false));
  const chooseOwner = (ownerId: string, id?: string) => leave(() => setMailTarget({ owner: ownerId, ...(id ? { id } : {}) }));
  const chooseFolder = (to: MailFolder) => leave(() => navigate(to));
  const compose = (reply?: MailLetter) =>
    leave(() => {
      setSaved(undefined);
      edit({
        id: randomUuid(),
        from: owner,
        to: reply?.from ?? "",
        body: "",
        subject: reply ? t("mail.replySubject", { name: reply.subject }) : "",
        ...(reply ? { replyTo: reply.id } : {}),
      });
      showDetail(true);
    });
  const select = (id: string) =>
    leave(() => {
      const message = letters.find((m) => m.id === id);
      if (!message) {
        const value = box?.drafts.find((d) => d.id === id);
        if (value) {
          setSaved(value);
          edit(value);
          setSelected(id);
          showDetail(true);
        }
        return;
      }
      if (folderOf(owner, message) !== folder || !visible.some((m) => m.id === id)) navigate(folderOf(owner, message), id);
      else {
        setSelected(id);
        showDetail(true);
      }
      if (message.to === owner && message.phase === "done") {
        void write({ action: "read", owner, id })
          .then(reload)
          .then(reloadDesk)
          .catch(() => setError(t("mail.writeFailed")));
      }
    });
  const attach = (files: File[]) => run(async () => {
    if (!draft) return;
    const uploaded = await Promise.all(files.map(file => api.uploadJoiAttachment(file, "mail")));
    const attachments = [...(draft.attachments ?? []), ...uploaded];
    if (attachments.reduce((sum, file) => sum + file.size, 0) > MAX_MAIL_ATTACHMENT_BYTES) {
      setError(t("mail.fileLimit"));
      return;
    }
    if (active.current) edit(current => current?.id === draft.id ? { ...current, attachments } : current);
  });
  const send = () => {
    if (!draft) return;
    if (!draft.subject.trim() || !draft.body.trim() || !draft.to) return setError(t("mail.invalid"));
    if (!identities.includes(draft.to)) return setError(t("mail.invalidRecipient"));
    void run(async () => {
      await write({ ...submission(draft), action: "send" });
      edit(undefined);
      navigate("sent", draft.id);
      void reloadDesk();
      await reload();
    });
  };
  const saveDraft = () => {
    if (draft)
      void run(async () => {
        await save(draft);
        edit(undefined);
        navigate("drafts");
        await reload();
      });
  };
  const discard = () => {
    if (draft)
      void run(async () => {
        await write({ action: "discard", id: draft.id, owner });
        edit(undefined);
        showDetail(false);
        await reload();
      });
  };
  const act = (action: "open" | "hide" | "keep" | "archive" | "read" | "retry" | "resume", task?: MailTask) => {
    if (!current) return;
    const id = current.id;
    void run(async () => {
      if (action === "resume") {
        if (task) await api.retryJoiMessage(task.goalId);
        await desk.refresh();
        return;
      }
      await write(action === "archive" ? { action, id, owner, archived: !current.archived } : { action, id, owner });
      if (action === "archive") {
        showDetail(false);
        // The refreshed mailbox is actionable even while the desktop badges are still loading.
        void reloadDesk();
        await reload();
        return;
      }
      if (action === "open" && task) {
        const group = groups.find((g) => g.workbenchId === task.workbenchId);
        if (group) {
          const fresh = await reloadDesk();
          if (active.current) {
            desk.setMailSources((previous) => ({ ...previous, [task.goalId]: id }));
            desk.open(group, "goal:" + task.goalId);
            desk.setDrawer({ type: "goal" });
            const goal = fresh?.feed.goals.find((item) => item.goalId === task.goalId);
            if (goal?.questions?.some((q) => q.status === "ACTIVE") || goal?.clarification?.prompt)
              desk.setLocate({ id: "goal:" + task.goalId });
          }
          return;
        }
      }
      await Promise.all([reload(), reloadDesk()]);
    });
  };

  return {
    owner,
    box,
    letters,
    folder,
    selected,
    visible,
    current,
    detail,
    draft,
    saved,
    busy,
    error,
    identities,
    query,
    search,
    edit,
    attach,
    reload,
    chooseFolder,
    chooseOwner,
    compose,
    close,
    back,
    saveDraft,
    discard,
    send,
    select,
    act,
  };
}

export type MailboxController = ReturnType<typeof useMailbox>;

export function useMailName() {
  const { groups } = useDesk();
  return (id: string) =>
    id === JOI_MAILBOX
      ? "Joi"
      : id.startsWith("writer:")
        ? t("letters.source")
        : !id
        ? t("mail.noRecipient")
        : (groups.find((g) => g.workbenchId === id)?.name ?? t("mail.unknown"));
}

export function useMailAction() {
  const desk = useDesk();
  return async (job: MailTask, action: "keep" | "hide") => {
    const id = job.sourceIds[0];
    if (!id) return;
    try {
      await desk.api.writeMail({ action, owner: job.owner, id });
      const returnToMail = action === "hide" && desk.current?.mail?.goalId === job.goalId && desk.stillHere();
      if (returnToMail) {
        const source = job.sourceIds.find((item) => item === desk.mailSources[job.goalId]) ?? id;
        desk.setMailTarget({ owner: job.owner, id: source, previewOnly: true });
      }
      await desk.reload();
    } catch (error) {
      desk.onError(error);
    }
  };
}
