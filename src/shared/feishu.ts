import type { LetterRecipient } from "./letters.js";

export type BotState = "available" | "connecting" | "ready" | "text" | "error";
export interface FeishuCapabilities {
  published?: boolean;
  direct?: boolean;
  group?: boolean;
  send?: boolean;
  cards?: boolean;
  messages?: boolean;
  cardEvent?: boolean;
}
export interface FeishuGrant {
  id: string;
  name: string;
  recipient?: LetterRecipient;
  status: BotState;
  checks?: FeishuCapabilities;
  recipientUnavailable?: boolean;
  pendingRetry?: boolean;
}
type FeishuCheck = "identity" | "profile" | "bot";
export type FeishuProgress =
  | { stage: "starting" }
  | { stage: "checking"; check?: FeishuCheck }
  | { stage: "app" | "user"; url: string };
export interface FeishuAccount {
  connection?:
    | FeishuProgress
    | {
        stage: "error";
        resume?: boolean;
        reason: FeishuCheck | "unavailable" | "app" | "user" | "checking" | "conflict";
      };
  managed?: boolean;
  identity?: string;
  requested: boolean;
  bots: FeishuGrant[];
}
export interface FeishuAdmin {
  profiles: string[];
  accounts: { keyId: string; identity?: string; requested: boolean; profiles: string[] }[];
  unavailable?: boolean;
}
export type FeishuCommand =
  | { action: "request" | "replace" | "cancel" | "disconnect" }
  | { action: "bind"; id: string; recipient: LetterRecipient }
  | { action: "unbind"; id: string }
  | { action: "retry"; id: string };
export interface FeishuApproval {
  keyId: string;
  identity: string;
  profiles: string[];
}
