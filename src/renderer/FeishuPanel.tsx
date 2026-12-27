import { ArrowLeftIcon, ArrowRightIcon, CheckCircleIcon, PlusIcon, RobotIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { FeishuAccount, FeishuCommand, FeishuGrant } from "../shared/feishu";
import type { LetterAddress, LetterRecipient } from "../shared/letters";
import { LetterModal } from "./LetterControls";
import { BotChecks, BotOwner, FeishuRecipient, FeishuRoutes } from "./FeishuRoutes";
import { recipientName } from "./letter-format";
import { addressId, LetterError, type LetterClient, recipientFor } from "./letter-client";
import { t } from "./i18n";

const setupErrors = {
  unavailable: "letters.setupUnavailable",
  app: "letters.setupAppError",
  user: "letters.setupUserError",
  checking: "letters.setupCheckError",
  identity: "letters.setupIdentityError",
  profile: "letters.setupProfileError",
  bot: "letters.setupBotError",
  conflict: "letters.setupConflict",
} as const;

type Page =
  | { kind: "manage" }
  | { kind: "pick"; target: LetterRecipient; current: FeishuGrant | undefined; selected: string | undefined }
  | { kind: "edit"; bot: FeishuGrant; target: string }
  | { kind: "unbind" | "remove"; bot: FeishuGrant };

function BotLabel({ bot, owner }: { bot: FeishuGrant; owner: string | undefined }) {
  return (
    <span className="grant-label">
      <i>
        <RobotIcon size={20} />
      </i>
      <span>
        <strong>{bot.name}</strong>
        <BotOwner name={bot.authorizedBy ?? owner} />
      </span>
    </span>
  );
}

type Authorization = Exclude<NonNullable<FeishuAccount["connection"]>, { stage: "confirm" }>;
type Execute = (command?: FeishuCommand, next?: Page) => void;

function AuthorizationSteps({
  flow,
  target,
  addresses,
  busy,
  execute,
}: {
  flow: Authorization;
  target: LetterRecipient | undefined;
  addresses: LetterAddress[];
  busy: boolean;
  execute: Execute;
}) {
  const resumable = flow.stage === "error" && flow.resume;
  return (
    <div className="bot-authorization">
      {target && <h3>{t("letters.routeBusy", { name: recipientName(target, addresses) })}</h3>}
      {flow.stage === "error" ? (
        <>
          <p className="letter-error" role="alert">
            {t(setupErrors[flow.reason])}
          </p>
          {resumable && (
            <a href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">
              {t("letters.botManual")}
            </a>
          )}
          <div className="letter-actions">
            <button className="pill" disabled={busy} onClick={() => execute({ action: "cancel" })}>
              {t("letters.cancel")}
            </button>
            <button
              className="pill primary"
              disabled={busy}
              onClick={() => execute({ action: "request", ...(target && !resumable ? { recipient: target } : {}) })}
            >
              {t(resumable ? "letters.resumeSetup" : "letters.routeRetry")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p role="status">
            {flow.stage === "starting"
              ? t("letters.pending")
              : flow.stage === "app"
                ? t("letters.setupApp")
                : flow.stage === "user"
                  ? t("letters.setupUser")
                  : t("letters.verifying")}
          </p>
          {"url" in flow && (
            <a
              className="pill primary letter-authorize"
              href={flow.url}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              {flow.stage === "app" ? t("letters.openApp") : t("letters.openUser")} <ArrowRightIcon />
            </a>
          )}
          <div className="letter-actions">
            <button className="text-action" disabled={busy} onClick={() => execute({ action: "cancel" })}>
              {t("letters.cancelRequest")}
            </button>
            <button className="pill" disabled={busy} onClick={() => execute()}>
              {t("letters.refresh")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function FeishuPanel({
  client,
  addresses,
  close,
}: {
  client: LetterClient;
  addresses: LetterAddress[];
  close: () => void;
}) {
  const [account, setAccount] = useState<FeishuAccount>();
  const [page, show] = useState<Page>();
  const [busy, wait] = useState(true);
  const [error, fail] = useState<"stale" | "failed">();
  const flow = account?.connection;
  const pending = flow && flow.stage !== "confirm" ? flow : undefined;

  function execute(command?: FeishuCommand, next?: Page) {
    wait(true);
    fail(undefined);
    void client
      .feishu(command)
      .then((value) => {
        setAccount(value);
        show(next);
      })
      .catch((reason: unknown) => fail(reason instanceof LetterError && reason.status === 409 ? "stale" : "failed"))
      .finally(() => wait(false));
  }
  useEffect(() => {
    let stopped = false;
    void client
      .feishu()
      .then((value) => {
        if (!stopped) setAccount(value);
      })
      .catch(() => {
        if (!stopped) fail("failed");
      })
      .finally(() => {
        if (!stopped) wait(false);
      });
    return () => {
      stopped = true;
    };
  }, [client]);
  useEffect(() => {
    if (!account || busy || error || page?.kind === "remove" || page?.kind === "unbind") return;
    let stopped = false;
    const active =
      (pending !== undefined && pending.stage !== "error") ||
      account.bots.some((b) => b.status === "connecting" || !b.checks);
    if (page && !active) return;
    const timer = setTimeout(
      () => {
        void client
          .feishu()
          .then((value) => {
            if (!stopped) setAccount(value);
          })
          .catch(() => {
            if (!stopped) fail("failed");
          });
      },
      active ? 3000 : 15000,
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [account, busy, client, error, page, pending]);

  const bots = account?.bots ?? [];
  const available = bots.filter((b) => !b.recipient);
  const confirming = flow?.stage === "confirm";
  const target = page?.kind === "pick" ? page.target : confirming ? account?.setupRecipient : undefined;
  const current =
    page?.kind === "pick"
      ? page.current
      : target && bots.find((b) => b.recipient && addressId(b.recipient) === addressId(target));
  const selected = confirming
    ? bots.find((b) => b.id === flow.id)
    : page?.kind === "pick"
      ? available.find((b) => b.id === page.selected)
      : undefined;
  const canBind = target && addresses.some((a) => addressId(a) === addressId(target));

  function back() {
    fail(undefined);
    if (confirming) execute({ action: "cancel" });
    else if (page?.kind === "remove") show({ kind: "manage" });
    else if (page?.kind === "unbind") edit(page.bot);
    else show(undefined);
  }
  function edit(bot: FeishuGrant) {
    show({ kind: "edit", bot, target: bot.recipient ? addressId(bot.recipient) : "joi" });
  }
  function picker(to: LetterRecipient, original?: FeishuGrant) {
    show({ kind: "pick", target: recipientFor(addressId(to)), current: original, selected: available[0]?.id });
  }
  const authorize = !confirming && target && canBind && (
    <button
      type="button"
      disabled={busy}
      className={available.length ? "route-bind" : "pill primary"}
      onClick={() => execute({ action: "request", recipient: target })}
    >
      {!!available.length && <PlusIcon weight="bold" size={16} />}
      {t("letters.authorizeBot")}
    </button>
  );
  const cancel = (
    <button type="button" className="pill" disabled={busy} onClick={back}>
      {t(
        confirming
          ? selected?.recipient || !canBind
            ? "letters.routeReturn"
            : "letters.routeLater"
          : "letters.cancel",
      )}
    </button>
  );
  const title =
    page?.kind === "manage"
      ? t("letters.routeManage")
      : page?.kind === "remove"
        ? t("letters.routeRemove")
        : page?.kind === "unbind"
          ? t("letters.unbind")
          : page?.kind === "edit"
            ? t("letters.editBinding")
            : target
              ? t(current ? "letters.routeChange" : "letters.addBot")
              : t("letters.bind");
  return (
    <LetterModal name={title} onClose={close}>
      <div className="letter-feishu">
        {error && (
          <p className="letter-error" role="alert">
            {t(error === "stale" ? "letters.routeStale" : "letters.bindError")}{" "}
            <button className="text-action" disabled={busy} onClick={() => execute()}>
              {t("letters.refresh")}
            </button>
          </p>
        )}
        {!account && busy && <p>{t("letters.loading")}</p>}
        {account &&
          (page?.kind === "remove" || page?.kind === "unbind" ? (
            <>
              <BotLabel bot={page.bot} owner={account.identity} />
              <p>{t(page.kind === "remove" ? "letters.routeRemoveWarning" : "letters.unbindWarning")}</p>
              <div className="letter-actions">
                {cancel}
                <button
                  type="button"
                  className="pill primary"
                  disabled={busy}
                  onClick={() =>
                    execute({ action: page.kind, id: page.bot.id, expectedRecipient: page.bot.recipient ?? null })
                  }
                >
                  {t("letters.confirm")}
                </button>
              </div>
            </>
          ) : page?.kind === "manage" ? (
            <>
              <button type="button" className="text-action" onClick={back}>
                <ArrowLeftIcon />
                {t("letters.routeReturn")}
              </button>
              <p>{t("letters.routeManageHint")}</p>
              {bots.map((bot) => (
                <section key={bot.id} className="bot-grant">
                  <BotLabel bot={bot} owner={account.identity} />
                  <small>{bot.recipient ? recipientName(bot.recipient, addresses) : t("letters.routeUnused")}</small>
                  <button
                    type="button"
                    className="letter-danger"
                    disabled={busy}
                    aria-label={t("letters.routeRemoveLabel", { name: bot.name })}
                    onClick={() => show({ kind: "remove", bot })}
                  >
                    {t("letters.routeRemove")}
                  </button>
                  <BotChecks
                    bot={bot}
                    compact={bots.length > 1}
                    busy={busy}
                    retry={() => execute({ action: "retry", id: bot.id }, page)}
                  />
                </section>
              ))}
            </>
          ) : page?.kind === "edit" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                execute({
                  action: "bind",
                  id: page.bot.id,
                  recipient: recipientFor(page.target),
                  expectedRecipient: page.bot.recipient ?? null,
                });
              }}
            >
              <BotLabel bot={page.bot} owner={account.identity} />
              <label>
                {t("letters.recipient")}
                <select disabled={busy} value={page.target} onChange={(e) => show({ ...page, target: e.target.value })}>
                  {!addresses.some((a) => addressId(a) === page.target) && (
                    <option disabled value={page.target}>
                      {t("letters.unavailableGroup")}
                    </option>
                  )}
                  {addresses.map((a) => {
                    const id = addressId(a);
                    const taken = bots.some(
                      (b) => b.id !== page.bot.id && b.recipient && addressId(b.recipient) === id,
                    );
                    return (
                      <option key={id} disabled={taken} value={id}>
                        {a.name}
                        {taken && " · " + t("letters.routeInUse")}
                      </option>
                    );
                  })}
                </select>
              </label>
              <p>{t("letters.editHint")}</p>
              <BotChecks
                bot={bots.find((b) => b.id === page.bot.id) ?? page.bot}
                busy={busy}
                retry={() => execute({ action: "retry", id: page.bot.id }, page)}
              />
              <div className="letter-actions">
                <button
                  type="button"
                  className="letter-danger"
                  disabled={busy}
                  onClick={() => show({ kind: "unbind", bot: page.bot })}
                >
                  {t("letters.unbind")}
                </button>
                {cancel}
                <button
                  type="submit"
                  className="pill primary"
                  disabled={busy || !addresses.some((a) => addressId(a) === page.target)}
                >
                  {t("letters.confirmBind")}
                </button>
              </div>
            </form>
          ) : target ? (
            <div className="bot-picker">
              <div className="route-destination">
                <FeishuRecipient to={target} addresses={addresses} />
                {current && (
                  <small>
                    {t("letters.routeCurrent")} · {current.name}
                  </small>
                )}
              </div>
              {!canBind ? (
                <p role="alert">{t("letters.routeUnavailable")}</p>
              ) : selected?.recipient ? (
                <>
                  <BotLabel bot={selected} owner={account.identity} />
                  <p role="status">
                    {t("letters.routeAlready", {
                      name: recipientName(selected.recipient, addresses),
                    })}
                  </p>
                </>
              ) : (
                <>
                  {!!available.length && !confirming && <h3>{t("letters.routeChoose")}</h3>}
                  {(confirming ? (selected ? [selected] : []) : available).map((bot) => (
                    <button
                      className="bot-choice"
                      key={bot.id}
                      type="button"
                      aria-pressed={bot.id === selected?.id}
                      disabled={busy || confirming}
                      onClick={() => {
                        if (page?.kind === "pick") show({ ...page, selected: bot.id });
                      }}
                    >
                      <BotLabel bot={bot} owner={account.identity} />
                      {bot.id === selected?.id && <CheckCircleIcon weight="fill" size={21} />}
                    </button>
                  ))}
                  {selected && (
                    <BotChecks
                      key={selected.id}
                      bot={selected}
                      busy={busy}
                      retry={() => execute({ action: "retry", id: selected.id }, page)}
                    />
                  )}
                  {!confirming && (
                    <>
                      <p>{t("letters.authorizeInfo")}</p>
                      {!!available.length && authorize}
                    </>
                  )}
                  {current && <p>{t("letters.routeReplaceNotice")}</p>}
                </>
              )}
              <div className="letter-actions">
                {cancel}
                {!available.length && authorize}
                {canBind && selected && !selected.recipient && (
                  <button
                    className="pill primary"
                    disabled={busy || error === "stale"}
                    type="button"
                    onClick={() =>
                      execute({
                        action: "bind",
                        id: selected.id,
                        recipient: target,
                        expectedRecipient: null,
                        ...(current ? { replaceId: current.id } : {}),
                      })
                    }
                  >
                    {t(current ? "letters.confirmChange" : "letters.confirmBind")}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {pending && (
                <AuthorizationSteps
                  flow={pending}
                  target={account.setupRecipient}
                  addresses={addresses}
                  busy={busy}
                  execute={execute}
                />
              )}
              <FeishuRoutes
                account={account}
                addresses={addresses}
                tail={client.tail}
                busy={busy}
                pick={picker}
                manage={() => show({ kind: "manage" })}
                pending={!!pending}
                edit={edit}
                retry={(bot) => execute({ action: "retry", id: bot.id })}
              />
            </>
          ))}
      </div>
    </LetterModal>
  );
}
