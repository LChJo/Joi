import type {
  BotState,
  FeishuCapabilities,
  FeishuAccount,
  FeishuAdmin,
  FeishuCommand,
  FeishuProgress,
} from "../../../shared/feishu.js";
import type { LetterState } from "../../../shared/letters.js";

export interface BotProfile {
  name: string;
  profile: string;
  app: string;
  openId: string;
}
export interface BoundBot extends BotProfile {
  id: string;
  keyId: string;
  binding: string;
  target: string;
}
export interface BotConnection {
  repair?: () => void;
  receive: (event: unknown) => Promise<void>;
  status: (value: BotState) => void;
}
export interface Mention {
  id: string;
  key: string;
  name: string;
}
export interface IncomingFeishu {
  tenant: string;
  chat: string;
  author: string;
  origin: string;
  inThread: boolean;
  threadId?: string;
  parentId?: string;
  rootId?: string;
  messageMs?: number;
  body: string;
}
export interface PendingFeishu {
  input: IncomingFeishu;
  forwardId?: string;
  needsMention?: boolean;
}
export interface FeishuClick {
  tenant: string;
  chat: string;
  author: string;
  card: string;
  event: string;
  nonce: string;
  action: "show" | "hide" | "refresh" | "page";
  page?: number;
}
export interface FeishuDelivery {
  bot: BoundBot;
  nonce: string;
  origin: string;
  inThread: boolean;
  state: LetterState | "empty" | "unavailable";
  subject: string;
  recipient: string;
  expanded: boolean;
  version: number;
  textOnly: boolean;
  handler?: string;
  reply?: string;
  cardId?: string;
  receipt?: string;
  attemptAt?: string;
  chat?: string;
  page?: number;
}
export interface WebGrant {
  identity: string;
  principal: string;
  bot: BotProfile;
}
export interface FeishuTransport {
  release(profile: string): void;
  authorize(
    signal: AbortSignal,
    progress: (state: FeishuProgress) => void,
    setup?: { profile?: string; created: (profile: string) => void },
  ): Promise<WebGrant>;
  check?(bot: BotProfile): Promise<FeishuCapabilities>;
  profiles(): Promise<string[]>;
  inspect(profile: string): Promise<BotProfile>;
  connect(bot: BoundBot, channel: BotConnection): () => void;
  mentions(bot: BoundBot, origin: string): Promise<Mention[]>;
  forwarded(bot: BoundBot, origin: string, signal: AbortSignal): Promise<string>;
  deliver(item: FeishuDelivery, signal: AbortSignal): Promise<string>;
}
export interface FeishuStore {
  unboundProfile(key: string, id: string): BotProfile | undefined;
  managedProfiles(): string[];
  accounts(): FeishuAdmin["accounts"];
  view(key: string): FeishuAccount;
  approve(key: string, identity: string, profiles: BotProfile[], web?: { principal: string; append: boolean }): string;
  command(key: string, command: FeishuCommand): void;
  active(): BoundBot[];
  ingest(bot: BoundBot, input: IncomingFeishu, kind?: "forward" | "note" | "other", needsMention?: boolean): void;
  pending(bot: BoundBot): PendingFeishu[];
  finish(bot: BoundBot, item: PendingFeishu, body: string): void;
  click(bot: BoundBot, action: FeishuClick): void;
  due(bot: BoundBot, textOnly: boolean): FeishuDelivery[];
  start(item: FeishuDelivery): boolean;
  sent(item: FeishuDelivery, card: string): void;
  retry(item: FeishuDelivery): void;
}
