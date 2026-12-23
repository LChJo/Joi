import { setDesktopTestLocale } from "./locale";
import { _electron as electron, expect, test } from "@playwright/test";

test("workspace selection keeps the original question and waits for confirmation after group creation", async () => {
  const application = await electron.launch({ args: ["."], env: { ...process.env, JOI_TEST: "1" } });
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toContain("joi-e2e");
    const page = await application.firstWindow();
    await setDesktopTestLocale(page, "zh-CN");
    let pending = true;
    const rooms=Array.from({length:12},(_,index)=>({workbenchId:`news-${String(index)}`,name:`资讯调研 ${String(index)}`,scopeSummary:"资讯与趋势调研。",updatedAt:new Date().toISOString(),partnerIds:[],archived:false}));
    const requests: Record<string, unknown>[] = [];
    await page.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      let body: unknown = { items: [] };
      if (url.pathname === "/api/v1/auth/status") body = { configured: true };
      else if (url.pathname === "/api/v1/auth/bootstrap") body = { csrfToken: "disposable-choice-csrf" };
      else if (url.pathname === "/api/v1/diagnostics") body = {};
      else if (url.pathname === "/api/v1/joi") body = {
        workbenchChanges: [], partners: [], modelSources: [], work: [], runtime: { configured: true, status: "READY" },
        workbenches:rooms,
      };
      else if(url.pathname==="/api/v1/joi/runtime")body={configured:true,status:"READY"};
      else if(url.pathname==="/api/v1/desktop-chat"&&route.request().method()==="GET")body={groups:rooms,goals:[],messages:[],reports:[]};
      else if (url.pathname === "/api/v1/joi/home-feed") body = { goals: [], thinking: [], unassignedActions: pending ? [{
        inputId: "choice", acceptedAt: new Date().toISOString(), status: "CLARIFICATION_REQUIRED",
        clarificationReasonCode: "workbench_selection_invalid", questionId: "q1", questionVersion: 1,
        workbenchProposal: { name: "joi 工程维护工坊", projectLabel: "joi", scopeSummary: "源码及工程文档维护。" },
      }] : [] };
      else if (url.pathname==="/api/v1/desktop-chat" && route.request().method()==="POST"){
        const draft=route.request().postDataJSON() as Record<string,unknown>;
        requests.push(draft);
        rooms.push({workbenchId:"created",name:"维护工坊",scopeSummary:"维护文档",updatedAt:new Date().toISOString(),partnerIds:[],archived:false});
        body={requestId:"create",kind:"created",workbenchId:"created",createdAt:new Date().toISOString(),input:"维护工程"};
      } else if (url.pathname==="/api/v1/joi/messages/choice/clarify"){
        requests.push(route.request().postDataJSON() as Record<string,unknown>);
        pending=false;
        body={inputId:"choice",status:"PENDING",acceptedAt:new Date().toISOString()};
      }
      await route.fulfill({ json: body });
    });
    await page.reload();
    const choose=page.getByRole("button",{name:"选择群聊",exact:true});
    const dialog=page.getByRole("dialog");
    await expect(choose).toBeVisible();
    await expect(dialog).not.toBeVisible();
    await choose.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(choose).toBeVisible();
    await choose.click();
    for(const size of [{width:1280,height:900},{width:768,height:640}]){
      await page.setViewportSize(size);
      const search=dialog.getByRole("searchbox");
      await search.fill("资讯调研 11");
      await expect(dialog.getByText("资讯调研 11",{exact:true})).toBeInViewport();
      await expect(dialog.getByText("资讯调研 1",{exact:true})).toHaveCount(0);
      await expect(dialog.getByRole("button",{name:"新建群聊"})).toBeInViewport();
      expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    }
    await page.screenshot({path:"test-results/workbench-choice.png"});
    await dialog.getByRole("button",{name:"新建群聊"}).click();
    const input=page.getByRole("textbox",{name:"描述群聊"});
    await expect(input).toHaveValue(/joi 工程维护工坊/u);
    await input.fill("维护工程");
    await page.keyboard.press("Escape");
    await page.locator(".joi-question").getByRole("button",{name:"新建群聊"}).click();
    await expect(input).toHaveValue("维护工程");
    expect(requests).toHaveLength(0);
    await page.screenshot({path:"test-results/workbench-manual.png"});
    await page.getByRole("button",{name:"创建群聊"}).click();
    const confirm=page.getByRole("button",{name:"分发到该群"});
    await expect(confirm).toBeVisible();
    await expect(page.locator(".joi-question")).toContainText("维护工坊");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({intent:"CREATE",text:"维护工程"});
    await confirm.click();
    await expect(confirm).toHaveCount(0);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({workbenchId:"created",questionId:"q1",questionVersion:1});
  } finally { await application.close(); }
});
