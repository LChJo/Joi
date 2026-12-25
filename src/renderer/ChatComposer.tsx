import {
  ArrowUpIcon,
  PaperPlaneTiltIcon,
  ArrowsSplitIcon,
  AtIcon,
  CaretDownIcon,
  CheckIcon,
  DotsThreeIcon,
  FolderOpenIcon,
  PaperclipIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  StopCircleIcon,
  UserPlusIcon,
  UsersThreeIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState, type ClipboardEvent } from "react";
import { localGroupMember } from "../shared/desktop-chat";
import { randomUuid } from "./random-uuid";
import { starterScenes, starterRoleFor, type StarterScene } from "../shared/starter-scenes";
import { MailFace, MailTaskBar } from "./ChatMail";
import { Face, JoiArt, Team } from "./ChatIdentity";
import { MAX_MAIL_ATTACHMENT_BYTES } from "../shared/mailbox";
import { activeTask, completedTask, draftFileSize, emptyDraft, groupMembers, type Draft, type DraftUpload } from "./desktop-tasks";
import { type Desk, useDesk, useEditorDraft } from "./useDesktopChat";
import { t } from "./i18n";
import { addressedBody, questionKey, selectedAssignment, useChatSend } from "./useChatSend";
import { submitComposerOnEnter } from "./composer-keyboard";

function growing(field: HTMLTextAreaElement | null) {
  if (!field) return;
  field.style.height = "auto";
  if (field.scrollHeight) field.style.height = String(Math.min(186, field.scrollHeight)) + "px";
}

function mentionCandidates(desk: Desk, text: string) {
  if (!desk.group || desk.draft.mailTo || !/^[@＠]/u.test(text)) return;
  const match = (name: string) => addressedBody(text,name) !== undefined;
  const people = groupMembers(desk.group,desk.members).filter(person => match(person.displayName));
  const rooms = desk.draft.mention || desk.data?.legacy ? [] : desk.groups.filter(room =>
    !room.archived && room.workbenchId !== desk.group?.workbenchId && match(room.name));
  return { people, rooms };
}

function parseMention(desk: Desk, text: string): Partial<Draft> {
  const candidates = mentionCandidates(desk,text);
  if (!candidates) return { text };
  const { people, rooms } = candidates;
  if (people.length + rooms.length !== 1) return { text };
  const member = people[0], room = rooms[0];
  const name = member?.displayName ?? room?.name;
  if (!name) return { text };
  const rest = addressedBody(text,name) ?? text;
  return room ? { text: rest, mailTo: room.workbenchId, newTask: false }
    : member ? { text: rest, mention: member.partnerId } : { text };
}

function without(draft: Draft, key: "mention" | "to" | "mailTo") {
  const next = { ...draft };
  if (key === "mention") {
    delete next.mentionWork;
    delete next.mention;
  } else if (key === "mailTo") delete next.mailTo;
  else delete next.to;
  return next;
}
export function ChatComposer() {
  const desk = useDesk();
  const { current, group, update, scope, input, members, api } = desk;
  const draft = useEditorDraft(desk);
  const { send } = useChatSend();
  const candidates = mentionCandidates(desk, draft.text);
  const ambiguousRoom = !!candidates?.rooms.length && candidates.rooms.length + candidates.people.length > 1;
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = desk.sending.has(scope);
  const uploading = draft.files.some((file) => "uploading" in file && file.uploading);
  const submitDraft = () => {
    if (uploading || busy) return;
    if (ambiguousRoom) desk.setModal({ kind: "members" });
    else void send();
  };
  const mailGroup = desk.groups.find((item) => item.workbenchId === draft.mailTo && !item.archived);
  const target = desk.groups.find((item) => item.workbenchId === draft.to && !item.archived);
  const person = members.find((item) => item.partnerId === draft.mention);
  const job = person && selectedAssignment(desk, person.partnerId, draft.mentionWork);
  const destination =
    !current || draft.newTask
      ? "desk.newTask"
      : completedTask(current) || job?.status === "COMPLETED"
        ? "desk.newRound"
        : job?.status === "RUNNING"
          ? "desk.supplement"
          : "desk.leaveNote";
  const hint = !group
    ? t("desk.homeHint")
    : draft.newTask
      ? t("desk.newRoundHint")
      : !current
        ? t("desk.firstHint")
        : current.state === "paused"
          ? t("desk.holdHint", { title: current.title })
          : current.state === "wait" && !person
            ? t("desk.answerAtCard")
            : completedTask(current)
              ? t("desk.followHint", { title: current.title })
              : t("desk.addHint", { title: current.title });
  const editFiles = (transform: (files: Draft["files"]) => Draft["files"]) =>
    desk.setDrafts((previous) => {
      const value = previous[scope] ?? emptyDraft;
      return { ...previous, [scope]: { ...value, files: transform(value.files) } };
    });
  // Completion can only replace its original slot, never recreate a removed file.
  const upload = async (item: DraftUpload) => {
    try {
      const file =
        typeof item.source === "string" ? await api.importJoiAttachment(item.source) :
          await api.uploadJoiAttachment(item.source, draft.mailTo ? "mail" : undefined);
      editFiles((files) => files.map((current) => (current === item ? { ...file, key: item.key } : current)));
    } catch {
      editFiles((files) => files.map((current) => (current === item ? { ...item, uploading: false } : current)));
    }
  };
  const attach = (items: File[] | string) => {
    const batch = (typeof items === "string" ? [items] : items).map((source) => ({
      key: randomUuid(),
      source,
      uploading: true,
      filename: typeof source === "string" ? (source.split(/[\\/]/u).at(-1) ?? t("desk.attachment")) : source.name,
    }));
    if (draft.mailTo && draftFileSize([...draft.files, ...batch]) > MAX_MAIL_ATTACHMENT_BYTES) {
      desk.setError(t("mail.fileLimit"));
      return;
    }
    editFiles((files) => [...files, ...batch]);
    for (const item of batch) void upload(item);
  };
  const retryFile = (failed: DraftUpload) => {
    const retry = { ...failed, uploading: true };
    editFiles((files) => files.map((item) => (item === failed ? retry : item)));
    void upload(retry);
  };
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (files.length) {
      event.preventDefault();
      attach(files);
      return;
    }
    const path = event.clipboardData.getData("text/plain").trim().replace(/^"|"$/gu, "");
    if (api.desktop && /^(?:[a-zA-Z]:[\\/]|\\\\|\/)[^\r\n]*\.(?:bmp|gif|jpe?g|png|webp)$/iu.test(path)) {
      event.preventDefault();
      attach(path);
    }
  };
  useLayoutEffect(() => growing(input.current), [input, draft.text, scope]);
  const remove = (key: "mention" | "to" | "mailTo") => desk.setDrafts((prev) => ({ ...prev, [scope]: without(draft, key) }));
  const stop = async () => {
    if (!current?.goal) return;
    try {
      await api.cancelJoiMessage(current.goal.goalId);
      await desk.refresh();
    } catch (error) {
      desk.onError(error);
    }
  };
  const resumeId = current?.state === "paused" && !draft.newTask && desk.panel.type !== "goal" ? current.goal?.goalId : undefined;
  return (
    <footer>
      {current?.mail && <MailTaskBar job={current.mail} />}
      {resumeId && (
        <div className="connection-note">
          <small>{t("desk.paused")}</small>
          <button
            type="button"
            className="link"
            onClick={() => void api.retryJoiMessage(resumeId).then(desk.refresh).catch(desk.onError)}
          >
            {t("desk.resume")}
          </button>
        </div>
      )}
      {!desk.configured && (
        <div className="connection-note">
          <small>{t("desk.noModel")}</small>
          <button className="link" type="button" onClick={() => desk.go("connect")}>
            {t("desk.connect")}
            <CaretDownIcon />
          </button>
        </div>
      )}
      <div
        className={"desk-composer" + (draft.newTask ? " new-mode" : "")}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          attach([...event.dataTransfer.files]);
        }}
      >
        {draft.newTask && (
          <div className="send-intent">
            <ArrowsSplitIcon />
            {t("desk.newHint")}
          </div>
        )}
        {(!!draft.mailTo || !!draft.to || !!draft.mention || !!draft.files.length) && (
          <div className="attachments">
            {draft.mailTo && <>
              <button type="button" className={"pill mention-tag" + (!mailGroup ? " unavailable" : "")}
                aria-label={t("mail.cancel")} onClick={() => remove("mailTo")}>
                {mailGroup ? <><MailFace owner={draft.mailTo} size={21} />@{mailGroup.name}</> : t("desk.roomUnavailable")}
                <XIcon />
              </button>
              <small>{t("mail.mention")}</small>
            </>}
            {draft.to && !target && (
              <button type="button" className="pill unavailable" onClick={() => remove("to")}>
                {t("desk.roomUnavailable")}
                <XIcon />
              </button>
            )}
            {draft.mention && !person && (
              <button
                type="button"
                className="pill unavailable"
                aria-label={t("desk.clearUnavailable")}
                onClick={() => remove("mention")}
              >
                {t("desk.removedMember")}
                <XIcon />
              </button>
            )}
            {target && (
              <button type="button" className="pill" onClick={() => remove("to")}>
                {target.name}
                <XIcon />
              </button>
            )}
            {person && (
              <>
                <button
                  type="button"
                  className="pill mention-tag"
                  title={t("desk.clearMention")}
                  onClick={() => remove("mention")}
                >
                  <Face id={person.partnerId} size={20} />@{person.displayName}
                  <XIcon />
                </button>
                <small>{t(destination)}</small>
              </>
            )}
            {person && !!draft.files.length && !draft.newTask && current && !completedTask(current) && (
              <small>{t("desk.fileReview")}</small>
            )}
            {draft.files.map((file) => {
              const retry = "source" in file && !file.uploading;
              return (
                <span key={file.key} className={"draft-file" + (retry ? " unavailable" : "")}>
                  <button
                    type="button"
                    className="pill"
                    aria-label={t("desk.removeUpload", { name: file.filename })}
                    onClick={() => editFiles((files) => files.filter((item) => item !== file))}
                  >
                    <span>{file.filename}</span>
                    {"uploading" in file && file.uploading && <small>{t("desk.uploading")}</small>}
                    <XIcon />
                  </button>
                  {retry && (
                    <button
                      className="link"
                      type="button"
                      aria-label={t("desk.retryUpload", { name: file.filename })}
                      onClick={() => retryFile(file)}
                    >
                      {t("desk.uploadFailed")}
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        )}
        {ambiguousRoom && (
          <button type="button" className="link mail-choose" onClick={() => desk.setModal({ kind: "members" })}>
            {t("mail.choose")}
          </button>
        )}
        <textarea
          aria-label={t("desk.input")}
          id="text"
          ref={input}
          rows={1}
          value={draft.text}
          placeholder={mailGroup ? t("mail.hint",{ name: mailGroup.name }) : hint}
          onChange={(event) => update(parseMention(desk, event.target.value))}
          onPaste={paste}
          onKeyDown={(event) => submitComposerOnEnter(event, submitDraft)}
        />
        <div className="line controls">
          <button className="icon" type="button" aria-label={t("desk.attachment")} onClick={() => fileInput.current?.click()}>
            <PaperclipIcon />
          </button>
          <input
            type="file"
            hidden
            multiple
            ref={fileInput}
            onChange={(event) => {
              attach(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          {group ? (
            <>
              <button
                className="icon"
                type="button"
                aria-label={t("desk.mention")}
                onClick={() => desk.setModal({ kind: "members" })}
              >
                <AtIcon />
              </button>
              <button
                className="icon"
                type="button"
                aria-label={t("desk.options")}
                onClick={() => desk.setModal({ kind: "options" })}
              >
                <SlidersHorizontalIcon />
              </button>
              {draft.mailTo ? null : current ? (
                <div className="send-choices" role="group" aria-label={t("desk.tabs")}>
                  <button type="button" aria-pressed={!draft.newTask} onClick={() => update({ newTask: false })}>
                    {t("desk.continue")}
                  </button>
                  <button type="button" aria-pressed={!!draft.newTask} onClick={() => update({ newTask: true })}>
                    <PlusIcon />
                    {t("desk.newTask")}
                  </button>
                </div>
              ) : (
                <small className="first-task">{t("desk.firstTask")}</small>
              )}
            </>
          ) : (
            <button className="mode" type="button" onClick={() => desk.setModal({ kind: "route" })}>
              <UsersThreeIcon />
              {draft.to ? t("desk.toGroup") : draft.onlyChat ? t("desk.onlyChat") : t("desk.auto")}
              <CaretDownIcon />
            </button>
          )}
          <span className="spacer" />
          {current?.goal && activeTask(current) && !draft.newTask && !draft.mailTo && (
            <button
              className="icon stop-goal"
              type="button"
              aria-label={t("desk.stop")}
              title={t("desk.stop")}
              onClick={() => void stop()}
            >
              <StopCircleIcon />
            </button>
          )}
          <button
            className="icon send"
            type="button"
            aria-label={draft.mailTo ? t("mail.send") : t("desk.send")}
            disabled={busy || uploading}
            onClick={submitDraft}
          >
            {draft.mailTo ? <PaperPlaneTiltIcon /> : <ArrowUpIcon />}
          </button>
        </div>
      </div>
    </footer>
  );
}

export function Choices({ ids, change }: { ids: string[]; change: (ids: string[]) => void }) {
  const { members } = useDesk();
  return (
    <div className="partner-choices">
      {members
        .filter((member) => member.status === "ACTIVE" || ids.includes(member.partnerId))
        .map((member) => {
          const role = starterRoleFor(member.partnerId);
          const chosen = ids.includes(member.partnerId);
          return (
            <button
              key={member.partnerId}
              type="button"
              aria-pressed={chosen}
              onClick={() => change(chosen ? ids.filter((id) => id !== member.partnerId) : [...ids, member.partnerId])}
            >
              <Face id={member.partnerId} size={28} />
              <span>
                {member.displayName}
                <small>{role ? t(`starters.${role}.duty`) : member.description}</small>
              </span>
              {chosen && <CheckIcon />}
            </button>
          );
        })}
    </div>
  );
}

const featured = (scene: StarterScene) => ["meeting", "travel", "editorial"].includes(scene.id);

export function CreateGroup() {
  const desk = useDesk();
  const { creation, readyForCreation, setCreation, sending, busy } = desk;
  const { text, partnerIds, directory, question, route } = creation;
  const [option, setOption] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [picking, setPicking] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const local = !readyForCreation;
  const defaultId = localGroupMember(
    desk.members.filter((member) => member.status === "ACTIVE").map((member) => member.partnerId),
  );
  const fallback =
    local && !partnerIds.length && defaultId ? desk.members.find((member) => member.partnerId === defaultId) : undefined;
  const pending = sending.has("create");
  const chooseFolder = async (clear = false) => {
    if (picking || pending) return;
    setPicking(true);
    desk.setError("");
    try {
      const selected = await desk.api.chooseGroupDirectory(directory?.selectionId, clear);
      if (clear || selected) {
        if (desk.stillHere()) setCreation((old) => ({ ...old, directory: selected ?? undefined }));
        else if (selected) void desk.api.chooseGroupDirectory(selected.selectionId, true).catch(() => undefined);
      }
    } catch (reason) {
      if (desk.stillHere()) desk.onError(reason);
    } finally {
      setPicking(false);
      field.current?.focus();
    }
  };
  const applyExample = (scene: StarterScene) => {
    const ids = scene.roles.flatMap((key) => {
      const member = desk.members.find((m) => m.status === "ACTIVE" && starterRoleFor(m.partnerId) === key);
      return member ? [member.partnerId] : [];
    });
    setCreation({ ...creation, text: local ? t(`starters.${scene.id}.title`) : t(`starters.${scene.id}.example`), partnerIds: ids });
    setExpanded(false);
    field.current?.focus();
  };
  useLayoutEffect(() => growing(field.current), [text]);
  const send = async () => {
    if (!text.trim() || pending || picking) return;
    busy("create", true);
    desk.setError("");
    try {
      const result = await desk.submit("create", {
        intent: "CREATE",
        text: text.trim(),
        ...(partnerIds.length ? { partnerIds } : fallback ? { partnerIds: [fallback.partnerId] } : {}),
        ...(directory ? { directorySelectionId: directory.selectionId } : {}),
      });
      if (!result.workbenchId) return;
      setCreation((old) => (old === creation ? { text: "", partnerIds: [] } : old));
      const created = result.workbenchId;
      if (question) desk.suggestRoom((old) => ({ ...old, [questionKey(question)]: created }));
      if (!desk.stillHere()) return;
      if (question) {
        desk.go("chat");
        desk.setLocate({ id: "inputId" in question ? question.inputId : question.requestId });
      } else if (route) {
        desk.update({ to: result.workbenchId, onlyChat: false }, "home");
        desk.home();
      } else desk.open({ workbenchId: result.workbenchId, archived: false });
    } catch (reason) {
      if (desk.stillHere()) desk.onError(reason);
    } finally {
      busy("create", false);
    }
  };
  const toggle = (name: string) => setOption((current) => (current === name ? "" : name));
  const done = (
    <button
      type="button"
      className="link"
      onClick={() => {
        setOption("");
        field.current?.focus();
      }}
    >
      {t("desk.confirmOptions")}
    </button>
  );
  return (
    <section id="stream" className="new-stream">
      <div className="compose-group" data-mode={local ? "local" : "joi"} onKeyDown={(event) => {
        if (event.key === "Escape" && expanded) {
          event.stopPropagation();
          setExpanded(false);
          more.current?.focus();
        }
      }}>
        <div className="group-illustration">
          {local ? (
            <UsersThreeIcon />
          ) : (
            <>
              <Face id={partnerIds[0] ?? "scenario_starter_note"} size={38} />
              <JoiArt size={82} mood="ready" />
              {partnerIds.length !== 1 && <Face id={partnerIds[1] ?? "scenario_starter_action"} size={38} />}
            </>
          )}
        </div>
        <h1>{t(local ? "desk.localPrompt" : "desk.groupPrompt")}</h1>
        <p>{t(local ? "desk.localHint" : "desk.groupHint")}</p>
        {(question ?? route) && <small>{t("desk.awaitSend")}</small>}
        <div
          className="desk-composer"
          onKeyDown={(e) => {
            if (e.key === "Escape" && option) {
              e.stopPropagation();
              setOption("");
              field.current?.focus();
            }
          }}
        >
          <textarea
            id="text"
            ref={field}
            rows={2}
            autoFocus
            aria-label={t("desk.groupDescribe")}
            placeholder={t(local ? "desk.groupName" : "desk.groupExample")}
            value={text}
            onChange={(event) => setCreation({ ...creation, text: event.target.value })}
            onKeyDown={(event) => submitComposerOnEnter(event, () => void send())}
          />
          <div className="controls">
            {desk.api.desktop && (
              <div className={"folder-choice" + (directory ? " picked" : "")}>
                <button type="button" className="mode" disabled={picking || pending} onClick={() => void chooseFolder()}
                  title={directory ? t("desk.bindOnCreate") : t("desk.directory")}>
                  <FolderOpenIcon />
                  <span>{directory?.displayName ?? t("desk.directory")}</span>
                </button>
                {directory && <button type="button" className="icon" disabled={picking || pending}
                  aria-label={t("desk.clearDirectory")} onClick={() => void chooseFolder(true)}><XIcon /></button>}
              </div>
            )}
            <button type="button" className={"mode" + (option === "team" ? " active" : "")} onClick={() => toggle("team")}>
              {fallback ? (
                <>
                  <Face id={fallback.partnerId} size={22} />
                  {fallback.displayName}
                </>
              ) : partnerIds.length ? (
                <>
                  <Team ids={partnerIds} size={22} />
                  {t("desk.groupCount", { n: partnerIds.length })}
                </>
              ) : (
                <>
                  <UserPlusIcon />
                  {t("desk.chooseMembers")}
                </>
              )}
            </button>
            <button
              type="button"
              className="pill primary create-send"
              disabled={pending || picking || !text.trim()}
              onClick={() => void send()}
            >
              {t(pending ? "desk.busy" : "desk.create")}
              <ArrowUpIcon />
            </button>
          </div>
          {option === "team" && (
            <div className="group-options">
              <div className="line">
                <small>{t(local ? "desk.localMembers" : "desk.joiMembers")}</small>
                {done}
              </div>
              <Choices ids={partnerIds} change={(ids) => setCreation({ ...creation, partnerIds: ids })} />
            </div>
          )}
        </div>
        {!option && (
          <>
            <div className="group-ideas">
              <small>{t("desk.tryThese")}</small>
              {starterScenes.filter(featured).map((scene) => (
                <button type="button" className="link" key={scene.id} onClick={() => applyExample(scene)}>
                  <Face id={"scenario_starter_" + scene.roles[0]} size={24} />
                  {t(`starters.${scene.id}.title`)}
                </button>
              ))}
              <button ref={more} type="button" className="icon more-groups" aria-expanded={expanded}
                aria-label={t("desk.moreGroups")} title={t("desk.moreGroups")} aria-controls="more-groups"
                onClick={() => setExpanded(!expanded)}><DotsThreeIcon weight="bold" /></button>
            </div>
            {expanded && <div className="preset-groups" id="more-groups" role="group" aria-label={t("desk.moreGroups")}>
              {starterScenes.filter((scene) => !featured(scene)).map((scene) => (
                <button key={scene.id} type="button" onClick={() => applyExample(scene)}>
                  <Face id={"scenario_starter_" + scene.roles[0]} size={30} />
                  <span>{t(`starters.${scene.id}.title`)}<small>{t(`starters.${scene.id}.hint`)}</small></span>
                </button>
              ))}
            </div>}
          </>
        )}
      </div>
    </section>
  );
}
