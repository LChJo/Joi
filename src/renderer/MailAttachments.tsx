import { useRef, useState, type ReactNode } from "react";
import { DownloadSimpleIcon, FileIcon, PaperclipIcon, XIcon } from "@phosphor-icons/react";
import { MAX_MAIL_ATTACHMENT_BYTES, type MailAttachment } from "../shared/mailbox";
import { t } from "./i18n";
import "./mail-content.css";

function sizeText(bytes: number) {
  if (bytes < 1024) return String(bytes) + " B";
  const mb = bytes >= 1024 * 1024;
  const value = bytes / (mb ? 1024 * 1024 : 1024);
  return String(Math.round(value * 100) / 100) + (mb ? " MB" : " KB");
}

function incoming(data: Partial<Pick<DataTransfer, "files" | "items">>) {
  if (data.files?.length) return Array.from(data.files);
  return Array.from(data.items ?? []).flatMap(item => {
    const file = item.kind === "file" && item.getAsFile();
    return file ? [file] : [];
  });
}

function FileLabel({ file }: { file: MailAttachment }) {
  return (
    <>
      <FileIcon aria-hidden />
      <span className="mail-file-name" title={file.filename}>{file.filename}</span>
      <span className="mail-file-size">{sizeText(file.size)}</span>
    </>
  );
}

export function MailEditor({
  children, files, add, remove, disabled,
}: {
  children: ReactNode;
  files: MailAttachment[];
  add: (files: File[]) => void | Promise<void>;
  remove: (index: number) => void;
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const total = files.reduce((sum, file) => sum + file.size, 0);

  async function accept(batch: File[]) {
    if (disabled || adding || !batch.length) return;
    if (batch.reduce((sum, file) => sum + file.size, total) > MAX_MAIL_ATTACHMENT_BYTES) {
      setError(t("mail.fileLimit"));
      return;
    }
    setError("");
    const pending = add(batch);
    if (pending) {
      setAdding(true);
      try {
        await pending;
      } catch {
        setError(t("mail.fileReadError"));
      } finally {
        setAdding(false);
      }
    }
  }

  return (
    <section className="mail-editor" data-dragging={over || undefined}
      onPaste={event => {
        const batch = incoming(event.clipboardData);
        if (!batch.length) return;
        event.preventDefault();
        void accept(batch);
      }}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
        setOver(!disabled);
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
      }}
      onDrop={event => {
        setOver(false);
        const batch = incoming(event.dataTransfer);
        if (!batch.length) return;
        event.preventDefault();
        void accept(batch);
      }}
    >
      {children}
      <div className="mail-file-bar">
        <input ref={input} type="file" multiple hidden disabled={disabled} aria-label={t("mail.addFiles")}
          onChange={event => {
            const batch = Array.from(event.target.files ?? []);
            event.target.value = "";
            void accept(batch);
          }}
        />
        <button type="button" className="mail-file-add" disabled={disabled || adding} onClick={() => input.current?.click()}>
          <PaperclipIcon aria-hidden />{t("mail.addFiles")}
        </button>
        <span role="status">{over ? t("mail.dropFiles") : adding ? t("mail.addProgress")
          : files.length ? sizeText(total) + " / 8 MB" : t("mail.fileHint")}</span>
      </div>
      {error && <div className="mail-file-error" role="alert">{error}</div>}
      {files.length > 0 && (
        <div className="mail-file-list">
          {files.map((file, index) => (
            <div className="mail-file-row" key={index}>
              <FileLabel file={file} />
              <button type="button" disabled={disabled} aria-label={t("mail.removeFile", { name: file.filename })}
                onClick={() => { setError(""); remove(index); }}>
                <XIcon aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function DownloadFile({ file, load }: { file: MailAttachment; load: () => Promise<Blob> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      const blob = await load();
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = file.filename;
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button type="button" className="mail-file-row" disabled={busy} aria-busy={busy}
        aria-label={t("mail.downloadFile", { name: file.filename })} onClick={() => void download()}>
        <FileLabel file={file} />
        <DownloadSimpleIcon aria-hidden />
      </button>
      {failed && <div className="mail-file-error" role="alert">{t("mail.fileDownloadError")}</div>}
    </div>
  );
}

export function MailDownloads({ files, load }: {
  files: MailAttachment[] | undefined;
  load: (index: number) => Promise<Blob>;
}) {
  if (!files?.length) return null;
  return (
    <div className="mail-file-list">
      {files.map((file, index) => <DownloadFile key={index} file={file} load={() => load(index)} />)}
    </div>
  );
}
