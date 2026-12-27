import { FileTextIcon, PaperclipIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { CONVERSATION_TITLE_MAX_LENGTH } from "../shared/conversations";
import type { ChatGroup, GroupProfileChange } from "../shared/desktop-chat";
import type { JoiAttachmentDto } from "../shared/joi";
import { ApiError } from "./api";
import { groupPurpose } from "./desktop-tasks";
import { t } from "./i18n";
import { useDesk } from "./useDesktopChat";

export function GroupFiles({ files, actions }: {
  files: JoiAttachmentDto[];
  actions?: { disabled: boolean; replace(id: string): void; remove(id: string): void };
}) {
  return <ul className="group-file-list">
    {files.map(({ attachmentId, filename }) => <li key={attachmentId}>
      <FileTextIcon aria-hidden />
      <span title={filename}>{filename}</span>
      {actions && <>
        <button type="button" disabled={actions.disabled} aria-label={t("desk.groupFileReplace", { name: filename })}
          onClick={() => actions.replace(attachmentId)}>{t("desk.groupFileUpdate")}</button>
        <button type="button" disabled={actions.disabled} aria-label={t("desk.groupFileDelete", { name: filename })}
          onClick={() => actions.remove(attachmentId)}>{t("desk.delete")}</button>
      </>}
    </li>)}
  </ul>;
}

export function GroupProfileEditor({ group, busy, onCancel, onSave }: {
  group: ChatGroup; busy: boolean; onCancel: () => void; onSave: (name: string, profile: GroupProfileChange) => Promise<void>;
}) {
  const { api } = useDesk();
  const [name, setName] = useState(group.fullName ?? group.name);
  const [scope, setScope] = useState(() => groupPurpose(group));
  const [files, setFiles] = useState(group.profileAttachments ?? []);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const replaceId = useRef<string | undefined>(undefined);
  const invalid = !name.trim() || name.trim().length > CONVERSATION_TITLE_MAX_LENGTH;
  const tooLong = scope.trim().length > 1_000;
  const pending = busy || uploading;

  function choose(id?: string) {
    const input = picker.current;
    if (!input) return;
    replaceId.current = id;
    input.multiple = !id;
    input.value = "";
    input.click();
  }
  async function upload(selected: File[], id?: string) {
    setUploading(true);
    setError("");
    const results = await Promise.allSettled(selected.map(file => api.uploadJoiAttachment(file, "profile")));
    const added = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const first = added[0];
    if (first) setFiles(current => id ? current.map(file => file.attachmentId === id ? first : file) : [...current, ...added]);
    const failed = results.find(result => result.status === "rejected");
    if (failed) {
      const err: unknown = failed.reason;
      setError(err instanceof ApiError && err.code === "group_attachment_invalid" ? t("desk.groupFileInvalid") : t("desk.groupUploadFailed"));
    }
    setUploading(false);
  }

  return <form id="edit-title" className="group-editor" onSubmit={event => {
    event.preventDefault();
    if (pending || invalid || tooLong) return;
    const profile: GroupProfileChange = {};
    if (scope.trim() !== groupPurpose(group)) profile.scopeSummary = scope.trim();
    if (files !== group.profileAttachments && (files.length || group.profileAttachments?.length))
      profile.profileAttachmentIds = files.map(file => file.attachmentId);
    void onSave(name.trim(), profile);
  }}>
    <label>{t("desk.groupName")}
      <input name="title" required data-focus aria-invalid={invalid} value={name}
        onChange={event => setName(event.target.value)} onFocus={event => event.currentTarget.select()} />
    </label>
    {invalid && <p role="alert">{t("desk.invalidTitle")}</p>}
    <label>{t("desk.info")}
      <textarea rows={5} name="scope" placeholder={t("desk.groupProfileHint")} value={scope} aria-invalid={tooLong}
        onChange={event => setScope(event.target.value)} />
    </label>
    {tooLong && <p role="alert">{t("desk.groupScopeLong")}</p>}
    <section className="group-files" aria-busy={uploading}>
      <div className="line">
        <h3 className="grow">{t("chat.attachments")}</h3>
        <button type="button" className="pill" disabled={pending} onClick={() => choose()}>
          <PaperclipIcon />{t(uploading ? "desk.uploading" : "desk.attachment")}
        </button>
      </div>
      <input hidden ref={picker} type="file" multiple
        accept="text/*,.txt,.md,.markdown,.csv,.log,.json,.yaml,.yml,.xml,.toml,.ini,.jsonl,.ts,.tsx,.js,.py,.sql"
        onChange={event => void upload(Array.from(event.target.files ?? []), replaceId.current)} />
      <small>{t("desk.groupFilesHint")}</small>
      <GroupFiles files={files} actions={{ disabled: pending, replace: choose, remove: id => {
        setError("");
        setFiles(current => current.filter(file => file.attachmentId !== id));
      } }} />
      {error && <p role="alert">{error}</p>}
    </section>
    <div className="actions">
      <button type="button" className="pill" onClick={onCancel}>{t("desk.cancel")}</button>
      <button type="submit" className="pill primary" disabled={pending || invalid || tooLong}>{t("desk.save")}</button>
    </div>
  </form>;
}
