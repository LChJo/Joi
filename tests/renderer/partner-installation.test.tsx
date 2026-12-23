// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { PartnerDto } from "../../src/shared/joi";
import { DigitalLifeApi } from "../../src/renderer/api";
import { PartnerPage } from "../../src/renderer/PartnerPage";

const partner = (id: string): PartnerDto => ({
  partnerId: id, partnerRevisionId: `${id}-revision`, displayName: `Installed ${id}`, capabilities: [],
  createdBy: "joi", engine: "pi-core", inFlightCount: 0, kind: "local-pi", knowledgeDocCount: 0,
  lifecyclePolicy: "DRAIN", promptConfigured: true, registryRevision: 1, skills: [], status: "ACTIVE", tools: [],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}
function setup() {
  const api = new DigitalLifeApi("");
  let items: PartnerDto[] = [];
  const list = vi.spyOn(api, "listPartners").mockImplementation(() => Promise.resolve({ items: [...items] }));
  const sourceRead = vi.spyOn(api, "listModelSources").mockResolvedValue({ items: [] });
  vi.spyOn(api, "engineCatalog").mockResolvedValue({ items: [] });
  return { api, sourceRead, list, setItems: (next: PartnerDto[]) => { items = next; } };
}

describe("partner catalog synchronization", () => {
  it("loads partners independently of failed or slow model-source reads", async () => {
    const fixture = setup();
    fixture.setItems([partner("one")]);
    fixture.sourceRead.mockRejectedValue(new Error("private source failure"));
    vi.spyOn(fixture.api, "testPartnerModel").mockResolvedValue({ partnerId: "one", status: "READY", testedAt: "2026-10-21T00:00:00.000Z" });
    render(<PartnerPage api={fixture.api} />);
    expect(await screen.findByText("Installed one")).toBeInTheDocument();
    expect(screen.getByText(/模型配置状态暂不可核验/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "测试模型" }));
    expect(await screen.findByText("模型可用")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Installed one 更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    expect(screen.getByText(/模型配置状态暂不可核验/u)).toBeInTheDocument();
  });

  it("finishes catalog synchronization while the model-source request is still pending", async () => {
    const fixture = setup();
    const sources = deferred<Awaited<ReturnType<DigitalLifeApi["listModelSources"]>>>();
    fixture.sourceRead.mockReturnValue(sources.promise);
    fixture.setItems([partner("one")]);
    render(<PartnerPage api={fixture.api} />);
    expect(await screen.findByText("Installed one")).toBeInTheDocument();
    await act(async () => { sources.resolve({ items: [] }); await sources.promise; });
  });

  it("retries a failed catalog read independently of starter installation", async () => {
    const fixture = setup();
    fixture.setItems([partner("two")]);
    fixture.list.mockRejectedValueOnce(new Error("private list failure"));
    render(<PartnerPage api={fixture.api} />);
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    expect(await screen.findByText("Installed two")).toBeInTheDocument();
  });
});
