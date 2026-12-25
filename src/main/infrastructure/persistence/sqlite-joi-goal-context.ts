import type { DatabaseSync } from "node:sqlite";
import type { JoiGoalContext } from "../../application/ports/joi-coordinator.js";
import { loadCompletedGoalEvidence, loadCompletedGoalReferences } from "./sqlite-workbench-context-repository.js";
import { readTurnQueryHints } from "./sqlite-pi-reasoning-session-store.js";

export function lastTurnStall(db: DatabaseSync, inputId: string, currentRoundOnly: boolean) {
  const last = db.prepare(`SELECT t.status, s.reason_code, t.side_effect_started, t.failure_replay_safe,
      t.created_at >= COALESCE(i.reopened_at, i.created_at) AS current_round
    FROM joi_turns t JOIN joi_inbox_messages i ON i.input_id=t.input_id AND i.workbench_id=t.workbench_id
    LEFT JOIN joi_main_turn_supervision s ON s.turn_id=t.turn_id AND s.input_id=i.input_id
    WHERE t.input_id=? ORDER BY t.created_at DESC,t.rowid DESC LIMIT 1`).get(inputId);
  if (last?.status !== "FAILED" || last.reason_code !== "main_turn_data_stalled" || currentRoundOnly && last.current_round !== 1) return;
  return { replaySafetyUnknown: last.side_effect_started === 1 && last.failure_replay_safe !== 1 };
}

export function loadJoiGoalContext(connection: DatabaseSync, goalInputId: string, workbenchId: string, resultContext: "with-bodies" | "settled-summary" | "settled-references" = "with-bodies"): JoiGoalContext | undefined {
  const goal = connection.prepare("SELECT body FROM joi_inbox_messages WHERE input_id = ? AND workbench_id = ?")
    .get(goalInputId, workbenchId);
  if (typeof goal?.body !== "string") return undefined;
  const outcome = connection.prepare(`SELECT completion_summary AS summary, disposition FROM joi_goal_outcomes
    WHERE input_id = ? ORDER BY result_revision DESC LIMIT 1`).get(goalInputId) as JoiGoalContext["completion"] | undefined;
  const direct = outcome === undefined ? connection.prepare(`SELECT c.completion_summary AS summary, c.outcome_kind AS disposition,
    c.turn_id, c.completed_at, t.session_id FROM joi_turn_completions c
    LEFT JOIN joi_turns t ON t.turn_id=c.turn_id AND t.input_id=c.input_id AND t.status='COMPLETED' AND t.workbench_id=?
    WHERE c.input_id = ?`).get(workbenchId, goalInputId) : undefined;
  const completion = outcome ?? (direct && { summary: String(direct.summary), disposition: String(direct.disposition) });
  const previousDirectTurn = direct?.disposition === "DIRECT_ANSWER" && typeof direct.session_id === "string"
    ? { turnId: String(direct.turn_id), sessionId: direct.session_id, completedAt: String(direct.completed_at),
      ...readTurnQueryHints(connection, workbenchId, direct.session_id, String(direct.turn_id)) } : undefined;
  const settled = resultContext === "settled-references" && completion?.disposition === "COMPLETED"
    ? loadCompletedGoalReferences(connection, goalInputId, workbenchId, 24) : undefined;
  const { results, totalResults } = resultContext === "settled-summary" || settled ? { results: [], totalResults: settled?.totalResults }
    : loadCompletedGoalEvidence(connection, { goalInputId, workbenchId, preserveConclusion: true, maxResults: 24 });
  const map = connection.prepare("SELECT destination FROM joi_harness_maps WHERE goal_input_id = ? AND workbench_id = ?")
    .get(goalInputId, workbenchId);
  const decisions = connection.prepare(`SELECT kind, summary, detail FROM joi_harness_decisions
    WHERE goal_input_id = ? ORDER BY created_at DESC, decision_id DESC LIMIT 8`).all(goalInputId) as JoiGoalContext["decisions"];
  const fog = connection.prepare(`SELECT note FROM joi_current_fog WHERE goal_input_id = ? AND status = 'ACTIVE'
    ORDER BY created_at DESC, fog_id DESC LIMIT 6`).all(goalInputId);
  if (results.length === 0 && completion === undefined && decisions.length === 0) return undefined;
  return {
    originalRequest: goal.body.length <= 16_000 ? goal.body : `${goal.body.slice(0, 8000)}\n[truncated; middle omitted]\n${goal.body.slice(-8000)}`,
    ...(typeof map?.destination === "string" ? { destination: map.destination } : {}),
    ...(completion === undefined ? {} : { completion }),
    ...(previousDirectTurn ? { previousDirectTurn } : {}),
    decisions: decisions.reverse(),
    fogNotes: fog.map((row) => String(row.note)),
    ...(totalResults === undefined ? {} : { totalResults }),
    ...(settled === undefined ? {} : { previousWork: settled.previousWork }),
    results,
  };
}
