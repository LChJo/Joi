// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ApiError, DigitalLifeApi } from "../../src/renderer/api.js";
import { ConsoleApp, RemoteAccessSettings, SettingsPanel, SystemPanel } from "../../src/renderer/Console.js";
import type { DiagnosticsDto } from "../../src/renderer/types";
import { JoiSkillSettings } from "../../src/renderer/JoiSkillSettings";
import type { DesktopUpdateStatus } from "../../src/shared/desktop-update.js";

const diagnostics: DiagnosticsDto = {
  agents: { connections: 0 },
  database: { integrity: "ok", journalMode: "wal", state: "ok" },
  runtime: { pendingOutbox: 0 },
  schemaVersion: 26,
  sse: { events: 0 },
  storage: { artifactsBytes: 0, backupsBytes: 0, databaseBytes: 0, diskAvailableBytes: 1, state: "ok" },
  web: { sessions: 1 },
};

const runtimeSettings = {
  lan: {
    address: "192.168.1.20",
    availableAddresses: [{ address: "192.168.1.20", available: true }],
    effective: { status: "disabled" as const },
    enabled: false,
    port: 43130,
    riskAccepted: false,
  },
  launchAtLogin: false,
};

function mockOperations(api: DigitalLifeApi) {
  vi.spyOn(api, "listBackups").mockResolvedValue({
    items: [{ backupId: "backup_1", createdAt: "2026-07-30T10:00:00.000Z", databaseBytes: 1_048_576, manifestHash: "a".repeat(64), schemaVersion: 26 }],
  });
  const listSessions = vi.spyOn(api, "listSessions").mockResolvedValue({
    items: [
      { createdAt: "2026-07-30T09:00:00.000Z", current: true, deviceId: "device_1", ipSummary: "", kind: "desktop", lastActivityAt: "2026-07-30T10:00:00.000Z" },
      { createdAt: "2026-07-30T09:00:00.000Z", current: false, deviceId: "device_2", ipSummary: "", kind: "lan", lastActivityAt: "2026-07-30T10:00:00.000Z" },
      { createdAt: "2026-07-30T09:00:00.000Z", current: false, deviceId: "device_3", ipSummary: "", kind: "desktop", lastActivityAt: "2026-07-30T10:00:00.000Z" },
    ],
  });
  vi.spyOn(api, "settings").mockResolvedValue(runtimeSettings);
  vi.spyOn(api, "remoteAccessStatus").mockResolvedValue({
    devices: [], enabled: false, hostId: "host-test", relayAuthenticationConfigured: false,
    relayUrl: "", status: "disabled",
  });
  vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
  return { listSessions };
}

describe("settings panel", () => {
  it("keeps the language selector beside the page title across settings tabs", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    await screen.findByRole("button", { name: "添加网络" });
    const language = screen.getByRole("combobox", { name: "语言" });
    const header = screen.getByRole("heading", { name: "joi 的设置" }).closest("header");
    expect(header).toContainElement(language);
    expect(screen.getByRole("tabpanel")).not.toContainElement(language);
    fireEvent.click(screen.getByRole("tab", { name: "安全" }));
    expect(screen.getByRole("combobox", { name: "语言" })).toBe(language);
    expect(header).toContainElement(language);
  });

  it("explains missing Skills, supports search and preserves draft selection during refresh", async () => {
    const api = new DigitalLifeApi("");
    vi.spyOn(api, "settings").mockResolvedValue({ ...runtimeSettings, joiSkills: ["agents/missing"] });
    const catalog = vi.spyOn(api, "engineSkills").mockResolvedValue({ items: [{ id: "agents/example", displayName: "example" }] });
    const save = vi.spyOn(api, "updateSettings").mockRejectedValue(new Error("private failure"));
    render(<JoiSkillSettings api={api} />);
    await screen.findByRole("button", { name: "移除 agents/missing" });
    expect(screen.getByRole("button", { name: "保存技能选择" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "移除 agents/missing" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /example/ }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "absent" } });
    expect(screen.getByText("没有匹配的技能。")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "example" } });
    fireEvent.click(screen.getByRole("button", { name: "刷新技能目录" }));
    await screen.findByText("技能目录已刷新，未保存的选择已保留。");
    expect(screen.getByRole("checkbox", { name: /example/ })).toBeChecked();
    expect(catalog).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "保存技能选择" }));
    await screen.findByText("没能保存技能选择，请重试。");
    expect(save).toHaveBeenCalledWith({ joiSkills: ["agents/example"] });
    expect(screen.getByRole("checkbox", { name: /example/ })).toBeChecked();
  });

  it("retries catalog failures and explains an empty catalog", async () => {
    const api = new DigitalLifeApi("");
    vi.spyOn(api, "settings").mockResolvedValue(runtimeSettings);
    vi.spyOn(api, "engineSkills").mockRejectedValueOnce(new Error("private path")).mockResolvedValue({ items: [] });
    render(<JoiSkillSettings api={api} />);
    await screen.findByText("没能读取技能目录，请重试。");
    expect(screen.queryByRole("button", { name: "保存技能选择" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "刷新技能目录" }));
    await screen.findByText("还没有发现可用技能。安装 Skill 后刷新目录。");
    expect(screen.getByRole("button", { name: "保存技能选择" })).toBeEnabled();
  });

  it("selects main Joi Skills and persists an explicit empty selection", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    vi.spyOn(api, "engineSkills").mockResolvedValue({ items: [{ id: "agents/lark-project", displayName: "lark-project" }] });
    const save = vi.spyOn(api, "updateSettings").mockResolvedValue({ ...runtimeSettings, joiSkills: ["agents/lark-project"] });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    const checkbox = await screen.findByRole("checkbox", { name: /lark-project/ });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "保存技能选择" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ joiSkills: ["agents/lark-project"] }));
    await screen.findByText("技能选择已保存，下次思考时生效。");
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "保存技能选择" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ joiSkills: [] }));
  });

  it("groups settings into accessible tabs with keyboard navigation", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);

    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["模型网络", "技能", "设备连接", "安全", "版本", "诊断"]);
    expect(screen.getByRole("tab", { name: "模型网络" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "模型网络" })).toBeInTheDocument();
    expect(screen.queryByText("其他设备访问")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "设备连接" }));
    expect(screen.getByRole("tabpanel", { name: "设备连接" })).toBeInTheDocument();
    expect(await screen.findByText("其他设备访问")).toBeInTheDocument();
    expect(screen.getByText("Joi 手机")).toBeInTheDocument();
    expect(screen.queryByText("管理密码与设备")).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("tab", { name: "设备连接" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "安全" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "安全" })).toHaveFocus();
    expect(await screen.findByText("管理密码与设备")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("tab", { name: "安全" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "诊断" })).toHaveFocus();
    expect(await screen.findByRole("heading", { name: "joi 的运行状态" })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("tab", { name: "版本" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "诊断" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "诊断" }), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "版本" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "版本" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "模型网络" })).toHaveFocus();
    fireEvent.click(screen.getByRole("tab", { name: "版本" }));
    expect(await screen.findByText("备份与恢复")).toBeInTheDocument();
  });

  it("shows update actions and the existing backup controls together", async () => {
    const api = new DigitalLifeApi("", true);
    mockOperations(api);
    const available = { currentVersion: "0.1.6", latestVersion: "0.1.7", mode: "restart", phase: "available" } as const;
    const readUpdate = vi.spyOn(api, "desktopUpdate").mockResolvedValue(available);
    const update = vi.spyOn(api, "updateDesktop").mockImplementation(({ action }) => {
      const next = { ...available, phase: action === "download" ? "ready" : "installing" } as const;
      readUpdate.mockResolvedValue(next);
      return Promise.resolve(next);
    });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(screen.getByRole("tab", { name: "版本" }));
    const panel = screen.getByRole("tabpanel", { name: "版本" });
    expect(panel).toContainElement(await screen.findByRole("heading", { name: "软件更新" }));
    expect(panel).toContainElement(await screen.findByRole("heading", { name: "备份与恢复" }));
    expect(screen.getByText("当前版本 v0.1.6")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    fireEvent.click(await screen.findByRole("button", { name: "重启并安装" }));
    await waitFor(() => expect(update.mock.calls).toEqual([[{ action: "download", version: "0.1.7" }], [{ action: "install", version: "0.1.7" }]]));
  });

  it("recovers a failed update status read and shows an official release for manual download", async () => {
    const api = new DigitalLifeApi("", true);
    mockOperations(api);
    const releaseUrl = "https://github.com/LChJo/Joi/releases/tag/v0.1.7";
    vi.spyOn(api, "desktopUpdate").mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
      currentVersion: "0.1.6", latestVersion: "0.1.7", mode: "manual", phase: "available", releaseUrl,
    });
    const update = vi.spyOn(api, "updateDesktop").mockRejectedValue(new Error("offline"));
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(screen.getByRole("tab", { name: "版本" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("未能获取更新状态");
    fireEvent.click(screen.getByRole("button", { name: "再试一次" }));
    expect(await screen.findByRole("link", { name: "发布说明" })).toHaveAttribute("href", releaseUrl);
    expect(screen.getByText("此版本没有适用于当前系统与架构的安装包。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下载更新" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("未能获取更新状态");
    expect(update).toHaveBeenCalledWith({ action: "check" });
  });

  it("polls a Mac download and offers the verified disk image when ready", async () => {
    vi.useFakeTimers();
    try {
      const api = new DigitalLifeApi("", true);
      mockOperations(api);
      const release = { currentVersion: "0.1.6", latestVersion: "0.1.7", mode: "open" } as const;
      vi.spyOn(api, "desktopUpdate")
        .mockResolvedValueOnce({ ...release, phase: "downloading", progress: { bytes: 32 } })
        .mockResolvedValueOnce({ ...release, phase: "downloading", progress: { bytes: 48, totalBytes: 128 } })
        .mockResolvedValue({ ...release, phase: "ready" });
      const view = render(<SettingsPanel api={api} diagnostics={diagnostics} />);
      fireEvent.click(screen.getByRole("tab", { name: "版本" }));

      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByRole("progressbar")).not.toHaveAttribute("value");
      await act(() => vi.advanceTimersByTimeAsync(750));
      expect(screen.getByRole("progressbar")).toHaveAttribute("value", "48");
      await act(() => vi.advanceTimersByTimeAsync(750));
      expect(screen.getByRole("button", { name: "打开磁盘镜像" })).toBeEnabled();
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it.each<{ status: DesktopUpdateStatus; message: string; canCheck: boolean }>([
    { status: { currentVersion: "0.1.6", mode: "disabled", phase: "idle" }, message: "请使用已安装的 Joi 桌面版检查更新。", canCheck: false },
    { status: { currentVersion: "0.1.6", mode: "restart", phase: "current" }, message: "当前已是最新版本。", canCheck: true },
    { status: { currentVersion: "0.1.6", mode: "restart", phase: "unpublished" }, message: "GitHub 暂无稳定版发布。", canCheck: true },
  ])("shows update state $status.phase and its supported actions", async ({ status, message, canCheck }) => {
    const api = new DigitalLifeApi("", true);
    mockOperations(api);
    vi.spyOn(api, "desktopUpdate").mockResolvedValue(status);
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(screen.getByRole("tab", { name: "版本" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下载更新" })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "检查更新" })).toHaveLength(canCheck ? 1 : 0);
  });

  it("configures native relay access, generates a QR code and revokes paired phones", async () => {
    const api = new DigitalLifeApi("");
    const status = {
      devices: [{ createdAt: "2026-08-26T00:00:00.000Z", deviceId: "device-1", lastSeenAt: "2026-08-26T00:10:00.000Z", name: "Joi Android" }],
      enabled: true, hostId: "host-1", relayAuthenticationConfigured: true,
      relayUrl: "https://cudex.joilab.top", status: "connected" as const,
    };
    vi.spyOn(api, "remoteAccessStatus").mockResolvedValue(status);
    const update = vi.spyOn(api, "updateRemoteAccess").mockResolvedValue(status);
    const pairing = vi.spyOn(api, "createRemotePairing").mockResolvedValue({ ...status, pairing: {
      expiresAt: "2026-08-26T00:20:00.000Z", pairingId: "pair-1",
      qrUrl: "joi://pair?v=1&host=host-1&pairing=pair-1&device=device-1&secret=hidden&ticket=e30",
    } });
    const revoke = vi.spyOn(api, "revokeRemoteDevice").mockResolvedValue({ ...status, devices: [] });

    render(<RemoteAccessSettings api={api} />);
    expect(await screen.findByText("手机链路已就绪")).toBeInTheDocument();
    expect(screen.getByText("Joi Android")).toBeInTheDocument();
    expect(screen.queryByText("hidden")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("iroh 中继地址"), { target: { value: "https://new.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "保存远程设置" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, relayUrl: "https://new.example.com" })));
    fireEvent.click(screen.getByRole("button", { name: "生成绑定二维码" }));
    await waitFor(() => expect(pairing).toHaveBeenCalledOnce());
    expect(await screen.findByLabelText("Joi Android App 绑定二维码")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除 Joi Android" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("device-1"));
  });

  it("refreshes a transient remote connection status and stops polling once connected", async () => {
    const api = new DigitalLifeApi("");
    const disabled = {
      devices: [], enabled: false, hostId: "host-refresh", relayAuthenticationConfigured: false,
      relayUrl: "", status: "disabled" as const,
    };
    const connecting = {
      ...disabled, enabled: true, relayAuthenticationConfigured: true,
      relayUrl: "https://relay.example.com", status: "connecting" as const,
    };
    const connected = { ...connecting, status: "connected" as const };
    const readStatus = vi.spyOn(api, "remoteAccessStatus")
      .mockResolvedValueOnce(disabled)
      .mockResolvedValueOnce(connected);
    vi.spyOn(api, "updateRemoteAccess").mockResolvedValue(connecting);

    render(<RemoteAccessSettings api={api} />);
    expect(await screen.findByText("尚未开启")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("允许已绑定的 Joi Android App 连接"));
    fireEvent.change(screen.getByLabelText("iroh 中继地址"), { target: { value: "https://relay.example.com" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存远程设置" }));
      await Promise.resolve();
    });
    expect(screen.getByText("正在建立安全链路")).toBeInTheDocument();

    expect(await screen.findByText("手机链路已就绪", {}, { timeout: 2_500 })).toBeInTheDocument();
    expect(readStatus).toHaveBeenCalledTimes(2);

    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(readStatus).toHaveBeenCalledTimes(2);
  });

  it("toggles LAN access in place and keeps prerequisite errors actionable", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const update = vi.spyOn(api, "updateSettings").mockResolvedValue({ ...runtimeSettings, restartRequired: false });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(await screen.findByRole("tab", { name: "设备连接" }));

    const enabled = await screen.findByRole<HTMLInputElement>("checkbox", { name: "允许局域网设备访问" });
    expect(enabled.checked).toBe(false);
    fireEvent.click(enabled);
    expect(enabled.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("请先确认局域网明文连接风险。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("validates the LAN address and port before sending settings", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const update = vi.spyOn(api, "updateSettings").mockResolvedValue({ ...runtimeSettings, restartRequired: false });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(await screen.findByRole("tab", { name: "设备连接" }));
    const enabled = await screen.findByRole<HTMLInputElement>("checkbox", { name: "允许局域网设备访问" });
    fireEvent.click(enabled);
    fireEvent.change(screen.getByLabelText("访问端口"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("访问端口必须在 1024 到 65535 之间。", {}, { timeout: 4_000 })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("访问端口"), { target: { value: "43130" } });
    fireEvent.change(screen.getByLabelText("这台电脑的局域网地址"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("请先选择这台电脑的局域网地址。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("shows blocked, pending and disabled runtime outcomes after hot updates", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const update = vi.spyOn(api, "updateSettings")
      .mockResolvedValueOnce({ ...runtimeSettings, lan: { ...runtimeSettings.lan, enabled: true, riskAccepted: true, effective: { status: "blocked", reasonCode: "lan_bind_failed", message: "unapproved private bind detail" } }, restartRequired: false })
      .mockResolvedValueOnce({ ...runtimeSettings, lan: { ...runtimeSettings.lan, enabled: true, riskAccepted: true, effective: { address: "192.168.1.20", port: 43130, status: "listening", url: "http://192.168.1.20:43130", pending: { address: "10.0.0.7", port: 43131, reasonCode: "lan_bind_failed" } } }, restartRequired: false })
      .mockResolvedValueOnce({ ...runtimeSettings, restartRequired: false });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(await screen.findByRole("tab", { name: "设备连接" }));
    const enabled = await screen.findByRole<HTMLInputElement>("checkbox", { name: "允许局域网设备访问" });
    fireEvent.click(enabled);
    fireEvent.click(screen.getByLabelText("我明白同一网络中的其他人可能看到未加密的连接内容"));
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("设置已保存，但当前地址或端口暂时无法监听；本机访问仍可用。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(screen.getByText("LAN 监听器暂时无法绑定所选地址和端口。", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("unapproved private bind detail")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("设置已保存，但新地址暂未应用，当前仍保留原监听。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(screen.getByText("当前仍在 192.168.1.20:43130 监听，新配置等待应用")).toBeInTheDocument();

    fireEvent.click(enabled);
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("设置已保存，局域网访问已关闭。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(update).toHaveBeenCalledTimes(3);
  });

  it("refreshes address candidates and preserves a stale selected address as unavailable", async () => {
    const api = new DigitalLifeApi("");
    const staleSettings = { ...runtimeSettings, lan: { ...runtimeSettings.lan, address: "192.168.1.99" } };
    const operations = mockOperations(api);
    operations.listSessions.mockResolvedValue({ items: [] });
    const settings = vi.spyOn(api, "settings").mockResolvedValueOnce(staleSettings).mockResolvedValueOnce({ ...staleSettings, lan: { ...staleSettings.lan, availableAddresses: [{ address: "10.0.0.7", available: true }] } }).mockRejectedValueOnce(new Error("offline"));
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(await screen.findByRole("tab", { name: "设备连接" }));
    expect(await screen.findByRole("option", { name: "192.168.1.99（当前不可用）" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "刷新地址" }));
    expect(await screen.findByRole("option", { name: "10.0.0.7" })).toBeInTheDocument();
    expect(await screen.findByText("局域网地址列表已刷新。", {}, { timeout: 4_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "刷新地址" }));
    expect(await screen.findByText("没能刷新局域网地址。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(settings).toHaveBeenCalledTimes(3);
  });

  it("saves LAN settings immediately and labels session devices", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const update = vi.spyOn(api, "updateSettings").mockResolvedValue({ ...runtimeSettings, lan: { ...runtimeSettings.lan, enabled: true, effective: { address: "192.168.1.20", port: 43130, status: "listening", url: "http://192.168.1.20:43130" } }, restartRequired: false });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);

    fireEvent.click(screen.getByRole("tab", { name: "安全" }));
    expect(await screen.findByText(/当前设备/u, {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(screen.getByText(/另一台本机窗口/u)).toBeInTheDocument();
    expect(screen.getByText(/局域网设备 2/u)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "设备连接" }));
    fireEvent.click(await screen.findByLabelText("允许局域网设备访问", {}, { timeout: 4_000 }));
    fireEvent.click(screen.getByLabelText("我明白同一网络中的其他人可能看到未加密的连接内容"));
    fireEvent.click(await screen.findByRole("button", { name: "保存访问设置" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      lan: { address: "192.168.1.20", enabled: true, port: 43130, riskAccepted: true },
      launchAtLogin: false,
    }));
    expect(await screen.findByText("设置已保存，局域网访问已立即生效。", {}, { timeout: 4_000 })).toBeInTheDocument();
  });

  it("shows at most the ten most recently active sessions", async () => {
    const api = new DigitalLifeApi("");
    const { listSessions } = mockOperations(api);
    listSessions.mockResolvedValue({
      items: Array.from({ length: 12 }, (_, index) => ({
        createdAt: "2026-08-03T00:00:00.000Z",
        current: index === 0,
        deviceId: `device_${String(index + 1)}`,
        ipSummary: "",
        kind: index === 0 ? "desktop" as const : "lan" as const,
        lastActivityAt: new Date(Date.UTC(2026, 7, 3, 12, 0, 0) - index * 60_000).toISOString(),
      })),
    });
    const { container } = render(<SettingsPanel api={api} diagnostics={diagnostics} />);

    fireEvent.click(screen.getByRole("tab", { name: "安全" }));
    expect(await screen.findByText(/当前设备/u, {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(container.querySelectorAll(".session-list > span")).toHaveLength(10);
    expect(screen.queryByText(/局域网设备 11/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/局域网设备 12/u)).not.toBeInTheDocument();
  });

  it("surfaces API error messages and generic failures when saving settings", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const update = vi.spyOn(api, "updateSettings").mockRejectedValue(new ApiError("settings_invalid", "端口不合法。", 400));
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);
    fireEvent.click(screen.getByRole("tab", { name: "设备连接" }));
    fireEvent.click(await screen.findByRole("button", { name: "保存访问设置" }, { timeout: 4_000 }));
    expect(await screen.findByText("端口不合法。", {}, { timeout: 4_000 })).toBeInTheDocument();

    update.mockRejectedValue(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));
    expect(await screen.findByText("设置未保存。", {}, { timeout: 4_000 })).toBeInTheDocument();
  });

  it("changes the admin password and creates backups", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const changePassword = vi.spyOn(api, "changePassword").mockResolvedValue(undefined);
    const createBackup = vi.spyOn(api, "createBackup").mockResolvedValue({
      backupId: "backup_2", createdAt: "2026-07-30T11:00:00.000Z", databaseBytes: 2_097_152, manifestHash: "b".repeat(64), schemaVersion: 26,
    });
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);

    fireEvent.click(screen.getByRole("tab", { name: "安全" }));
    fireEvent.change(await screen.findByLabelText("当前密码", {}, { timeout: 4_000 }), { target: { value: "current-pass-1" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "next-pass-22" } });
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    await waitFor(() => expect(changePassword).toHaveBeenCalledWith("current-pass-1", "next-pass-22"));
    expect(await screen.findByText("管理密码已更新，其他设备需要重新登录。", {}, { timeout: 4_000 })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "版本" }));
    fireEvent.click(screen.getByRole("button", { name: "创建备份" }));
    await waitFor(() => expect(createBackup).toHaveBeenCalledOnce());
    expect(await screen.findByText("备份已完成，joi 检查过了。", {}, { timeout: 4_000 })).toBeInTheDocument();
  });

  it("reports API and generic failures when changing the password", async () => {
    const api = new DigitalLifeApi("");
    mockOperations(api);
    const changePassword = vi.spyOn(api, "changePassword").mockRejectedValue(new ApiError("password_invalid", "当前密码不对。", 400));
    render(<SettingsPanel api={api} diagnostics={diagnostics} />);

    fireEvent.click(screen.getByRole("tab", { name: "安全" }));
    fireEvent.change(await screen.findByLabelText("当前密码", {}, { timeout: 4_000 }), { target: { value: "wrong-pass-1" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "next-pass-22" } });
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    expect(await screen.findByText("当前密码不对。", {}, { timeout: 4_000 })).toBeInTheDocument();

    changePassword.mockRejectedValue(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    expect(await screen.findByText("密码没更新。", {}, { timeout: 4_000 })).toBeInTheDocument();
  });

  it("renders diagnostic warnings and confirms an emergency stop", async () => {
    const api = new DigitalLifeApi("");
    const emergencyStopAll = vi.spyOn(api, "emergencyStopAll").mockResolvedValue(undefined);
    const unhealthy: DiagnosticsDto = {
      ...diagnostics,
      agents: { connections: 2, activeInvocations: 1 },
      database: { integrity: "failed", journalMode: "delete", state: "error" },
      runtime: { activeWakes: 1, enabledSchedules: 2, pendingOutbox: 3, scheduledAlarms: 4, staleWakeTurns: 2 },
      web: { lan: { status: "error" }, loopback: { status: "listening" }, sessions: 2 },
    };
    render(<SystemPanel api={api} diagnostics={unhealthy} interactions={[{ createdAt: "2026-08-01T00:00:00.000Z", interactionId: "interaction-1", invocationId: "invocation-1", kind: "input-required", prompt: "需要确认", status: "PENDING" }]} />);
    expect(screen.getByText("数据有问题")).toBeInTheDocument();
    expect(screen.getByText("2 次行动需要确认")).toBeInTheDocument();
    expect(screen.getByText("暂时无法开放")).toBeInTheDocument();
    expect(screen.getByText("1 项待处理")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "紧急暂停全部工作" }));
    await waitFor(() => expect(emergencyStopAll).toHaveBeenCalledOnce());
    expect(await screen.findByText("所有工作已紧急暂停，未确认的搭档过程仍会保留。", {}, { timeout: 4_000 })).toBeInTheDocument();
  });

  it("runs database integrity only from the explicit diagnostic action", async () => {
    const api = new DigitalLifeApi("");
    const check = vi.spyOn(api, "checkDatabaseIntegrity").mockResolvedValue({ checkedAt: "2026-09-29T03:01:00.000Z", checking: false, status: "ok" });
    render(<SystemPanel api={api} diagnostics={diagnostics} interactions={[]} onIntegrityCheck={() => api.checkDatabaseIntegrity().then(() => undefined)} />);

    expect(check).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重新检查本机数据" }));
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
  });

  it("keeps technical counters behind an optional diagnostics disclosure", () => {
    render(<SystemPanel diagnostics={{ ...diagnostics, schemaVersion: 119, runtime: { pendingOutbox: 5 }, sse: { events: 100 } }} interactions={[]} />);
    const details = screen.getByText("技术详情").closest("details");
    expect(details).not.toHaveAttribute("open");
    expect(details).toContainElement(screen.getByText("v119"));
    expect(details).toContainElement(screen.getByText("状态更新"));
    expect(screen.getByText("本机数据").closest("details")).toBeNull();
  });

  it("labels pending and unknown integrity states and reports a failed manual check", async () => {
    const api = new DigitalLifeApi("");
    const onIntegrityCheck = vi.fn().mockRejectedValue(new Error("private failure"));
    const view = render(<SystemPanel api={api} diagnostics={{
      ...diagnostics,
      database: { integrity: "unknown", integrityChecking: true, journalMode: "wal", state: "open" },
    }} interactions={[]} onIntegrityCheck={onIntegrityCheck} />);

    expect(screen.getByText("检查中")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新检查本机数据" })).toBeDisabled();
    view.rerender(<SystemPanel api={api} diagnostics={{
      ...diagnostics,
      database: { integrity: "unknown", integrityChecking: false, journalMode: "wal", state: "open" },
    }} interactions={[]} onIntegrityCheck={onIntegrityCheck} />);
    expect(screen.getByText("尚未检查")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重新检查本机数据" }));
    expect(await screen.findByText("本机数据检查暂时无法完成。")).toBeInTheDocument();
    expect(onIntegrityCheck).toHaveBeenCalledOnce();
  });
});

describe("console shell", () => {
  it("surfaces state load failures with a retry affordance", async () => {
    const api = new DigitalLifeApi("");
    vi.spyOn(api, "listInteractions").mockRejectedValue(new Error("offline"));
    vi.spyOn(api, "diagnostics").mockRejectedValue(new Error("offline"));
    render(<ConsoleApp api={api} />);
    expect(await screen.findByText("没能整理出最新状态。", {}, { timeout: 4_000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新连接状态更新" })).toBeInTheDocument();
  });
});
