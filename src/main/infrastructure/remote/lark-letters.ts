import { createHash, randomUUID } from "node:crypto";
import type {
  BotProfile,
  BotConnection,
  BoundBot,
  FeishuDelivery,
  FeishuTransport,
} from "../../application/ports/feishu.js";
import { feishuBotScopes, type FeishuCapabilities } from "../../../shared/feishu.js";
import { DomainError } from "../../domain/errors.js";
import { markdownPages, textPages } from "./lark-message-pages.js";
import { forwardedText } from "./lark-forward.js";
import { managedProfile } from "./lark-process.js";

export interface CliRunner {
  detach?(profile: string): Promise<void>;
  interact(args: string[], signal: AbortSignal, line: (text: string) => void): Promise<void>;
  run(args: string[], input?: string, signal?: AbortSignal): Promise<unknown>;
  listen(
    args: string[],
    handlers: { ready: () => void; event: (value: unknown) => void; exit: () => void },
  ): () => void;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
function string(value: unknown) {
  return typeof value === "string" ? value : "";
}
function result(value: unknown) {
  const data = record(value);
  if (data.ok === false || (typeof data.code === "number" && data.code !== 0)) throw new Error("lark_request_rejected");
  return record(data.data ?? data);
}
const invalid = () =>
  new DomainError("letter_profile_missing", "Check the approved lark-cli profile and bot permissions.");
const commands = (profile: string, args: string[]) => ["--profile", profile, ...args, "--as", "bot"];
const messageEvent = "im.message.receive_v1";
const cardEvent = "card.action.trigger";
const botScopeKeys = Object.keys(feishuBotScopes) as (keyof typeof feishuBotScopes)[];
const appId = /^cli_[\w-]+$/u;

function checkTenantScopes(scopes: unknown[], checks: FeishuCapabilities) {
  const grants = new Set<string>();
  const unknown = new Set<string>();
  for (const item of scopes) {
    const { scope, token_types: types } = record(item);
    if (typeof scope !== "string" || !scope.trim()) return;
    if (!Array.isArray(types) || !types.length || types.some((type) => typeof type !== "string" || !type.trim()))
      unknown.add(scope);
    else if (types.includes("tenant")) grants.add(scope);
  }
  // Wider existing grants satisfy the checks, but only the narrowest scope is offered for application.
  const alternatives = {
    direct: [],
    group: ["im:message.group_at_msg", "im:message.group_msg"],
    send: ["im:message"],
    cards: [],
  };
  for (const key of botScopeKeys) {
    const options = [feishuBotScopes[key], ...alternatives[key]];
    if (options.some((name) => grants.has(name))) checks[key] = true;
    else if (!options.some((name) => unknown.has(name))) checks[key] = false;
  }
}

const messagesPath = "/open-apis/im/v1/messages";
const uuidWindowMs = 60 * 60 * 1000;
const messagePath = (id: string) => {
  if (!/^om_[\w-]+$/u.test(id)) throw new Error("lark_message_invalid");
  return messagesPath + "/" + id;
};
const labels = {
  queued: "已送达",
  processing: "处理中",
  waiting: "等待处理",
  replied: "已回信",
  failed: "未完成",
  empty: "请补充内容",
  unavailable: "收件群不可用",
};
const plain = (content: string) => ({ tag: "plain_text", content });
const detail = (text: string) => ({ tag: "div", text: plain(text) });
const markdown = (content: string) => ({ tag: "markdown", content });

function deliveryText(item: FeishuDelivery) {
  switch (item.state) {
    case "unavailable":
      return "收件群已不可用，消息未投递。请联系设备主人更新绑定后重新发送。";
    case "empty":
      return "请补充消息内容后重新发送。";
    case "replied":
      return item.reply?.trim() ? item.reply : "回信暂无正文。";
    case "failed":
      return item.reply?.trim() ? item.reply : labels.failed;
    default:
      return labels[item.state];
  }
}

function card(item: FeishuDelivery) {
  const done = item.state === "replied";
  const button = (text: string, action: string, page?: number) => ({
    tag: "button",
    text: plain(text),
    ...(action === "hide" ? { type: "default" } : { type: "primary_filled", width: "fill" }),
    behaviors: [{ type: "callback", value: { action, nonce: item.nonce, ...(page !== undefined ? { page } : {}) } }],
  });
  const elements: unknown[] = [];
  if (item.state === "failed") elements.push(detail("未能完成本次处理，请联系设备主人。"));
  if (item.state === "processing" || item.state === "waiting") {
    elements.push(detail(item.handler ? "由" + item.handler + "处理，Joi 回信" : "收件人 · " + item.recipient));
  }
  const footer = done
    ? button(item.expanded ? "收起回信" : "查看回信", item.expanded ? "hide" : "show")
    : button("刷新状态", "refresh");
  const encode = () =>
    JSON.stringify({
      schema: "2.0",
      config: { update_multi: true, width_mode: "default" },
      header: done
        ? undefined
        : { template: item.state === "failed" ? "red" : "blue", title: plain(labels[item.state]) },
      body: { elements: item.state === "failed" ? elements : [...elements, footer] },
    });
  if (done && item.expanded) {
    const reply = deliveryText(item);
    const nav = [
      detail("999999999 / 999999999"),
      button("上一页", "page", 999999999),
      button("下一页", "page", 999999999),
      markdown(""),
    ];
    const room = 30000 - Buffer.byteLength(encode()) - Buffer.byteLength(JSON.stringify(nav));
    const pieces = markdownPages(reply, room);
    const index = Math.min(item.page ?? 0, pieces.length - 1);
    elements.push(markdown(pieces[index] ?? ""));
    if (pieces.length > 1) {
      elements.push(detail(String(index + 1) + " / " + String(pieces.length)));
      if (index > 0) elements.push(button("上一页", "page", index - 1));
      if (index + 1 < pieces.length) elements.push(button("下一页", "page", index + 1));
    }
  }
  return encode();
}

function authorizationLink(stage: "app" | "user", line: string) {
  try {
    let url: URL;
    if (stage === "app") {
      const link = /https:\/\/open\.feishu\.cn\/page\/cli\?[^\s]+/u.exec(line)?.[0];
      if (!link) return;
      url = new URL(link);
      if (!url.searchParams.get("user_code")) return;
    } else {
      const data = record(JSON.parse(line) as unknown);
      if (data.event !== "device_authorization") return;
      url = new URL(string(data.verification_uri_complete));
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !["open.feishu.cn", "accounts.feishu.cn", "open.larksuite.com", "accounts.larksuite.com"].includes(url.hostname)
    )
      return;
    if (["access_token", "refresh_token", "device_code", "app_secret"].some((field) => url.searchParams.has(field)))
      return;
    return url.href;
  } catch {
    return;
  }
}

export class LarkLetters implements FeishuTransport {
  constructor(
    private readonly runner: CliRunner,
    private readonly profileUse?: (app: string, profile: string) => "profile" | "app" | "unused",
  ) {}

  async authorize(
    signal: AbortSignal,
    progress: Parameters<FeishuTransport["authorize"]>[1],
    setup?: Parameters<FeishuTransport["authorize"]>[2],
  ) {
    const profile = setup?.profile ?? "joi_web_" + randomUUID().replaceAll("-", "");
    if (!managedProfile(profile)) throw invalid();
    let retained = !!setup?.profile;
    try {
      for (const stage of ["app", "user"] as const) {
        signal.throwIfAborted();
        if (stage === "app" && retained) continue;
        const args =
          stage === "app"
            ? ["config", "init", "--new", "--brand", "feishu", "--name", profile]
            : ["--profile", profile, "auth", "login", "--recommend", "--scope", "contact:user.base:readonly", "--json"];
        const step = { shown: false };
        const receive = (line: string) => {
          if (step.shown) return;
          const url = authorizationLink(stage, line);
          if (url) {
            step.shown = true;
            progress({ stage, url });
          }
        };
        try {
          await this.runner.interact(args, signal, receive);
        } catch (error) {
          // A presented device flow belongs to the user. Do not retry a refusal or an expired link.
          if (stage !== "user" || step.shown || signal.aborted) throw error;
          await this.runner.interact(
            args.filter((arg) => arg !== "--recommend"),
            signal,
            receive,
          );
        }
        if (!step.shown) throw invalid();
        signal.throwIfAborted();
        if (stage === "app" && setup) {
          setup.created(profile);
          retained = true;
        }
      }
      signal.throwIfAborted();
      progress({ stage: "checking", check: "identity" });
      const user = result(
        await this.runner.run(
          ["--profile", profile, "api", "GET", "/open-apis/authen/v1/user_info", "--as", "user"],
          undefined,
          signal,
        ),
      );
      const identity = string(user.name) || string(user.en_name);
      const union = string(user.union_id);
      const open = string(user.open_id);
      if (!identity || (!union && !open)) throw invalid();
      progress({ stage: "checking", check: "profile" });
      const bot = await this.inspect(profile, () => progress({ stage: "checking", check: "bot" }));
      signal.throwIfAborted();
      const principal = createHash("sha256")
        .update(JSON.stringify([string(user.tenant_key), union || [bot.app, open]]))
        .digest("hex");
      return { identity, principal, bot };
    } catch {
      if (!retained) this.release(profile);
      throw invalid();
    }
  }

  release(profile: string) {
    if (!managedProfile(profile)) return;
    void this.#release(profile).catch(() => undefined);
  }

  async #release(profile: string) {
    // lark-cli config remove clears OS credentials by app ID, even across config directories.
    if (this.profileUse) {
      const profiles = await this.#profiles(profile);
      const app = profiles.find((p) => p.name === profile)?.app;
      if (!app || profiles.length !== 1) return;
      const use = this.profileUse(app, profile);
      if (use === "profile") return;
      if (use === "app") return this.runner.detach?.(profile);
    }
    await this.runner.interact(["--profile", profile, "config", "remove"], AbortSignal.timeout(30000), () => undefined);
  }

  async #profiles(profile?: string) {
    const selector = profile && managedProfile(profile) ? ["--profile", profile] : [];
    const raw = await this.runner.run([...selector, "profile", "list"]);
    const list = Array.isArray(raw) ? raw : record(raw).data;
    if (!Array.isArray(list)) throw invalid();
    return list
      .map((entry: unknown) => ({ name: string(record(entry).name), app: string(record(entry).appId) }))
      .filter((item) => item.name && appId.test(item.app));
  }
  async profiles() {
    return (await this.#profiles()).filter((p) => !managedProfile(p.name)).map((p) => p.name);
  }
  async #verify(bot: BoundBot) {
    const match = await this.inspect(bot.profile);
    if (match.app !== bot.app || match.openId !== bot.openId) throw invalid();
  }
  async #application(profile: string, app: string) {
    const data = result(
      await this.runner.run(
        commands(profile, [
          "api",
          "GET",
          "/open-apis/application/v6/applications/" + app,
          "--params",
          JSON.stringify({ lang: "zh_cn" }),
        ]),
      ),
    );
    return record(data.app);
  }

  async inspect(profile: string, onBotCheck?: () => void) {
    try {
      const app = (await this.#profiles(profile)).find((p) => p.name === profile)?.app;
      if (!app) throw invalid();
      onBotCheck?.();
      // The bot endpoint puts "bot" beside "code". CLI JSON output keeps only "data".
      const info = await this.runner
        .run(commands(profile, ["api", "GET", "/open-apis/bot/v3/info", "--format", "ndjson"]))
        .then(result)
        .catch(() => null);
      let bot = record(info?.bot ?? info);
      if (!/^ou_[\w-]+$/u.test(string(bot.open_id))) {
        const details = await this.#application(profile, app);
        bot = { ...details, open_id: record(details.bot_info).open_id ?? details.open_id };
      }
      const openId = string(bot.open_id);
      if (!/^ou_[\w-]+$/u.test(openId)) throw invalid();
      return { profile, app, openId, name: string(bot.app_name) || string(bot.name) || "Bot" };
    } catch {
      throw invalid();
    }
  }

  async check(bot: BotProfile): Promise<FeishuCapabilities> {
    // Feishu publishes message events on the app version and card callbacks on the app itself.
    const [version, app] = await Promise.allSettled([
      this.#versionChecks(bot),
      this.#application(bot.profile, bot.app),
    ]);
    const checks: FeishuCapabilities = version.status === "fulfilled" ? version.value : {};
    if (app.status === "fulfilled") {
      const callbacks = record(app.value.callback_info).subscribed_callbacks;
      if (Array.isArray(callbacks) && callbacks.every((name) => typeof name === "string" && name.trim())) {
        checks.cardEvent = callbacks.includes(cardEvent);
      }
    }
    for (const part of [version, app]) {
      if (part.status === "rejected" && part.reason instanceof Error && part.reason.message === "lark_app_auth_failed") {
        checks.authFailed = true;
      }
    }
    if (checks.published && !checks.authFailed && appId.test(bot.app)) {
      const missing = botScopeKeys.filter((key) => checks[key] === false).map((key) => feishuBotScopes[key]);
      if (missing.length) {
        const query = new URLSearchParams({ clientID: bot.app, scopes: missing.join(",") });
        checks.scopeApplyUrl = "https://open.feishu.cn/page/scope-apply?" + query.toString();
      }
    }
    return checks;
  }

  async #versionChecks(bot: BotProfile): Promise<FeishuCapabilities> {
    const data = result(
      await this.runner.run(
        commands(bot.profile, [
          "api",
          "GET",
          "/open-apis/application/v6/applications/" + bot.app + "/app_versions",
          "--params",
          JSON.stringify({ lang: "zh_cn", page_size: 2 }),
        ]),
      ),
    );
    if (!Array.isArray(data.items)) return {};
    const live = data.items.map(record).find((item) => item.status === 1 && item.publish_time);
    if (!live) return { published: false };
    const checks: FeishuCapabilities = { published: true };
    if (Array.isArray(live.scopes)) checkTenantScopes(live.scopes, checks);
    if (Array.isArray(live.event_infos)) {
      checks.messages = live.event_infos.some((event) => record(event).event_type === messageEvent);
    }
    return checks;
  }

  connect(bot: BoundBot, channel: BotConnection) {
    let closed = false;
    const consumers = new Map<string, { ready: boolean; stop: () => void }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const status = () => {
      if (closed) return;
      const messages = consumers.get(messageEvent),
        cards = consumers.get(cardEvent);
      channel.status(!messages ? "error" : !messages.ready ? "connecting" : cards?.ready ? "ready" : "text");
    };
    const start = (key: string) => {
      if (closed || consumers.has(key)) return;
      const consumer = { ready: false, stop: (): void => undefined };
      consumers.set(key, consumer);
      const current = () => !closed && consumers.get(key) === consumer;
      const exit = () => {
        if (!current()) return;
        consumers.delete(key);
        status();
        timer ??= setTimeout(repair, 120000);
      };
      try {
        consumer.stop = this.runner.listen(commands(bot.profile, ["event", "consume", key]), {
          ready: () => {
            if (!current()) return;
            consumer.ready = true;
            status();
          },
          exit,
          event: (data) => {
            const event = record(data);
            if (current() && event.type === key) void channel.receive(event);
          },
        });
      } catch {
        exit();
      }
    };
    function repair() {
      clearTimeout(timer);
      timer = undefined;
      start(messageEvent);
      start(cardEvent);
    }
    void this.#verify(bot)
      .then(() => {
        if (closed) return;
        channel.repair = repair;
        repair();
      })
      .catch(() => {
        if (!closed) channel.status("error");
      });
    return () => {
      closed = true;
      clearTimeout(timer);
      for (const consumer of consumers.values()) consumer.stop();
      consumers.clear();
    };
  }

  async forwarded(bot: BoundBot, origin: string, signal: AbortSignal) {
    const path = messagePath(origin);
    await this.#verify(bot);
    signal.throwIfAborted();
    const data = result(await this.runner.run(commands(bot.profile, ["api", "GET", path]), undefined, signal));
    return forwardedText(origin, data.items);
  }

  async mentions(bot: BoundBot, origin: string) {
    await this.#verify(bot);
    const data = result(await this.runner.run(commands(bot.profile, ["api", "GET", messagePath(origin)])));
    const message = Array.isArray(data.items) ? record(data.items[0]) : {};
    if (message.message_id !== origin || !Array.isArray(message.mentions)) return [];
    return message.mentions.map((value: unknown) => {
      const entry = record(value);
      return {
        id: string(entry.id) || string(record(entry.id).open_id),
        key: string(entry.key),
        name: string(entry.name),
      };
    });
  }

  async #recover(item: FeishuDelivery, signal: AbortSignal, textParts?: Map<string, string[]>) {
    if (!item.attemptAt || !item.chat) return;
    const at = Date.parse(item.attemptAt);
    const params = {
      container_id_type: "chat",
      container_id: item.chat,
      sort_type: "ByCreateTimeDesc",
      start_time: String(Math.floor(at / 1000) - 1),
    };
    let cursor = "";
    try {
      do {
        const page = result(
          await this.runner.run(
            commands(item.bot.profile, [
              "api",
              "GET",
              messagesPath,
              "--params",
              JSON.stringify({ ...params, ...(cursor ? { page_token: cursor } : {}) }),
            ]),
            undefined,
            signal,
          ),
        );
        if (!Array.isArray(page.items)) throw new Error("lark_history_unavailable");
        for (const entry of page.items) {
          const m = record(entry);
          const author = record(m.sender);
          if (author.id !== item.bot.app && author.id !== item.bot.openId) continue;
          if (m.chat_id && m.chat_id !== item.chat) continue;
          const id = string(m.message_id);
          if (!id || id === item.cardId) continue;
          const original = m.parent_id === item.origin;
          if (!original && (item.inThread || m.parent_id || m.thread_id)) continue;
          const content = string(record(m.body).content);
          if (!textParts) {
            if (m.msg_type && m.msg_type !== "interactive") continue;
            if (content.includes(item.nonce) || (original && item.receipt && content.includes(item.receipt))) return id;
            continue;
          }
          // Identical acknowledgements can belong to different requests in the same chat.
          if (!original || (m.msg_type && m.msg_type !== "text")) continue;
          let text: string;
          try {
            text = string(record(JSON.parse(content) as unknown).text);
          } catch {
            continue;
          }
          if (
            item.receipt &&
            text.startsWith(item.subject + " · " + labels[item.state] + "\n") &&
            text.endsWith("\n回执 · " + item.receipt)
          )
            return id;
          textParts.get(JSON.stringify({ text }))?.push(id);
        }
        const next = page.has_more ? string(page.page_token) : "";
        if (cursor && cursor === next) throw new Error("lark_history_unavailable");
        cursor = next;
      } while (cursor);
    } catch (error) {
      // Feishu de-duplicates a reply UUID for one hour. Beyond that, a missing receipt requires checking history.
      if (signal.aborted || Date.now() - at >= uuidWindowMs) throw error;
    }
    return undefined;
  }

  async deliver(item: FeishuDelivery, signal: AbortSignal) {
    const textOnly = item.textOnly || item.state === "empty" || item.state === "unavailable";
    if (textOnly && item.cardId && item.state !== "replied" && item.state !== "failed") return item.cardId;
    await this.#verify(item.bot);
    signal.throwIfAborted();
    const call = async (method: string, path: string, data: unknown) =>
      result(
        await this.runner.run(
          commands(item.bot.profile, ["api", method, path, "--data", "-"]),
          JSON.stringify(data),
          signal,
        ),
      );
    const finalText = textOnly && (item.state === "replied" || item.state === "failed");
    if (!textOnly) {
      const existing = item.cardId ?? (await this.#recover(item, signal));
      if (existing) {
        await call("PATCH", messagePath(existing), { content: card(item) });
        return existing;
      }
    }
    const uuid = finalText
      ? createHash("sha256")
          .update(item.nonce + ":result")
          .digest("hex")
          .slice(0, 32)
      : item.nonce;
    const contents = textOnly
      ? textPages(deliveryText(item), 150000 - Buffer.byteLength(JSON.stringify({ text: "" }))).map((part) =>
          JSON.stringify({ text: part }),
        )
      : [card(item)];
    // A text acknowledgement and a later reply are different posts. Reconcile each confirmed part separately.
    const textParts = new Map<string, string[]>();
    if (textOnly && item.attemptAt) {
      for (const part of contents) textParts.set(part, []);
      const existing = await this.#recover(item, signal, textParts);
      if (existing) return existing;
    }
    let id = "";
    for (const [i, content] of contents.entries()) {
      const confirmed = textParts.get(content)?.pop();
      if (confirmed) {
        id = confirmed;
        continue;
      }
      const response = await call("POST", messagePath(item.origin) + "/reply", {
        msg_type: textOnly ? "text" : "interactive",
        content,
        reply_in_thread: item.inThread,
        uuid:
          i === 0
            ? uuid
            : createHash("sha256")
                .update(uuid + ":" + String(i))
                .digest("hex")
                .slice(0, 32),
      });
      id = string(response.message_id);
      if (!id) throw new Error("lark_receipt_unavailable");
    }
    return id;
  }
}
