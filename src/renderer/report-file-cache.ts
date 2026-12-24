import type { ChatReport } from "../shared/desktop-chat";
import type { GoalArtifactPageDto } from "../shared/goal-artifacts";
import type { DigitalLifeApi } from "./api";
import type { DeskTask } from "./desktop-tasks";

type Surface = "timeline" | "drawer";
type Cursor = string | undefined;
interface Publication {
  pages: Map<Cursor, GoalArtifactPageDto>;
  pending: Map<Cursor, Promise<GoalArtifactPageDto>>;
  positions: Partial<Record<Surface, string[]>>;
}

export function reportFileKey(workbenchId: string, report: ChatReport) {
  return JSON.stringify([workbenchId, report.goalId, report.resultId, report.version]);
}

/** The desktop session owns published file metadata. Opening a file always goes through the host. */
export function createReportFileCache(api: Pick<DigitalLifeApi, "joiGoalArtifacts">) {
  const entries = new Map<string, Publication>();
  return {
    resume(key: string, surface: Surface) {
      const entry = entries.get(key);
      const cursors = entry?.positions[surface] ?? [];
      const page = entry?.pages.get(cursors.at(-1));
      return page && { page, cursors };
    },
    read(key: string, goalId: string, resultId: string, cursor: Cursor) {
      let entry = entries.get(key);
      if (!entry) {
        entry = { pages: new Map(), pending: new Map(), positions: {} };
        entries.set(key, entry);
      }
      const { pages, pending } = entry;
      const known = pages.get(cursor);
      if (known) return Promise.resolve(known);
      const request = pending.get(cursor);
      if (request) return request;
      // A late response can only fill its original maps, even if the publication has been removed.
      const loading = api.joiGoalArtifacts(goalId, { resultId, ...(cursor === undefined ? {} : { cursor }) })
        .then(page => {
          pages.set(cursor, page);
          return page;
        })
        .finally(() => pending.delete(cursor));
      pending.set(cursor, loading);
      return loading;
    },
    remember(key: string, surface: Surface, cursors: string[], page: GoalArtifactPageDto) {
      const entry = entries.get(key);
      if (entry?.pages.get(cursors.at(-1)) === page) entry.positions[surface] = cursors;
    },
    retain(tasks: DeskTask[]) {
      if (!entries.size) return;
      const removed = new Set(entries.keys());
      for (const task of tasks) {
        for (const report of task.reports) {
          if (report.hasFiles) removed.delete(reportFileKey(task.group.workbenchId, report));
        }
        if (!removed.size) return;
      }
      for (const key of removed) entries.delete(key);
    },
  };
}
