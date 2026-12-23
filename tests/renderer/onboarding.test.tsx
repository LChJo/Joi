// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ApiError, DigitalLifeApi } from "../../src/renderer/api";
import { AccessScreen, SetupJourney } from "../../src/renderer/Onboarding";
import type { ModelSourceDto } from "../../src/shared/joi";

const readySource: ModelSourceDto = {
  accessMode: "api",
  activeModel: { capability: "release-tested", id: "deepseek-chat", revisionId: "model-1" },
  activeSourceRevisionId: "source-revision-1",
  credential: { configured: true, version: 1 },
  displayName: "DeepSeek",
  kind: "deepseek",
  order: 0,
  primary: true,
  protocol: "openai",
  sourceId: "source-1",
  status: "READY",
};

function formFor(element: HTMLElement) {
  const form = element.closest("form");
  if (!(form instanceof HTMLFormElement)) throw new Error("Expected a parent form.");
  return form;
}

describe("onboarding and access", () => {
  it("uses a six-character minimum for administrator password fields", () => {
    const api = new DigitalLifeApi("");
    const login = render(<AccessScreen api={api} onAuthenticated={vi.fn()} />);
    expect(screen.getByLabelText("管理密码")).toHaveAttribute("minLength", "6");
    login.unmount();

    render(<SetupJourney api={api} onComplete={vi.fn()} />);
    expect(screen.getByLabelText("管理密码")).toHaveAttribute("minLength", "6");
    expect(screen.getByLabelText("确认密码")).toHaveAttribute("minLength", "6");
  });

  it("sets the local administrator, explains LAN, and connects a model network", async () => {
    const api = new DigitalLifeApi("");
    vi.spyOn(api, "listPartners").mockResolvedValue({items:[]});
    const saveSetup=vi.spyOn(api, "setup").mockResolvedValue(undefined);
    vi.spyOn(api, "createModelSource").mockResolvedValue({ ...readySource, status: "DRAFT" });
    vi.spyOn(api, "validateModelSource").mockResolvedValue(readySource);
    vi.spyOn(api, "joiRuntime").mockResolvedValue({ configured: true, status: "READY" });
    const complete = vi.fn();
    render(<SetupJourney api={api} onComplete={complete} />);
    fireEvent.change(screen.getByLabelText("管理密码"), { target: { value: "long-password" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "different" } });
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(screen.getByRole("alert")).toHaveTextContent("不一致");
    expect(document.querySelector(".joi-art.private")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "long-password" } });
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(await screen.findByRole("heading", { name: "连接一个模型" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByText("管理密码已设置")).toBeVisible();
    expect(screen.queryByLabelText("管理密码")).toBeNull();
    expect(screen.getByText("当前仅此电脑可访问")).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name:"继续"}));
    expect(saveSetup).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "连接 Kimi" }));
    fireEvent.click(screen.getByRole("button", { name: "开放平台 API" }));
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "test-key" } });
    fireEvent.submit(formFor(screen.getByLabelText("API Key")));
    expect(await screen.findByRole("heading",{name:"可以开始聊了"})).toBeVisible();
    expect(document.querySelector(".joi-art.ready")).not.toBeNull();
    expect(document.querySelectorAll(".scene-pick button")).toHaveLength(12);
    expect(screen.getByRole("button", { name: "PPT 制作" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Excel 分析" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "代码审查" }));
    expect(screen.getByText("小审")).toBeVisible();
    expect(screen.getByText("小测")).toBeVisible();
    expect(screen.getByText(/Review 当前分支/u)).toBeVisible();
    fireEvent.click(screen.getByRole("button",{name:"出行规划"}));
    expect(screen.getByText("小路")).toBeVisible();
    expect(screen.getByText("小算")).toBeVisible();
    fireEvent.click(screen.getByRole("button",{ name: "带着示例进入 Joi" }));
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({id:"travel"}));
    expect((complete.mock.calls[0]?.[0] as {example:string}).example).toContain("杭州");
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
  });

  it("logs a LAN browser in and exposes a clear authentication failure", async () => {
    const api = new DigitalLifeApi("");
    vi.spyOn(api, "login").mockRejectedValueOnce(new ApiError("login_invalid", "密码不正确", 401)).mockResolvedValue({ csrfToken: "csrf" });
    const authenticated = vi.fn();
    render(<AccessScreen api={api} onAuthenticated={authenticated} />);
    fireEvent.change(screen.getByLabelText("管理密码"), { target: { value: "wrong-password" } });
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(await screen.findByRole("alert")).toHaveTextContent("密码不正确");
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    await waitFor(() => expect(authenticated).toHaveBeenCalledOnce());
  });

  it("keeps setup failures actionable and allows skipping the model network step", async () => {
    const api = new DigitalLifeApi("");
    vi.spyOn(api, "listPartners").mockResolvedValue({items:[]});
    vi.spyOn(api, "setup").mockRejectedValueOnce(new ApiError("save_failed", "密码无法保存", 500)).mockResolvedValue(undefined);
    vi.spyOn(api, "createModelSource").mockResolvedValue({ ...readySource, status: "DRAFT" });
    vi.spyOn(api, "validateModelSource").mockResolvedValue({ ...readySource, reasonCode: "auth_failed", status: "DEGRADED" });
    vi.spyOn(api, "joiRuntime").mockResolvedValue({ configured: false, status: "NOT_CONFIGURED" });
    const complete = vi.fn();
    render(<SetupJourney api={api} onComplete={complete} />);
    fireEvent.change(screen.getByLabelText("管理密码"), { target: { value: "long-password" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "long-password" } });
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(await screen.findByRole("alert")).toHaveTextContent("密码无法保存");
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(await screen.findByRole("heading",{name:"连接一个模型"})).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name:"返回" }));
    fireEvent.click(screen.getByRole("button", { name:"继续" }));
    fireEvent.click(screen.getByRole("button", { name: "连接 Kimi" }));
    fireEvent.click(screen.getByRole("button", { name: "开放平台 API" }));
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "test-key" } });
    fireEvent.submit(formFor(screen.getByLabelText("API Key")));
    expect(await screen.findByText(/API Key 与所选接入方案不匹配/u)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "稍后连接" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "稍后连接" }));
    expect(complete).toHaveBeenCalledOnce();
  });

  it("uses generic recovery copy for unexpected login and setup failures", async () => {
    const loginApi = new DigitalLifeApi("");
    vi.spyOn(loginApi, "login").mockRejectedValue(new Error("unexpected"));
    const login = render(<AccessScreen api={loginApi} onAuthenticated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("管理密码"), { target: { value: "long-password" } });
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(await screen.findByRole("alert")).toHaveTextContent("没验证成功");
    login.unmount();

    const setupApi = new DigitalLifeApi("");
    vi.spyOn(setupApi, "setup").mockRejectedValue(new Error("unexpected"));
    render(<SetupJourney api={setupApi} onComplete={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("管理密码"), { target: { value: "long-password" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "long-password" } });
    fireEvent.submit(formFor(screen.getByLabelText("管理密码")));
    expect(await screen.findByRole("alert")).toHaveTextContent("密码没存上");
  });
});
