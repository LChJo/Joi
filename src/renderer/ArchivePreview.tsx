import { useEffect, useState } from "react";
import { visibleConversationTurns, type ConversationDto } from "../shared/conversations";
import { ConversationOutput } from "./ConversationOutput";
import type { DeskTask } from "./desktop-tasks";
import { ReportContent } from "./ChatReportDetails";
import { t } from "./i18n";
import { useDesk } from "./useDesktopChat";

function Transcript({ id }: { id: string }) {
  const { api } = useDesk();
  const [conversation, read] = useState<ConversationDto>();
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let dead = false;
    void api
      .getConversation(id)
      .then((item) => {
        if (!dead && item.conversationId === id) read(item);
      })
      .catch(() => {
        if (!dead) fail(true);
      });
    return () => {
      dead = true;
    };
  }, [api, id, attempt]);
  const earlier = async () => {
    if (busy || !conversation?.historyCursor) return;
    setBusy(true);
    fail(false);
    try {
      const page = await api.conversationHistory(id, conversation.historyCursor);
      const next = { ...conversation, turns: [...page.items, ...conversation.turns] };
      if (page.nextCursor) next.historyCursor = page.nextCursor;
      else delete next.historyCursor;
      read(next);
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  };
  if (!conversation && !failed) return <p role="status">{t("desk.loading")}</p>;
  const turns = visibleConversationTurns(conversation?.turns ?? []);
  return (
    <div className="desk-native">
      {failed && (
        <p role="alert">
          {t("desk.archiveFailed")}{" "}
          <button
            className="button quiet"
            type="button"
            onClick={() => {
              fail(false);
              if (conversation) void earlier();
              else retry((n) => n + 1);
            }}
          >
            {t("common.retry")}
          </button>
        </p>
      )}
      {conversation?.historyCursor && !failed && (
        <button type="button" className="button quiet" disabled={busy} onClick={() => void earlier()}>
          {t("chat.loadEarlier")}
        </button>
      )}
      {!turns.length && !failed && <p>{t("desk.noMessages")}</p>}
      {turns.map((turn) => (
        <article key={turn.turnId} className="chat-turn">
          <div className="chat-user">
            <p>{turn.text}</p>
          </div>
          <div className="chat-output">
            <ConversationOutput
              status={turn.status}
              entries={turn.entries.filter((entry) => ["MARKDOWN", "ERROR", "ACTIVITY"].includes(entry.kind))}
            />
          </div>
        </article>
      ))}
    </div>
  );
}

function Reports({ task }: { task: DeskTask }) {
  const [selected, select] = useState(task.reports.at(-1));
  if (!selected) return <p>{task.summary || task.goal?.title}</p>;
  return (
    <>
      {task.reports.length > 1 && (
        <div className="tabs">
          {task.reports.map((report) => (
            <button type="button" key={report.resultId} aria-pressed={report === selected} onClick={() => select(report)}>
              v{report.version}
            </button>
          ))}
        </div>
      )}
      <ReportContent key={selected.resultId} task={task} report={selected} />
    </>
  );
}

export function ArchivePreview({ task }: { task: DeskTask }) {
  return (
    <div className="archive-preview">
      <p>
        {task.group.name} · {t("desk.archivedPreview")}
      </p>
      {task.conversation ? <Transcript id={task.conversation.conversationId} /> : <Reports task={task} />}
    </div>
  );
}
