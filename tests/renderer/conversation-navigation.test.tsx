// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DigitalLifeApi } from "../../src/renderer/api";
import { ConsoleApp } from "../../src/renderer/Console";

it("CHAT-01 J03 J04 J08 moves a direct task into the group and keeps its independent draft across navigation and resizes", async () => {
  const api = new DigitalLifeApi("",true);
  const group = { workbenchId:"room",name:"产品研究",scopeSummary:"",updatedAt:"2026-08-02",partnerIds:[],archived:false };
  vi.spyOn(api,"listInteractions").mockResolvedValue({ items: [] });
  vi.spyOn(api,"joiRuntime").mockResolvedValue({configured:true,status:"READY"});
  vi.spyOn(api,"joiSnapshot").mockResolvedValue({ workbenches:[group],workbenchChanges: [],partners: [],modelSources: [],runtime: { configured: true,status: "READY" },work: [] });
  vi.spyOn(api,"joiHomeFeed").mockResolvedValue({ goals: [],thinking: [],unassignedActions: [] });
  vi.spyOn(api,"desktopChat").mockResolvedValue({groups:[group],goals:[],messages:[],reports:[]});
  vi.spyOn(api,"listWorkbenches").mockResolvedValue({items:[group]});
  for (const name of ["listModelSources","listPartners","listConversations"] as const) vi.spyOn(api,name).mockResolvedValue({ items: [] });
  // A subscription holds its next revision until a progress event arrives.
  const stopProgress = vi.fn();
  vi.spyOn(api,"watchJoiProgress").mockReturnValue(stopProgress);
  vi.spyOn(api,"request").mockResolvedValue({ items: [] });
  const page = render(<ConsoleApp api={api} />);
  const originalWidth = window.innerWidth;
  try {
    const nav = await screen.findByRole("complementary",{name:"聊天"});
    const home=within(nav).getByRole("button",{name:"和 Joi 聊聊"});
    const room=await within(nav).findByRole("button",{name:"产品研究"});
    expect(home.compareDocumentPosition(room) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button",{name:"对话"})).toBeNull();
    const direct=()=>{
      fireEvent.click(room);
      fireEvent.click(screen.getByRole("button",{name:"本群对话设置"}));
      fireEvent.click(screen.getByRole("button",{name:/普通对话/u}));
    };
    direct();
    const field=()=>screen.getByRole("textbox",{name:"消息"});
    expect(screen.queryByRole("button",{name:"工作台"})).toBeNull();
    fireEvent.change(field(),{target:{value:"保留草稿"}});
    Object.defineProperty(window,"innerWidth",{configurable:true,value:720});fireEvent.resize(window);
    fireEvent.click(screen.getByRole("button",{name:"聊天列表"}));
    expect(document.querySelector("#shell")).toHaveClass("show-rail");
    fireEvent.click(home);
    expect(screen.getByRole("textbox",{name:"输入消息"})).toHaveValue("");
    fireEvent.click(screen.getByRole("button",{name:"聊天列表"}));
    direct();
    expect(field()).toHaveValue("保留草稿");
    expect(document.querySelector(".conversation-history")).toBeNull();
  } finally {
    page.unmount();
    Object.defineProperty(window,"innerWidth",{configurable:true,value:originalWidth});fireEvent.resize(window);
  }
  expect(stopProgress).toHaveBeenCalled();
});
