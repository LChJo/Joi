import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon, EnvelopeIcon, KeyIcon, PlusIcon } from "@phosphor-icons/react";
import type { KeyCommand, LetterKey, IssuedLetterKey } from "../shared/letters";
import type { DigitalLifeApi } from "./api";
import { t, useI18n } from "./i18n";
import { CopyText } from "./LetterControls";
import "./letter-settings.css";

type Edit = { action: "create" } | { action: "rotate" | "revoke" | "webhook" | "stop"; item: LetterKey };
function Secret({ label, value }: { label: string; value: string }) {
  return (
    <div className="letter-value">
      <div>
        <small>{label}</small>
        <code>{value}</code>
      </div>
      <CopyText value={value} />
    </div>
  );
}

function CopyKey({ api, item }: { api: DigitalLifeApi; item: LetterKey }) {
  const [state, setState] = useState<"ready" | "copying" | "copied" | "missing" | "error">("ready");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("ready"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy() {
    if (!item.copyReady) {
      setState("missing");
      return;
    }
    setState("copying");
    try {
      await api.manageLetterKey({ action: "copy", id: item.id });
      setState("copied");
    } catch {
      setState("error");
    }
  }
  return (
    <>
      <button className="text-action key-copy" type="button" disabled={state === "copying"} onClick={() => void copy()}>
        {state === "copied" ? <CheckIcon /> : <CopyIcon />}
        {t(state === "copied" ? "letters.copied" : "letters.copyKey")}
      </button>
      {state === "missing" && !item.copyReady && <small role="status">{t("letters.copyMissing")}</small>}
      {state === "error" && <small role="alert">{t("letters.copyFailed")}</small>}
    </>
  );
}

export function LetterSettings({ api, url }: { api: DigitalLifeApi; url?: string | undefined }) {
  const { locale } = useI18n();
  const [keys, list] = useState<LetterKey[]>();
  const [revision, reload] = useState(0);
  const [form, edit] = useState<Edit>();
  const [openKey, toggleKey] = useState<string>();
  const [issued, show] = useState<Partial<IssuedLetterKey>>();
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [busy, wait] = useState(false);
  const [error, report] = useState(false);
  const [offline, problem] = useState(false);
  const refresh = () => reload((n) => n + 1);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    function fetchList() {
      void api
        .letterKeys()
        .then((value) => {
          if (!stopped) {
            list(value);
            problem(false);
          }
        })
        .catch(() => {
          if (!stopped) problem(true);
        })
        .finally(() => {
          if (!stopped) timer = setTimeout(fetchList, 15000);
        });
    }
    fetchList();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [api, revision]);
  function open(next?: Edit) {
    edit(next);
    show(undefined);
    report(false);
    toggleKey(undefined);
    setEndpoint(next?.action === "webhook" ? (next.item.webhook ?? "") : "");
    setName("");
  }
  function close() {
    open();
    refresh();
  }
  async function apply(command: KeyCommand) {
    wait(true);
    report(false);
    try {
      const next = await api.manageLetterKey(command);
      close();
      if (next.secret || next.signingKey) show(next);
    } catch {
      report(true);
    } finally {
      wait(false);
    }
  }
  function submit() {
    if (!form) return;
    if (form.action === "create")
      void apply({ action: "create", name: name.trim(), ...(endpoint.trim() ? { webhook: endpoint.trim() } : {}) });
    else if (form.action === "webhook") void apply({ action: "webhook", id: form.item.id, webhook: endpoint.trim() });
    else void apply({ action: form.action, id: form.item.id });
  }
  return (
    <section className="letter-settings">
      <EnvelopeIcon aria-hidden />
      <div>
        <div className="letter-title">
          <h2>{t("letters.settings")}</h2>
          {!issued && !form && (
            <div className="letter-buttons">
              <button className="button ghost" onClick={refresh}>
                {t("letters.refresh")}
              </button>
              <button className="button primary" disabled={busy} onClick={() => open({ action: "create" })}>
                <PlusIcon />
                {t("letters.create")}
              </button>
            </div>
          )}
        </div>
        <p>{t("letters.keyHint")}</p>
        {url ? (
          <>
            <div className="letter-value">
              <code>{url}</code>
              <CopyText value={url} />
            </div>
            <small>{t("letters.shareHint")}</small>
          </>
        ) : (
          <small>{t("letters.noUrl")}</small>
        )}
        {offline && (
          <p role="alert">
            {t("letters.unavailable")}{" "}
            <button className="text-action" onClick={refresh}>
              {t("letters.retry")}
            </button>
          </p>
        )}
        {issued ? (
          <div className="letter-edit">
            <strong>{t("letters.once")}</strong>
            {issued.secret && <Secret label={t("letters.key")} value={issued.secret} />}
            {issued.signingKey && <Secret label={t("letters.signing")} value={issued.signingKey} />}
            <div className="letter-buttons">
              <button className="button primary" onClick={close}>
                {t("letters.done")}
              </button>
            </div>
          </div>
        ) : form ? (
          <form
            className="letter-edit"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <strong>
              {t(`letters.${form.action}` as const)}
              {form.action !== "create" && " · " + form.item.name + " ···· " + form.item.tail}
            </strong>
            {form.action === "create" && (
              <label>
                {t("letters.name")}
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            {form.action === "create" || form.action === "webhook" ? (
              <>
                <label>
                  {t("letters.endpoint")}
                  <input type="url" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
                </label>
                <small>{form.action === "create" ? t("letters.hookHint") : t("letters.changeEndpoint")}</small>
              </>
            ) : (
              <p>{t(`letters.${form.action}Hint` as const)}</p>
            )}
            <div className="letter-buttons">
              <button type="button" className="button ghost" disabled={busy} onClick={close}>
                {t("letters.cancel")}
              </button>
              <button
                className="button primary"
                disabled={busy || (form.action === "create" && !name.trim())}
                type="submit"
              >
                {form.action === "create"
                  ? t("letters.issue")
                  : form.action === "webhook"
                    ? t("letters.save")
                    : t("letters.confirm")}
              </button>
            </div>
          </form>
        ) : (
          <>
            {keys?.length === 0 && <small>{t("letters.nothing")}</small>}
            {!!keys?.length && (
              <div className="letter-accounts">
                {keys.map((item) => (
                  <article key={item.id}>
                    <div className="letter-account">
                      <span className="key-symbol">
                        <KeyIcon />
                      </span>
                      <div className="key-name">
                        <strong>{item.name}</strong> <code>•••• {item.tail}</code>
                        <CopyKey api={api} item={item} />
                        <small>
                          {t("letters.used")} ·{" "}
                          {item.usedAt ? new Date(item.usedAt).toLocaleString(locale) : t("letters.never")}
                          {item.webhook && " · " + t("letters.configured")}
                        </small>
                      </div>
                      <span className="key-state" data-active={item.active}>
                        {item.active ? t("letters.enabled") : t("letters.disabled")}
                      </span>
                      <button
                        className="button quiet"
                        aria-expanded={openKey === item.id}
                        onClick={() => toggleKey(openKey === item.id ? undefined : item.id)}
                      >
                        {openKey === item.id ? t("letters.fold") : t("letters.manage")}
                      </button>
                    </div>
                    {openKey === item.id && (
                      <>
                        {item.webhook && <small>{item.webhook}</small>}
                        {item.failedHooks > 0 && <small>{t("letters.hookFailed", { count: item.failedHooks })}</small>}
                        <div className="letter-buttons">
                          <button className="text-action" disabled={busy} onClick={() => open({ action: "webhook", item })}>
                            {t("letters.webhook")}
                          </button>
                          {item.failedHooks > 0 && (
                            <button
                              className="text-action"
                              disabled={busy || !item.active}
                              onClick={() => void apply({ id: item.id, action: "retry" })}
                            >
                              {t("letters.retryHooks")}
                            </button>
                          )}
                          {item.webhook && (
                            <button className="text-action" disabled={busy} onClick={() => open({ action: "stop", item })}>
                              {t("letters.stop")}
                            </button>
                          )}
                          <button
                            className="text-action"
                            disabled={busy}
                            onClick={() => void apply({ id: item.id, action: item.active ? "disable" : "enable" })}
                          >
                            {item.active ? t("letters.disable") : t("letters.enable")}
                          </button>
                          <button className="text-action" disabled={busy} onClick={() => open({ action: "rotate", item })}>
                            {t("letters.rotate")}
                          </button>
                          <button
                            className="text-action danger"
                            disabled={busy}
                            onClick={() => open({ action: "revoke", item })}
                          >
                            {t("letters.revoke")}
                          </button>
                        </div>
                      </>
                    )}
                  </article>
                ))}
              </div>
            )}
          </>
        )}
        {error && <p role="alert">{t("letters.manageError")}</p>}
      </div>
    </section>
  );
}
