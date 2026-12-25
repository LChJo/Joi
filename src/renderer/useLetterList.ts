import { useEffect, useState } from "react";
import type { LetterSummary } from "../shared/letters";
import type { LetterClient, ListUpdate } from "./letter-client";

export function mergeLetters(rows: LetterSummary[], event: ListUpdate) {
  if (event.kind === "heartbeat") return rows;
  if (event.kind === "snapshot") return event.rows;
  const byId = new Map([...rows, ...event.changed].map((row) => [row.id, row]));
  return event.order.flatMap((id) => byId.get(id) ?? []);
}

// One connection per page keeps off-screen letters current as well as the open one.
export function useLetterList(client: LetterClient) {
  const [rows, update] = useState<LetterSummary[]>([]);
  const [heartbeat, pulse] = useState(0);
  const [state, set] = useState<"connecting" | "online" | "offline">("connecting");
  const [refresh, reconnect] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connection: AbortController;
    function listen() {
      connection = new AbortController();
      // A proxy may silently discard the stream. Reconnect only the reader after missing heartbeats.
      const arm = () => {
        clearTimeout(timeout);
        timeout = setTimeout(() => connection.abort(), 45_000);
      };
      arm();
      void client
        .stream((event) => {
          if (stopped) return;
          arm();
          set("online");
          if (event.kind !== "heartbeat") update((rows) => mergeLetters(rows, event));
          if (event.kind !== "update") pulse((n) => n + 1);
        }, connection.signal)
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(timeout);
          if (stopped || client.closed) return;
          set("offline");
          timer = setTimeout(listen, 2500);
        });
    }
    listen();
    return () => {
      stopped = true;
      clearTimeout(timeout);
      clearTimeout(timer);
      connection.abort();
    };
  }, [client, refresh]);
  return { rows, state, heartbeat, retry: () => reconnect((n) => n + 1) };
}
