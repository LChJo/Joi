import { DigitalLifeApi } from "../../src/renderer/api";
import type { JoiGoalLifecycleDto } from "../../src/shared/joi";
import {
  goalInspectionDeadline,
  goalLifecycleExecutionLabel,
  goalLifecycleLabel,
  goalLifecycleNotice,
} from "../../src/renderer/goal-lifecycle-presentation";

describe("J29 desktop mail and task requests", () => {
  const api = new DigitalLifeApi("", true);
  afterEach(() => vi.unstubAllGlobals());
  it("separates mail attachments from ordinary chat uploads and preserves bytes at chunk boundaries", async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json({})));
    vi.stubGlobal("fetch", send);
    const bytes = new Uint8Array(32770);
    bytes.set([7, 8, 9], 32767);
    await api.uploadJoiAttachment(new File([bytes], "mail.bin"), "mail");
    await api.uploadJoiAttachment(new File(["hello"], "note.txt", { type: "text/plain" }));
    const payloads = send.mock.calls.map(([, init]) => JSON.parse(typeof init?.body === "string" ? init.body : "null") as unknown);
    expect(payloads).toEqual([
      {
        bytes: Buffer.from(bytes).toString("base64"),
        filename: "mail.bin",
        mimeType: "application/octet-stream",
        purpose: "mail",
      },
      { bytes: "aGVsbG8=", filename: "note.txt", mimeType: "text/plain" },
    ]);
  });
  it("encodes the receipt as a single segment, forbids redirects and rejects unavailable files", async () => {
    const get = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("body"))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", get);
    const download = await api.mailAttachment("a/b?", 2);
    expect(await download.text()).toBe("body");
    expect(get).toHaveBeenCalledWith("/api/v1/desktop-mail/a%2Fb%3F/attachments/2", {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
    });
    await expect(api.mailAttachment("other", 0)).rejects.toThrow("mail_attachment_unavailable");
  });
  it("uses separate owner, key management and scoped delivery endpoints", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json({})));
    vi.stubGlobal("fetch", request);
    await api.mailbox("a+b");
    await api.letterKeys();
    await api.manageLetterKey({ id: "team", action: "retry" });
    await api.writeMail({ action: "read", owner: "a+b", id: "1" });
    expect(request.mock.calls.map(([url, options]) => [url, options?.method, options?.body])).toEqual([
      ["/api/v1/desktop-mail?owner=a%2Bb", "GET", undefined],
      ["/api/v1/remote/letter-keys", "GET", undefined],
      ["/api/v1/remote/letter-keys", "POST", JSON.stringify({ id: "team", action: "retry" })],
      ["/api/v1/desktop-mail", "POST", JSON.stringify({ action: "read", owner: "a+b", id: "1" })],
    ]);
  });
  it("keeps task, result and conversation identifiers separate when paging the detail pane", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json({})));
    vi.stubGlobal("fetch", request);
    await api.listWorkbenchAgents("room");
    await api.listWorkbenchAgents("room", { goalId: "a/b" });
    await api.agentConversation("room", "worker");
    await api.joiGoalDetail("a/b", { view: "map" });
    await api.joiGoalTurns("a/b");
    await api.joiGoalArtifacts("a/b", { resultId: "v 2" });
    await api.chatTask("a/b", 100);
    await api.chatTask("a/b");
    await api.conversationEvents("child", "?+");
    await api.listGoalInterjections("a/b");
    await api.listGoalInterjections("a/b", "?", 12);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/workbenches/room/agents",
      "/api/v1/workbenches/room/agents?goalId=a%2Fb",
      "/api/v1/workbenches/room/agents/worker/conversation",
      "/api/v1/joi/goals/a%2Fb/detail?offset=0&limit=50&view=map",
      "/api/v1/joi/goals/a%2Fb/turns?limit=24",
      "/api/v1/joi/goals/a%2Fb/artifacts?limit=20&resultId=v+2",
      "/api/v1/desktop-chat/tasks/a%2Fb?cards=100",
      "/api/v1/desktop-chat/tasks/a%2Fb",
      "/api/v1/conversations/child/events?cursor=%3F%2B",
      "/api/v1/joi/goals/a%2Fb/interjections",
      "/api/v1/joi/goals/a%2Fb/interjections?cursor=%3F&limit=12",
    ]);
  });
  it("does not mistake a canceled read for an offline backend", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", request);
    const stop = new AbortController();
    stop.abort();
    await expect(api.conversationEvents("child", "?", { signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
  it("forwards the question version when clarifying and leaves optional filters out of global statistics", async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json({})));
    vi.stubGlobal("fetch", send);
    const answer = { actionChoice: "RESUME" as const, questionId: "q", questionVersion: 3 };
    await api.clarifyJoiMessage("input/1", answer);
    expect(send).toHaveBeenLastCalledWith(
      "/api/v1/joi/messages/input%2F1/clarify",
      expect.objectContaining({ body: JSON.stringify(answer) }),
    );
    await api.statistics({ from: "2026-01-01", to: "2026-01-10", timeZone: "UTC" });
    expect(send).toHaveBeenLastCalledWith(
      "/api/v1/statistics?from=2026-01-01&to=2026-01-10&timeZone=UTC",
      expect.objectContaining({ method: "GET" }),
    );
  });
  it.each([
    { conversationId: "other" },
    { conversationId: "c", turn: { turnId: 1 } },
    { conversationId: "c", turn: { turnId: "a", entries: {} } },
  ])("stops the live reader on an unrelated or malformed update %j", (payload) => {
    const stream = new EventTarget();
    const close = vi.fn();
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener = stream.addEventListener.bind(stream);
        removeEventListener = stream.removeEventListener.bind(stream);
        close = close;
      },
    );
    const update = vi.fn(),
      fail = vi.fn();
    const stop = api.watchConversation("c", update, fail);
    stream.dispatchEvent(new MessageEvent("conversation", { data: JSON.stringify(payload) }));
    stream.dispatchEvent(new Event("error"));
    stop?.();
    expect(fail).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("Joi task status in the activity and detail panes", () => {
  const now = "2026-01-01T00:00:00Z";
  const state: JoiGoalLifecycleDto = {
    version: 1,
    policyClass: "EXPLORING",
    executionState: "NONE",
    detailedState: "CHECK",
    enteredAt: now,
    observedAt: now,
    nextCheckAt: now,
    noProgressCount: 0,
    noProgressLimit: 3,
  };
  it("shows deadlines for genuine inspections only", () => {
    expect(goalInspectionDeadline(state)).toBe(Date.parse(now));
    expect(goalInspectionDeadline({ ...state, nextCheckAt: "bad" })).toBeUndefined();
    expect(goalInspectionDeadline({ ...state, ownerTurnId: "in flight" })).toBeUndefined();
    for (const policyClass of ["WAITING_USER", "FINISHED", "PAUSED"] as const) {
      expect(goalInspectionDeadline({ ...state, policyClass })).toBeUndefined();
    }
    expect(goalLifecycleNotice({ ...state, nextActionAt: "bad" })).toContain("—");
    expect(goalLifecycleNotice({ ...state, nextActionAt: now })).toContain("再次尝试");
  });
  it("distinguishes blocked, manually paused and waiting for input", () => {
    const pause = { ...state, policyClass: "PAUSED" as const };
    expect(goalLifecycleLabel(pause)).toBe("已暂停自动推进");
    expect(goalLifecycleNotice({ ...pause, reasonCode: "unknown" })).toContain("检查阻塞原因");
    expect(goalLifecycleNotice({ ...pause, reasonCode: "goal_queue_stalled" })).toContain("调度持续没有推进");
    const manual = { ...pause, detailedState: "USER_PAUSED" };
    expect(goalLifecycleNotice(manual)).toBeUndefined();
    expect(goalLifecycleLabel(manual)).toBe("已由用户暂停");
    const waiting = { ...state, policyClass: "WAITING_USER" as const };
    expect(goalLifecycleLabel(waiting)).toBe("等待你的回应");
    expect(goalLifecycleLabel({ ...waiting, detailedState: "NEEDS_SUPPLEMENT" })).toContain("待补充");
    expect(goalLifecycleNotice(waiting)).toBeUndefined();
  });
  it("keeps the execution phase separate from the inspection label", () => {
    for (const [executionState, text] of [
      ["SCHEDULED", "等待空闲巡查"],
      ["QUEUED", "等待调度"],
      ["STOPPING", "正在停止执行"],
      ["STOP_UNCONFIRMED", "停止未确认"],
    ] as const) {
      const task = { ...state, executionState };
      expect(goalLifecycleExecutionLabel(task)).toBe(text);
      expect(goalLifecycleLabel(task)).toBe(
        ["QUEUED", "SCHEDULED"].includes(executionState) ? "状态核查" : "正在核查状态",
      );
    }
  });
});
