import {
  ArchiveIcon,
  CaretUpDownIcon,
  ClockIcon,
  EnvelopeSimpleIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  PaperPlaneTiltIcon,
  TrayIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { conclusionPreview } from "../shared/desktop-chat";
import type { MailFolder, MailSignal } from "../shared/mailbox";
import { MailFace } from "./ChatMail";
import { useMailName } from "./useMailbox";
import { deskTime } from "./desktop-tasks";
import { MailboxReader, MailStatus } from "./MailboxReader";
import { SplitHandle } from "./SplitHandle";
import { useDesk, type MailTarget } from "./useDesktopChat";
import { useMailbox, type MailboxController } from "./useMailbox";
import { t } from "./i18n";
import "./mailbox.css";

interface Size {
  width: number;
  height: number;
}
type Rect = Size & { x: number; y: number };
interface Frame {
  normal?: Rect;
  maximized: boolean;
  nav?: number | undefined;
  list?: number | undefined;
}
type SetFrame = (change: (frame: Frame) => Frame) => void;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const hostSize = () => ({ width: window.innerWidth, height: window.innerHeight });

function bounds(area: Size, normal?: Rect): Rect {
  const compact = area.width <= 760;
  const width = clamp(
    normal?.width ?? (compact ? area.width - 20 : Math.round(Math.min(1240, area.width * 0.91))),
    320,
    area.width,
  );
  const height = clamp(
    normal?.height ?? (compact ? area.height - 42 : Math.round(Math.min(820, area.height * 0.86))),
    360,
    area.height,
  );
  return {
    x: clamp(normal?.x ?? Math.round((area.width - width) / 2), 0, area.width - width),
    y: clamp(normal?.y ?? Math.round((area.height - height) / 2), 0, area.height - height),
    width,
    height,
  };
}

function adjust(start: Rect, edge: string, dx: number, dy: number, area: Size) {
  if (edge === "move") return bounds(area, { ...start, x: start.x + dx, y: start.y + dy });
  let { x, y } = start;
  let right = x + start.width,
    bottom = y + start.height;
  if (edge.includes("w")) x = clamp(x + dx, 0, Math.max(0, right - 320));
  if (edge.includes("n")) y = clamp(y + dy, 0, Math.max(0, bottom - 360));
  if (edge.includes("e")) right = clamp(right + dx, x + 320, area.width);
  if (edge.includes("s")) bottom = clamp(bottom + dy, y + 360, area.height);
  return bounds(area, { x, y, width: right - x, height: bottom - y });
}

const folders = { inbox: TrayIcon, sent: PaperPlaneTiltIcon, drafts: NotePencilIcon, archived: ArchiveIcon };
const empty = {
  inbox: "mail.emptyInbox",
  sent: "mail.emptySent",
  drafts: "mail.emptyDrafts",
  archived: "mail.emptyArchived",
} as const;
function Navigation({ mail }: { mail: MailboxController }) {
  const name = useMailName();
  const { owner, letters, identities, box } = mail;
  const pending = letters.filter((m) => m.to === owner && m.phase !== "read");
  const priority: MailSignal[] = ["pending", "running", "done"];
  const signal = priority.find((phase) => pending.some((m) => m.phase === phase));
  const archived = priority.find((phase) => pending.some((m) => m.archived && m.phase === phase));
  return (
    <>
      <div className="mail-nav-top">
        <button type="button" className="pill primary" onClick={() => mail.compose()}>
          <NotePencilIcon />
          {t("mail.compose")}
        </button>
      </div>
      <div className="mail-identity">
        <MailFace owner={owner} size={32} />
        <b>{name(owner)}</b>
        {signal && <span className={"mail-dot " + signal} title={t(`mail.${signal}`)} />}
        <CaretUpDownIcon />
        <select value={owner} aria-label={t("mail.identity")} onChange={(event) => mail.chooseOwner(event.target.value)}>
          {identities.map((id) => (
            <option key={id} value={id}>
              {name(id)}
            </option>
          ))}
        </select>
      </div>
      <nav aria-label={t("mail.title")}>
        {(Object.keys(folders) as MailFolder[]).map((folder) => {
          const Icon = folders[folder];
          const count =
            folder === "inbox" ? pending.filter((m) => !m.archived).length : folder === "drafts" ? box?.drafts.length : 0;
          return (
            <button
              key={folder}
              type="button"
              className={mail.folder === folder ? "chosen" : ""}
              aria-current={mail.folder === folder ? "page" : undefined}
              onClick={() => mail.chooseFolder(folder)}
            >
              <Icon />
              <span>{t(`mail.${folder}`)}</span>
              {folder === "archived" && archived && <i className={"mail-dot " + archived} title={t(`mail.${archived}`)} />}
              {!!count && <small>{count}</small>}
            </button>
          );
        })}
      </nav>
      <div className="mail-frequency">
        <ClockIcon />
        {t("mail.check")}
      </div>
    </>
  );
}

function MailList({ mail }: { mail: MailboxController }) {
  const name = useMailName();
  const { visible, folder, query, owner } = mail;
  const Icon = folders[folder];
  return (
    <>
      <div className="mail-list-head">
        <strong>{t(`mail.${folder}`)}</strong>
        {!!visible.length && <small>{visible.length}</small>}
      </div>
      <label className="mail-find">
        <MagnifyingGlassIcon />
        <input
          id="mail-query"
          type="search"
          value={query}
          aria-label={t("mail.search")}
          placeholder={t("mail.search")}
          onChange={(event) => mail.search(event.target.value)}
        />
      </label>
      <div className="mail-rows" key={folder}>
        {visible.length ? (
          visible.map((m) => {
            const other = owner === m.from ? m.to : m.from;
            const chosen = (mail.draft?.id ?? mail.current?.id) === m.id;
            return (
              <button
                type="button"
                key={m.id}
                className={"mail-row" + (chosen ? " active" : "")}
                onClick={() => mail.select(m.id)}
                aria-current={chosen ? "true" : undefined}
              >
                {other ? <MailFace owner={other} size={34} /> : <NotePencilIcon />}
                <span>
                  <span className="mail-line">
                    <b>{"external" in m && m.external ? m.external : name(other)}</b>
                    <time dateTime={m.at}>{deskTime(m.at)}</time>
                  </span>
                  <strong>{m.subject || t("mail.untitled")}</strong>
                  {m.body !== m.subject && <span className="mail-preview">{conclusionPreview(m.body)}</span>}
                  {"phase" in m && <MailStatus letter={m} owner={owner} />}
                </span>
              </button>
            );
          })
        ) : (
          <div className="mail-empty">
            <Icon />
            {!mail.box ? t("desk.loading") : query ? t("mail.noMatch") : t(empty[folder])}
          </div>
        )}
      </div>
    </>
  );
}

function MailWindow({ target, frame, setFrame }: { target: MailTarget; frame: Frame; setFrame: SetFrame }) {
  const name = useMailName();
  const mail = useMailbox(target);
  const dialog = useRef<HTMLDialogElement>(null);
  const [area, setArea] = useState(hostSize);
  const drag = useRef<{ edge: string; start: Rect; x: number; y: number; id: number } | null>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    const resize = () => setArea(hostSize());
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      if (typeof node.close === "function") node.close();
    };
  }, []);
  const rect = frame.maximized ? { x: 0, y: 0, ...area } : bounds(area, frame.normal);
  const toggle = () => setFrame((old) => ({ ...old, maximized: !old.maximized, normal: old.normal ?? bounds(area) }));
  const start = (event: PointerEvent<HTMLElement>, edge: string) => {
    if (event.button || (event.target instanceof Element && event.target.closest("button"))) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { edge, start: rect, x: event.clientX, y: event.clientY, id: event.pointerId };
    dialog.current?.classList.add("mail-dragging");
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (d?.id !== event.pointerId) return;
    const dx = event.clientX - d.x,
      dy = event.clientY - d.y;
    if (frame.maximized) {
      if (d.edge !== "move" || Math.hypot(dx, dy) < 4) return;
      const restored = bounds(area, frame.normal);
      d.start = { ...restored, x: d.x - (d.x / d.start.width) * restored.width, y: 0 };
    }
    const normal = adjust(d.start, d.edge, dx, dy, area);
    setFrame((old) => ({ ...old, normal, maximized: false }));
  };
  const end = () => {
    drag.current = null;
    dialog.current?.classList.remove("mail-dragging");
  };
  const exit = () => (rect.width <= 742 && mail.detail ? mail.back() : mail.close());
  const toggleLabel = frame.maximized ? t("mail.restore") : t("mail.maximize");
  const navMax = Math.max(186, Math.min(320, rect.width - 680));
  const nav = clamp(frame.nav ?? 219, 186, navMax);
  const listMax = Math.max(252, Math.min(520, rect.width - (rect.width > 982 ? nav : 0) - 370));
  const list = clamp(frame.list ?? Math.round(rect.width * (rect.width > 982 ? 0.27 : 0.39)), 252, listMax);
  const panelStyle = (width: number) => ({ "--panel-width": String(width) + "px" }) as CSSProperties;
  return (
    <dialog
      id="mail-window"
      aria-labelledby="mail-caption"
      ref={dialog}
      className={frame.maximized ? "maximized" : ""}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
      onCancel={(event) => {
        event.preventDefault();
        exit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          exit();
        }
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        const b = event.currentTarget.getBoundingClientRect();
        if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom)
          mail.close();
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <div
        className="mail-caption"
        onPointerDown={(event) => start(event, "move")}
        onDoubleClick={(event) => {
          if (!(event.target instanceof Element && event.target.closest("button"))) toggle();
        }}
      >
        <EnvelopeSimpleIcon />
        <b id="mail-caption">{t("mail.title")}</b>
        <span>{name(mail.owner)}</span>
        <button type="button" className="icon mail-size" title={toggleLabel} aria-label={toggleLabel} onClick={toggle}>
          <i />
        </button>
        <button type="button" className="icon" aria-label={t("mail.close")} onClick={mail.close}>
          <XIcon />
        </button>
      </div>
      <div id="mail-desk" className={mail.detail ? "mail-detail" : ""}>
        <div id="mail-nav" style={panelStyle(nav)}>
          <Navigation mail={mail} />
          <SplitHandle
            panel="mail-nav"
            value={nav}
            min={186}
            max={navMax}
            change={(value) => setFrame((old) => ({ ...old, nav: value }))}
          />
        </div>
        <div id="mail-list" style={panelStyle(list)}>
          <MailList mail={mail} />
          <SplitHandle
            panel="mail-list"
            value={list}
            min={252}
            max={listMax}
            change={(value) => setFrame((old) => ({ ...old, list: value }))}
          />
        </div>
        <div id="mail-reader">
          <MailboxReader mail={mail} />
        </div>
      </div>
      {mail.error && (
        <div className="mail-error" role="alert">
          {mail.error}
          {!mail.draft && (
            <button type="button" className="link" onClick={() => void mail.reload()}>
              {t("mail.retry")}
            </button>
          )}
        </div>
      )}
      {["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((edge) => (
        <div key={edge} className="mail-grip" data-edge={edge} onPointerDown={(event) => start(event, edge)} />
      ))}
    </dialog>
  );
}

export function MailboxHost() {
  const { mailTarget } = useDesk();
  const [frame, setFrame] = useState<Frame>({ maximized: false });
  return mailTarget ? <MailWindow key={mailTarget.owner} target={mailTarget} frame={frame} setFrame={setFrame} /> : null;
}
