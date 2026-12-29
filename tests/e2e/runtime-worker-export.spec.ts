import { _electron as electron, expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ResultExportDto } from "../../src/shared/result-export";
import { enterDesktop } from "./desktop-helpers";
import { setDesktopTestLocale, waitForDesktopTestReady } from "./locale";

test("AC-57 exports the full home reply from the drawer through the runtime Worker", async () => {
  test.setTimeout(120_000);
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    const page = await application.firstWindow({ timeout: 60_000 });
    const userData = await application.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toContain("joi-e2e");
    await setDesktopTestLocale(page, "zh-CN");
    const reply = "# 标题\r\n\n| 一 | 二 |\n| --- | --- |\n| A | B |\n\n" + "**完整内容**\n\n".repeat(24) + "末尾  \n";
    const message = { requestId: "home-export", kind: "reply", input: "问题", reply, createdAt: new Date().toISOString() };
    const db = new DatabaseSync(path.join(userData, "runtime.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.prepare("INSERT INTO desktop_chat_messages(request_id, request_hash, message_json, origin, created_at) VALUES (?, 'test', ?, 'CHAT', ?)")
        .run(message.requestId, JSON.stringify(message), message.createdAt);
    } finally { db.close(); }
    await enterDesktop(page);
    await page.getByRole("button", { name: "查看全文", exact: true }).click();
    const drawer = page.locator("#drawer");
    const toggle = drawer.getByRole("button", { name: "导出全文" });
    const directory = path.join(userData, "downloads", "Joi");
    for (const [index, format] of ["md", "pdf", "png"].entries()) {
      await page.setViewportSize({ width: index === 0 ? 390 : 1440, height: 740 });
      await toggle.click();
      await expect(drawer.getByRole("menu")).toBeInViewport({ ratio: 1 });
      await drawer.getByRole("menuitem", { name: "导出 " + format.toUpperCase() }).click();
      await expect.poll(async () => (await readdir(directory).catch(() => [] as string[])).some(name => name.endsWith("." + format)), { timeout: 20_000 }).toBe(true);
      await expect(drawer.getByRole("status")).toContainText("已保存");
      const file = (await readdir(directory)).find(name => name.endsWith("." + format));
      if (!file) throw new Error("export_file_missing");
      const bytes = await readFile(path.join(directory, file));
      if (format === "md") expect(bytes.equals(Buffer.from(reply))).toBe(true);
      else if (format === "pdf") expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
      else expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    }
  } finally { await application.close(); }
});

test("the runtime Worker exports through the native bridge and acknowledges durable state", async () => {
  test.setTimeout(120_000);
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    const page = await application.firstWindow({ timeout: 60_000 });
    await waitForDesktopTestReady(page);
    const userData = await application.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toContain("joi-e2e");
    const body = "# Disposable Worker export\n\nSynthetic complete result.";
    const connection = new DatabaseSync(path.join(userData, "runtime.sqlite"));
    const now = new Date().toISOString();
    try {
      connection.exec("PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
      connection.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at)
        VALUES ('worker-export','worker-export','Synthetic goal','CONSUMED',?,?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
        VALUES ('worker-export-turn','worker-export','synthetic-wb','synthetic-session','COMPLETED',?,?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_turn_completions(input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at)
        VALUES ('worker-export','worker-export-turn','DIRECT_ANSWER',?,?,?)`).run(body, now, now);
      connection.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
        VALUES ('new-worker-turn','worker-export','synthetic-wb','synthetic-session','COMPLETED',?,?)`).run(now, now);
      connection.prepare(`UPDATE joi_turn_completions SET turn_id='new-worker-turn',completion_summary='# Newer result',completed_at=?,updated_at=?
        WHERE input_id='worker-export'`).run(new Date(Date.parse(now) + 1000).toISOString(), now);
      connection.exec("COMMIT");
    } finally { connection.close(); }
    // Credentials stay inside the disposable browser context; only public job state is returned.
    const job = await page.evaluate(async (digest) => {
      const grant = await window.digitalLifeDesktop?.createBootstrapNonce();
      if (grant === undefined) throw new Error("bridge_missing");
      const bootstrap = await fetch("/api/v1/auth/bootstrap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: grant.nonce }) });
      const session = await bootstrap.json() as { csrfToken: string };
      const history = await (await fetch('/api/v1/joi/goals/worker-export/results')).json() as { items: { resultId: string }[] };
      const resultId = history.items[1]?.resultId;
      if (resultId === undefined) throw new Error('history_snapshot_missing');
      const snapshot = await (await fetch(`/api/v1/joi/goals/worker-export/results/${resultId}`)).json() as { body: string };
      if (!snapshot.body.includes('Synthetic complete result.')) throw new Error('history_snapshot_incorrect');
      const response = await fetch("/api/v1/result-exports", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": session.csrfToken },
        body: JSON.stringify({ goalId: "worker-export", resultId, digest, format: "pdf", idempotencyKey: "worker-export-pdf" }) });
      if (response.status !== 202) {
        const failure = await response.json() as { code?: string };
        throw new Error(`export_not_accepted:${String(response.status)}:${failure.code ?? "unknown"}`);
      }
      return response.json() as Promise<ResultExportDto>;
    }, createHash("sha256").update(body).digest("hex"));
    let completed: ResultExportDto | undefined;
    await expect.poll(async () => {
      const response = await page.evaluate(async (id) => (await fetch(`/api/v1/result-exports/${id}`)).json() as Promise<ResultExportDto>, job.exportId);
      completed = response;
      return response.status;
    }, { timeout: 20_000 }).toBe("completed");
    expect(completed?.count).toBe(1);
    const filename = completed?.filenames[0];
    if (filename === undefined) throw new Error("export_file_missing");
    const pdf = await readFile(path.join(userData, "downloads", "Joi", filename));
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const inspect = new DatabaseSync(path.join(userData, "runtime.sqlite"), { readOnly: true });
    try {
      expect(inspect.prepare('SELECT body,result_id FROM result_exports WHERE export_id=?').get(job.exportId)).toEqual({
        body, result_id: expect.any(String),
      });
      await expect.poll(() => inspect.prepare("SELECT status FROM outbox WHERE outbox_id = ?").get(`export_${job.exportId}`)?.status).toBe("DONE");
    } finally { inspect.close(); }
  } finally { await application.close(); }
});
