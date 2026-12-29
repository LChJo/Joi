import { XIcon } from "@phosphor-icons/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { matchesRaster, messageImagePath, type MessageImageSource } from "../shared/message-images";
import type { DigitalLifeApi } from "./api";
import { t } from "./i18n";
import { MessagePaths } from "./MessagePath";
import "./message-image.css";

interface Scope {
  api: DigitalLifeApi;
  workbenchId: string;
  source: MessageImageSource;
  sourceId: string;
}

const Context = createContext<Scope | null>(null);

// Parsed Markdown is shared by text. The authority for a relative image belongs to its mounted message.
export function MessageImages({ api, workbenchId, source, sourceId, children }: Scope & { children: ReactNode }) {
  const scope = useMemo(() => api.desktop && workbenchId && sourceId
    ? { api, workbenchId, source, sourceId } : null, [api, workbenchId, source, sourceId]);
  return <Context.Provider value={scope}>
    <MessagePaths api={api} workbenchId={workbenchId}>{children}</MessagePaths>
  </Context.Provider>;
}

function isEmbeddedRaster(value: string) {
  const match = /^data:(image\/[a-z]+);base64,([a-z\d+/]+={0,2})$/iu.exec(value);
  if (!match?.[1] || !match[2]) return false;
  try {
    const header = atob(match[2].slice(0, 16));
    return matchesRaster(match[1].toLowerCase(), Uint8Array.from(header, c => c.charCodeAt(0)));
  } catch {
    return false;
  }
}

function ImageViewer({ url, label, close }: { url: string; label: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
    return () => { if (typeof dialog.close === "function") dialog.close(); };
  }, []);
  return createPortal(
    <dialog ref={ref} className="message-image-viewer" aria-label={label}
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); close(); }
      }}
      onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close(); }}>
      <button type="button" aria-label={t("common.close")} onClick={close}><XIcon aria-hidden /></button>
      <img src={url} alt={label} />
    </dialog>, document.body,
  );
}

function Picture({ url, label, onError }: { url: string; label: string; onError: () => void }) {
  const [expanded, expand] = useState(false);
  return <>
    <button type="button" className="message-image" aria-haspopup="dialog" title={t("chat.open")}
      onClick={event => { event.preventDefault(); event.stopPropagation(); expand(true); }}>
      <img src={url} decoding="async" alt={label} onError={onError} />
    </button>
    {expanded && <ImageViewer url={url} label={label} close={() => expand(false)} />}
  </>;
}

function LocalImage({ scope, path, label, fallback }: { scope: Scope; path: string; label: string; fallback: ReactNode }) {
  const target = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string>();
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    const { api, workbenchId, source, sourceId } = scope;
    const read = () => {
      void api.previewMessageImage(workbenchId, { source, sourceId, path }).then(({ dataUrl }) => {
        if (!current) return;
        if (isEmbeddedRaster(dataUrl)) setUrl(dataUrl);
        else fail(true);
      }, () => { if (current) fail(true); });
    };
    let observer: IntersectionObserver | undefined;
    if (target.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => {
        if (current && entries.some(e => e.isIntersecting)) {
          observer?.disconnect();
          read();
        }
      }, { rootMargin: "240px" });
      observer.observe(target.current);
    } else read();
    return () => { current = false; observer?.disconnect(); };
  }, [scope, path, attempt]);
  return <span className="message-image-slot" ref={target}>
    {failed ? <>{fallback} <button type="button" className="message-image-retry" onClick={event => {
      event.preventDefault(); event.stopPropagation();
      setUrl(undefined); fail(false); retry(n => n + 1);
    }}>{t("desk.retry")}</button></>
      : url ? <Picture url={url} label={label} onError={() => fail(true)} />
      : <span className="message-image-loading" aria-busy="true">{label}</span>}
  </span>;
}

export function MessageImage({ src, alt, literal }: { src?: string | undefined; alt?: string | undefined; literal?: string }) {
  const scope = useContext(Context);
  const [broken, setBroken] = useState<string>();
  const title = alt?.trim() ?? "";
  const label = title || t("mobile.image");
  const fallback = literal ? <code>{literal}</code>
    : <span className="agent-remote-image">{t("home.image")}{alt ? `：${alt}` : ""}]</span>;
  if (!src) return fallback;
  if (isEmbeddedRaster(src)) return src === broken ? fallback :
    <Picture url={src} label={label} onError={() => setBroken(src)} />;
  if (!scope) return fallback;
  let path: string | undefined;
  try { path = messageImagePath(decodeURIComponent(src))?.name; }
  catch { return fallback; }
  if (!path) return fallback;
  return <LocalImage key={JSON.stringify([scope.workbenchId, scope.source, scope.sourceId, path])}
    scope={scope} path={path} label={title || path} fallback={fallback} />;
}
