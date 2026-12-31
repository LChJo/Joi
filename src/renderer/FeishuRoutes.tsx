import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  CheckCircleIcon,
  DotsThreeIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SlidersHorizontalIcon,
} from "@phosphor-icons/react";
import { useEffect, useId, useState } from "react";
import { feishuBotScopes, type FeishuAccount, type FeishuGrant } from "../shared/feishu";
import type { LetterAddress, LetterRecipient } from "../shared/letters";
import { LetterFace } from "./LetterControls";
import { addressId } from "./letter-client";
import { recipientName } from "./letter-format";
import { t } from "./i18n";

const checks = [
  ["direct", "letters.botDirect", feishuBotScopes.direct],
  ["group", "letters.botGroup", feishuBotScopes.group],
  ["send", "letters.botSend", feishuBotScopes.send],
  ["cards", "letters.botCard", feishuBotScopes.cards],
  ["messages", "letters.botMessageEvent", "im.message.receive_v1"],
  ["cardEvent", "letters.botCardEvent", "card.action.trigger"],
] as const;

function botStatus(bot: FeishuGrant, needsHelp: boolean) {
  if (bot.checks?.authFailed) return t("letters.routeAuthFailed");
  if (bot.status === "error") return t("letters.routeOffline");
  if (bot.pendingRetry) return t("letters.deliveryError");
  if (bot.status === "text") return t("letters.routeText");
  if (needsHelp) return t("letters.botMissing");
  return t(`letters.${bot.status}` as const);
}

type CheckBot = (action: "retry" | "recheck", id: string) => void;

export function BotChecks({
  bot,
  checkBot,
  busy,
  compact = false,
}: {
  bot: FeishuGrant;
  checkBot: CheckBot;
  busy: boolean;
  compact?: boolean;
}) {
  const controls = useId();
  const [expanded, expand] = useState<boolean>();
  const [awaitingReturn, setAwaitingReturn] = useState(false);
  useEffect(() => {
    if (!awaitingReturn || busy) return;
    function cleanup() {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    }
    function onReturn() {
      if (document.hidden) return;
      cleanup();
      setAwaitingReturn(false);
      checkBot("recheck", bot.id);
    }
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return cleanup;
  }, [awaitingReturn, busy, checkBot, bot.id]);
  const data = bot.checks;
  const missing = checks.some(([key]) => data?.[key] === false);
  const applyUrl = data?.published && !data.authFailed && data.scopeApplyUrl;
  const missingEvent = data?.messages === false || data?.cardEvent === false;
  const needsHelp =
    !!data?.authFailed ||
    bot.status === "text" ||
    bot.status === "error" ||
    (bot.pendingRetry ?? false) ||
    data?.published === false ||
    missing;
  const open = expanded ?? (needsHelp && !compact);
  const warning = data?.authFailed
    ? t("letters.botAuthError")
    : bot.status === "error" || bot.status === "text"
      ? t(`letters.${bot.status}` as const)
      : undefined;
  const status = (
    <span className="bot-state" data-state={needsHelp ? "error" : bot.status}>
      {bot.status === "ready" && !needsHelp && <CheckCircleIcon size={14} />}
      {botStatus(bot, needsHelp)}
    </span>
  );
  if (!data && !needsHelp) return status;
  return (
    <>
      <button
        className="bot-status"
        type="button"
        aria-controls={controls}
        aria-expanded={open}
        onClick={() => expand(!open)}
        title={t("letters.botChecks")}
      >
        {status} <span className="check-label">{t("letters.botChecks")}</span>
        <CaretDownIcon size={13} />
      </button>
      <section className="bot-checks" id={controls} hidden={!open}>
        {warning && <strong className="route-warning">{warning}</strong>}
        {bot.pendingRetry && warning && <p>{t("letters.deliveryError")}</p>}
        {data?.authFailed ? (
          <p>{t("letters.botAuthHint")}</p>
        ) : data?.published === false ? (
          <p>{t("letters.botPublish")}</p>
        ) : data?.published || data?.cardEvent !== undefined ? (
          checks.map(([key, label, scope]) => (
            <div key={key}>
              <span>{t(label)}</span>
              <span data-missing={data[key] === false}>
                {t(
                  data[key] === undefined
                    ? "letters.botPending"
                    : data[key]
                      ? "letters.botGranted"
                      : "letters.botMissing",
                )}
              </span>
              {data[key] === false && <code>{scope}</code>}
            </div>
          ))
        ) : (
          <p>{t("letters.botUnknown")}</p>
        )}
        {applyUrl && (
          <>
            <p>{t("letters.botApplyHint")}</p>
            <a
              className="letter-authorize"
              href={applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                expand(true);
                setAwaitingReturn(true);
              }}
            >
              {t("letters.botApply")} <ArrowSquareOutIcon size={16} />
            </a>
          </>
        )}
        {missing && (!applyUrl || missingEvent) && !data?.authFailed && data?.published !== false && (
          <p>{t("letters.botGuide")}</p>
        )}
        <footer>
          <a href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">
            {t("letters.botFix")}
          </a>
          <button
            type="button"
            className="text-action"
            disabled={busy}
            onClick={() => {
              setAwaitingReturn(false);
              checkBot("retry", bot.id);
            }}
          >
            {t("letters.recheck")}
          </button>
        </footer>
      </section>
    </>
  );
}

export function FeishuRecipient({ to, addresses }: { to: LetterRecipient; addresses: LetterAddress[] }) {
  const name = recipientName(to, addresses);
  return (
    <span className="route-recipient" title={name}>
      <LetterFace to={to} addresses={addresses} size={34} />
      <strong>{name}</strong>
    </span>
  );
}

export function BotOwner({ name }: { name: string | undefined }) {
  return name ? (
    <small className="bot-owner" title={t("letters.routeOwner") + " · " + name}>
      <span>{t("letters.routeOwner")}</span> <b>{name}</b>
    </small>
  ) : null;
}

interface RoutesProps {
  account: FeishuAccount;
  addresses: LetterAddress[];
  busy: boolean;
  pending: boolean;
  tail: string;
  pick: (to: LetterRecipient, current?: FeishuGrant) => void;
  edit: (bot: FeishuGrant) => void;
  checkBot: CheckBot;
  manage: () => void;
}

export function FeishuRoutes({ account, addresses, busy, pending, tail, pick, edit, checkBot, manage }: RoutesProps) {
  const [query, search] = useState("");
  const byId = new Map(addresses.map((a) => [addressId(a), a]));
  const bound = new Map<string, FeishuGrant>();
  const destinations = new Map<string, LetterRecipient>();
  // Keep unavailable recipients reachable for editing, even after an address leaves the directory.
  for (const to of addresses) if (to.kind === "joi") destinations.set(addressId(to), to);
  for (const bot of account.bots) {
    if (!bot.recipient) continue;
    const id = addressId(bot.recipient);
    bound.set(id, bot);
    destinations.set(id, bot.recipient);
  }
  for (const to of addresses) if (!pending || bound.has(addressId(to))) destinations.set(addressId(to), to);
  const term = query.trim().toLocaleLowerCase();
  const rows = [...destinations].filter(([id, to]) => {
    if (pending) return bound.has(id);
    const bot = bound.get(id);
    return (
      !term ||
      [byId.get(id)?.name ?? recipientName(to, []), bot?.name, bot?.authorizedBy ?? account.identity].some((label) =>
        label?.toLocaleLowerCase().includes(term),
      )
    );
  });
  const available = account.bots.length - bound.size;
  if (pending && !bound.size) return null;
  return (
    <section className="bot-routes">
      {pending ? (
        <h3>{t("letters.routeKeep")}</h3>
      ) : (
        <>
          <p className="route-intro">{t("letters.routeHint")}</p>
          <div className="route-tools">
            <label className="find">
              <MagnifyingGlassIcon size={17} />
              <input
                type="search"
                aria-label={t("letters.routeSearch")}
                placeholder={t("letters.routeSearch")}
                value={query}
                onChange={(event) => search(event.target.value)}
              />
            </label>
            {account.bots.length > 0 && (
              <button type="button" disabled={busy} className="text-action" onClick={manage}>
                <SlidersHorizontalIcon size={17} />
                {t("letters.routeManage")}
              </button>
            )}
          </div>
        </>
      )}
      <div className="route-labels" aria-hidden="true">
        <span>{t("letters.routeRecipient")}</span>
        <span>{t("letters.bot")}</span>
        <span>{t("letters.routeStatus")}</span>
      </div>
      <div className="route-list">
        {rows.length === 0 && <p role="status">{t("letters.routeEmpty")}</p>}
        {rows.map(([id, to]) => {
          const bot = bound.get(id);
          const entry = byId.get(id);
          const name = entry?.name ?? recipientName(to, []);
          const invalid = bot?.recipientUnavailable === true || !entry;
          return (
            <section className="bot-route" data-bound={!!bot} key={id} aria-label={name}>
              <FeishuRecipient to={to} addresses={entry ? [entry] : []} />
              {bot ? (
                <div className="route-bot">
                  <strong title={bot.name}>{bot.name}</strong>
                  <BotOwner name={bot.authorizedBy ?? account.identity} />
                </div>
              ) : (
                <small className="route-empty">{t("letters.routeUnused")}</small>
              )}
              {!pending && (
                <div className="route-actions">
                  {!invalid && (
                    <button
                      type="button"
                      className="route-bind"
                      disabled={busy}
                      aria-label={t(bot ? "letters.routeSwap" : "letters.routeBind", { name })}
                      onClick={() => pick(to, bot)}
                    >
                      {!bot && <PlusIcon size={15} weight="bold" />}
                      {t(bot ? "letters.routeSwitch" : "letters.addBot")}
                    </button>
                  )}
                  {bot && (
                    <button
                      type="button"
                      className="icon"
                      disabled={busy}
                      aria-label={t("letters.edit")}
                      title={t("letters.edit")}
                      onClick={() => edit(bot)}
                    >
                      <DotsThreeIcon size={21} weight="bold" />
                    </button>
                  )}
                </div>
              )}
              {bot && (
                <BotChecks
                  key={bot.id}
                  bot={bot}
                  compact={bound.size > 1}
                  busy={busy || pending}
                  checkBot={checkBot}
                />
              )}
              {invalid && <small className="route-warning">{t("letters.botRecipient")}</small>}
            </section>
          );
        })}
      </div>
      {!pending && (
        <footer className="route-foot">
          <small>
            {t("letters.key")} ···· {tail}
            {available > 0 && " · " + t("letters.routeAvailable", { count: available })}
          </small>
          <small>{t("letters.routeRule")}</small>
        </footer>
      )}
    </section>
  );
}
