import { ArrowRightIcon, ChatsCircleIcon, PlusIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { FeishuAccount, FeishuCommand, FeishuGrant } from "../shared/feishu";
import type { LetterAddress } from "../shared/letters";
import { LetterFace, LetterModal } from "./LetterControls";
import { recipientName } from "./letter-format";
import { addressId, type LetterClient, recipientFor } from "./letter-client";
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

const checks = [
  ["direct", "letters.botDirect", "im:message.p2p_msg:readonly"],
  ["group", "letters.botGroup", "im:message.group_at_msg:readonly"],
  ["send", "letters.botSend", "im:message:send_as_bot"],
  ["cards", "letters.botCard", "im:message:readonly"],
  ["messages", "letters.botMessageEvent", "im.message.receive_v1"],
  ["cardEvent", "letters.botCardEvent", "card.action.trigger"],
] as const;

function BotChecks({ bot, retry, busy }: { bot: FeishuGrant; retry: () => void; busy: boolean }) {
  const data = bot.checks;
  const needsHelp =
    bot.status === "text" ||
    bot.status === "error" ||
    (bot.pendingRetry ?? false) ||
    data?.published === false ||
    checks.some(([key]) => data?.[key] === false);
  if (!data && !needsHelp) return null;
  return (
    <details className="bot-checks" open={needsHelp}>
      <summary>{t("letters.botChecks")}</summary>
      {data?.published ? (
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
        <p>{t(data?.published === false ? "letters.botPublish" : "letters.botUnknown")}</p>
      )}
      {needsHelp && <p>{t("letters.botGuide")}</p>}
      <footer>
        <a href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">
          {t("letters.botFix")}
        </a>
        <button type="button" className="text-action" disabled={busy} onClick={retry}>
          {t("letters.recheck")}
        </button>
      </footer>
    </details>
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
  const [account, set] = useState<FeishuAccount>();
  const [edit, select] = useState<FeishuGrant>();
  const [target, choose] = useState("joi");
  const [busy, wait] = useState(true);
  const [error, fail] = useState(false);
  const [confirm, ask] = useState<
    Extract<FeishuCommand, { action: "unbind" }> | { action: "disconnect" | "replace" }
  >();
  const flow = account?.connection;
  const resume = flow?.stage === "error" && flow.resume;
  const authorizing = flow && flow.stage !== "error";
  const linked = account?.bots.filter((b) => b.recipient) ?? [];
  const available = account?.bots.filter((b) => !b.recipient) ?? [];

  function execute(command?: FeishuCommand) {
    wait(true);
    fail(false);
    void client
      .feishu(command)
      .then((value) => {
        set(value);
        select(undefined);
        ask(undefined);
      })
      .catch(() => fail(true))
      .finally(() => wait(false));
  }
  useEffect(() => {
    let stopped = false;
    void client
      .feishu()
      .then((value) => {
        if (!stopped) set(value);
      })
      .catch(() => {
        if (!stopped) fail(true);
      })
      .finally(() => {
        if (!stopped) wait(false);
      });
    return () => {
      stopped = true;
    };
  }, [client]);
  useEffect(() => {
    if (!account || edit || confirm || busy || error) return;
    let stopped = false;
    const timer = setTimeout(
      () => {
        void client
          .feishu()
          .then((value) => {
            if (!stopped) set(value);
          })
          .catch(() => {
            if (!stopped) fail(true);
          });
      },
      (account.connection && account.connection.stage !== "error") ||
        account.bots.some((b) => b.status === "connecting" || !b.checks)
        ? 3000
        : 15000,
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [account, client, confirm, edit, busy, error]);
  function editing(bot: FeishuGrant) {
    select(bot);
    choose(bot.recipient ? addressId(bot.recipient) : "joi");
    fail(false);
  }
  return (
    <LetterModal name={t("letters.bind")} onClose={close}>
      <div className="letter-feishu">
        {error && (
          <p className="letter-error" role="alert">
            {t("letters.bindError")}{" "}
            <button className="text-action" disabled={busy} onClick={() => execute()}>
              {t("letters.refresh")}
            </button>
          </p>
        )}
        {!account && busy && <p>{t("letters.loading")}</p>}
        {account && (
          <>
            <div className="identity-row">
              <div className="grow">
                <small>
                  {t("letters.key")} ···· {client.tail}
                </small>
                <strong>{account.identity ?? t("letters.noIdentity")}</strong>
              </div>
              {account.identity && !authorizing && !edit && !confirm && (
                <button className="text-action" disabled={busy} onClick={() => ask({ action: "replace" })}>
                  {t("letters.change")}
                </button>
              )}
            </div>
            {confirm ? (
              <>
                <p>
                  {confirm.action === "disconnect"
                    ? t("letters.disconnectWarning")
                    : confirm.action === "replace"
                      ? t("letters.replaceWarning")
                      : t("letters.unbindWarning")}
                </p>
                <div className="letter-actions">
                  <button className="pill" disabled={busy} onClick={() => ask(undefined)}>
                    {t("letters.cancel")}
                  </button>
                  <button className="pill primary" disabled={busy} onClick={() => execute(confirm)}>
                    {t("letters.confirm")}
                  </button>
                </div>
              </>
            ) : edit ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  execute({ action: "bind", id: edit.id, recipient: recipientFor(target) });
                }}
              >
                <label>
                  {t("letters.bot")}
                  <select
                    disabled={!!edit.recipient || busy}
                    value={edit.id}
                    onChange={(e) => {
                      const value = available.find((b) => b.id === e.target.value);
                      if (value) editing(value);
                    }}
                  >
                    {(edit.recipient ? [edit] : available).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("letters.recipient")}
                  <select disabled={busy} value={target} onChange={(e) => choose(e.target.value)}>
                    {!addresses.some((a) => addressId(a) === target) && (
                      <option disabled value={target}>
                        {t("letters.unavailableGroup")}
                      </option>
                    )}
                    {addresses.map((a) => (
                      <option key={addressId(a)} value={addressId(a)}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                {!edit.recipient && (
                  <BotChecks bot={edit} busy={busy} retry={() => execute({ action: "retry", id: edit.id })} />
                )}
                {edit.recipient && <p>{t("letters.editHint")}</p>}
                <div className="letter-actions">
                  {edit.recipient && (
                    <button
                      type="button"
                      className="letter-danger"
                      disabled={busy}
                      onClick={() => ask({ action: "unbind", id: edit.id })}
                    >
                      {t("letters.unbind")}
                    </button>
                  )}
                  <button type="button" className="pill" disabled={busy} onClick={() => select(undefined)}>
                    {t("letters.cancel")}
                  </button>
                  <button
                    type="submit"
                    className="pill primary"
                    disabled={busy || !addresses.some((a) => addressId(a) === target)}
                  >
                    {t("letters.confirmBind")}
                  </button>
                </div>
              </form>
            ) : (
              <>
                {flow?.stage === "error" && (
                  <p className="letter-error" role="alert">
                    {t(setupErrors[flow.reason])}
                  </p>
                )}
                {resume ? (
                  <div className="letter-actions">
                    <a href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">
                      {t("letters.botManual")}
                    </a>
                    <button className="text-action" disabled={busy} onClick={() => execute({ action: "cancel" })}>
                      {t("letters.cancel")}
                    </button>
                    <button className="pill primary" disabled={busy} onClick={() => execute({ action: "request" })}>
                      {t("letters.resumeSetup")}
                    </button>
                  </div>
                ) : authorizing ? (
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
                ) : (
                  !account.identity && (
                    <>
                      <p>{t("letters.authHint")}</p>
                      <button className="pill primary" disabled={busy} onClick={() => execute({ action: "request" })}>
                        {t("letters.connect")}
                      </button>
                    </>
                  )
                )}
                {account.identity && !authorizing && (
                  <>
                    <div className="bot-heading">
                      <strong>{t("letters.bots")}</strong>
                      {!!available.length && (
                        <button
                          className="text-action"
                          disabled={busy}
                          onClick={() => {
                            if (available[0]) editing(available[0]);
                          }}
                        >
                          <PlusIcon />
                          {t("letters.addBot")}
                        </button>
                      )}
                    </div>
                    {available.map(
                      (bot) =>
                        bot.checks && (
                          <div key={bot.id}>
                            <strong>{bot.name}</strong>
                            <BotChecks bot={bot} busy={busy} retry={() => execute({ action: "retry", id: bot.id })} />
                          </div>
                        ),
                    )}
                    {!linked.length && !available.length && <p>{t("letters.noBot")}</p>}
                    {linked.map(
                      (b) =>
                        b.recipient && (
                          <div key={b.id} className="bot-line">
                            <span className="bot-name">
                              <i>
                                <ChatsCircleIcon />
                              </i>
                              {b.name}
                            </span>
                            <ArrowRightIcon />
                            <span className="bot-name">
                              <LetterFace addresses={addresses} to={b.recipient} size={30} />
                              {recipientName(b.recipient, addresses)}
                            </span>
                            <button className="text-action" disabled={busy} onClick={() => editing(b)}>
                              {t("letters.edit")}
                            </button>
                            <small data-state={b.status}>
                              {t(`letters.${b.status}` as const)}
                              {b.pendingRetry && " · " + t("letters.deliveryError")}
                            </small>
                            {b.recipientUnavailable && <small data-state="error">{t("letters.botRecipient")}</small>}
                            <BotChecks bot={b} busy={busy} retry={() => execute({ action: "retry", id: b.id })} />
                          </div>
                        ),
                    )}
                    {account.managed && !resume && (
                      <button className="text-action" disabled={busy} onClick={() => execute({ action: "request" })}>
                        <PlusIcon />
                        {t("letters.newBot")}
                      </button>
                    )}
                    <p>{t("letters.botHint")}</p>
                    <button className="letter-danger" disabled={busy} onClick={() => ask({ action: "disconnect" })}>
                      {t("letters.disconnect")}
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </LetterModal>
  );
}
