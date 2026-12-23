import { ArrowUpRightIcon, FileTextIcon, FolderOpenIcon } from "@phosphor-icons/react";
import { artifactGroupLabel } from "../shared/artifact-presentation";
import type { WorkbenchArtifactDto } from "../shared/joi";
import { t } from "./i18n";

interface ArtifactRowProps {
  file: WorkbenchArtifactDto;
  desktop: boolean;
  onOpen: (id: string, mode: "OPEN" | "REVEAL" | "OPEN_FOLDER") => Promise<void>;
}

export function FileRowLabel({ name, folder, title = name }: { name: string; folder?: boolean; title?: string }) {
  return (
    <>
      {folder ? <FolderOpenIcon aria-hidden /> : <FileTextIcon aria-hidden />}
      <span className="result-file-name" dir="rtl">
        <bdi dir="auto" title={title}>{name}</bdi>
      </span>
    </>
  );
}

/** Folder groups use the representative file's id to open its parent directory. */
export function ArtifactRow({ file, desktop, onOpen }: ArtifactRowProps) {
  const grouped = file.fileCount !== undefined;
  const folder = grouped || file.kind === "DIRECTORY";
  const label = grouped ? artifactGroupLabel(file.directory, t("catalog.workspaceRoot")) : file.name;
  const id = desktop ? file.artifactId : undefined;
  const detail = grouped ? t("home.artifactCount", { count: String(file.fileCount) })
    : folder ? t(id ? "home.openFolder" : "home.folder") : file.mimeType + " · " + String(file.size) + " B";
  const contents = (
    <>
      <FileRowLabel folder={folder} name={label} title={folder ? label : label + "\n" + detail} />
      {folder && <small>{detail}</small>}
    </>
  );
  if (!id) return <span className="result-file">{contents}</span>;
  return (
    <button
      type="button"
      className="result-file"
      aria-label={t("home.openArtifactValue", { p0: label })}
      aria-description={detail}
      title={t("home.clickToOpenRightClickToRevealInFolder")}
      onClick={() => void onOpen(id, grouped ? "OPEN_FOLDER" : "OPEN")}
      onContextMenu={event => {
        event.preventDefault();
        void onOpen(id, grouped ? "OPEN_FOLDER" : "REVEAL");
      }}
    >
      {contents}
      <ArrowUpRightIcon aria-hidden />
    </button>
  );
}
