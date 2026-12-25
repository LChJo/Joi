/** Compare the approved offline prototypes with the production React entry points on synthetic data.
 * Run with Node from the repository root. A case name argument reruns just that pair. */
import { Buffer } from "node:buffer";
import process from "node:process";
import console from "node:console";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";
import { writeReview } from "./desktop-review.mjs";

const edge = [
  process.env.AGENT_BROWSER_EXECUTABLE_PATH,
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Microsoft/Edge/Application/msedge.exe"),
  process.env["ProgramFiles(x86)"] && join(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe"),
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/microsoft-edge",
].find((path) => path && /(?:msedge(?:\.exe)?|microsoft[ -]edge)$/iu.test(path) && existsSync(path));
if (!edge) throw new Error("Set AGENT_BROWSER_EXECUTABLE_PATH to Microsoft Edge.");
const bin =
  process.env.AGENT_BROWSER_BIN ??
  (process.platform === "win32"
    ? join(process.env.APPDATA, "npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe")
    : "agent-browser");
const env = { ...process.env, AGENT_BROWSER_EXECUTABLE_PATH: edge, AGENT_BROWSER_SESSION: "joi-visual-" + String(process.pid) };
const cli = promisify(execFile);
const ab = async (...args) => {
  const { stdout } = await cli(bin, [...args, "--json"], { env, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const result = JSON.parse(stdout);
  if (!result.success) throw new Error("Browser action failed: " + args[0]);
  return result.data;
};
const evaluate = async (source) => (await ab("eval", "-b", Buffer.from(source).toString("base64"))).result;
const wait = (selector) => ab("wait", selector);
const click = async (selector) => {
  await wait(selector);
  await ab("click", selector);
};
const weekly = ".group-item:first-child button.group";
const inGroup = async () => {
  if (await evaluate("innerWidth<=810")) await click("header .mobile");
  await click(weekly);
  await wait(".room-title");
};
const tool = (index) => async () => {
  await inGroup();
  await click(".group-tools button:nth-child(" + String(index) + ")");
};
const feature = (index) => async () => {
  await click(".feature-menu");
  await click("dialog button.row:nth-of-type(" + String(index) + ")");
};
const connect = async () => {
  for (const pos of [1, 2])
    await ab("fill", ".journey-password label:nth-of-type(" + String(pos) + ") input", "visual-test-only");
  await click(".journey-password .next");
  await wait(".api-grid");
};
const ready = async () => {
  await connect();
  await click(".api-choice[aria-label*=Kimi]");
  await click(".model-source-access-choices button:first-child");
  await wait("input[name=apiKey]");
  await ab("fill", "input[name=apiKey]", "visual-test-only");
  await click(".model-source-form button[type=submit]");
};
const standard = [1440, 920],
  medium = [1180, 760],
  compact = [960, 720],
  narrow = [390, 844];
// name, offline hash, synthetic seed, expected product selector, actions, viewport, query.
const foldSite = async () => {
  await click(".group[aria-label=官网改版]");
  await wait(".fold-now");
};
const viewDelivery = async () => {
  if (await evaluate("innerWidth <= 810")) await click("header .mobile");
  await click("button.group[aria-label=读者研究]");
  await click(".agent-progress .agent-conclusion");
  await wait(".member-conclusion .md-table-toolbar");
};
const viewMemberTools = async () => {
  await viewDelivery();
  await click(".member-conclusion > .actions button:first-child");
  await wait(".member-tools");
  await evaluate("document.querySelector('.desk-agent-log [role=log]').scrollTop = 0");
};
async function checkGroupSchedule(base, file) {
  const checkMenu = async () => {
    await ab("hover", ".room-title");
    await click(".room-title .item-more");
    await wait("#item-menu button");
    if (!(await evaluate(`[...document.querySelectorAll("#item-menu button")].map(el=>el.textContent.trim()).join(",")==="编辑,归档,删除"`)))
      throw new Error("Unexpected group menu actions");
  };
  const chooseTab = async () => {
    await ab("press", "Escape");
    await ab("hover", ".flow-item");
    await click(".flow-item .item-more");
    await wait("#item-menu button:nth-child(4)");
    await click("#item-menu button:nth-child(2)");
  };
  await ab("open", proto + "?capture=group-schedule#group/research");
  await checkMenu();
  await chooseTab();
  await wait("#plan select[name=goal]");
  if (!(await evaluate(`document.querySelector("#plan select[name=g]").value === "research" &&
    document.querySelector("#plan select[name=goal]").value === "survey"`))) throw new Error("Prototype linked task");
  await ab("open", proto + "?capture=plan#routines");
  await click("[data-do='plan']");
  if (!(await evaluate(`!document.querySelector("#plan select[name=g]").value &&
    document.querySelector("#plan select[name=goal]").disabled`))) throw new Error("Prototype must select a group first");
  await ab("select", "#plan select[name=g]", "research");
  if (!(await evaluate(`document.querySelector("#plan select[name=goal]").options[1].textContent==="读者选题投票"`)))
    throw new Error("Unexpected prototype task options");
  await ab("open", base + "?capture=group-schedule#joi");
  await click("button.group[aria-label=读者研究]");
  await checkMenu();
  await ab("screenshot", file("group-menu"));
  await chooseTab();
  await wait(".automation-editor select[name=targetGoalId]");
  await wait(".automation-preview li");
  if (!(await evaluate(`document.querySelector("select[name=workbenchId]").value === "research" &&
    document.querySelector("select[name=targetGoalId]").value === "survey" &&
    !document.querySelector("select[name=targetKind],select[name=preferredPartnerId],[role=alert]") &&
    document.documentElement.scrollWidth <= innerWidth`))) throw new Error("Task schedule target or layout");
  await ab("screenshot", file("linked-task"));
  await ab("open", base + "?capture=choose-group#joi");
  await feature(3)();
  await click(".desk-routines .pill.primary");
  await wait("select[name=targetGoalId]");
  if (!(await evaluate(`!document.querySelector("select[name=workbenchId]").value &&
    document.querySelector("select[name=targetGoalId]").disabled`))) throw new Error("Must select a group first");
  await ab("select", "select[name=workbenchId]", "weekly");
  await ab("select", "select[name=targetGoalId]", "issue");
  await ab("select", "select[name=workbenchId]", "research");
  if (!(await evaluate(`!document.querySelector("select[name=targetGoalId]").value &&
    document.querySelector("select[name=targetGoalId]").options.length===2 &&
    document.querySelector("select[name=targetGoalId]").options[1].textContent==="读者选题投票"`)))
    throw new Error("Stale or cross-group schedule choice");
}
async function checkFileRows(selector, expected, { compact = false, singleDelivery = false } = {}) {
  const aligned = await evaluate(`(() => {
    const rows = [...document.querySelectorAll(${JSON.stringify(selector)})];
    return rows.length === ${String(expected)} && rows.every(row => {
      const rect = row.getBoundingClientRect(), style = getComputedStyle(row);
      const icon = row.firstElementChild.getBoundingClientRect();
      const name = row.querySelector(".result-file-name");
      const start = rect.left + parseFloat(style.paddingLeft);
      const end = rect.right - parseFloat(style.paddingRight);
      const gap = parseFloat(style.columnGap);
      const action = row.querySelector("svg:last-child");
      const label = name.getBoundingClientRect();
      return parseFloat(getComputedStyle(name).fontSize) === ${compact ? 13 : 14} &&
        (${String(singleDelivery)} ? icon.left > start + 1 : Math.abs(icon.left - start) < 1) &&
        Math.abs(label.left - icon.right - gap) < 1 &&
        (name.scrollWidth > name.clientWidth || Math.abs(name.firstElementChild.getBoundingClientRect().left - label.left) < 1) &&
        (!action || Math.abs(end - action.getBoundingClientRect().right) < 1) &&
        (!row.querySelector("small") || Math.abs(end - row.querySelector("small").getBoundingClientRect().right -
          (action ? gap + action.getBoundingClientRect().width : 0)) < 1) &&
        row.scrollWidth <= row.clientWidth && row.parentElement.scrollWidth <= row.parentElement.clientWidth;
    });
  })()`);
  if (!aligned) {
    console.error("File alignment or overflow", selector);
    throw new Error("File alignment or overflow");
  }
}
async function checkMemberDelivery(key, file) {
  const tools = key === "member-tools";
  const actions = ".md-table-block > .md-table-toolbar";
  const expand = actions + " button[aria-haspopup=dialog]";
  const grid = ".md-table-block > .md-table-scroll";
  const check = async (stage, expression) => {
    if (await evaluate(expression)) return;
    console.error("Delivery review failed", key, stage);
    throw new Error(stage);
  };
  if (tools) {
    await check("tool summaries", `(() => {
      const rows = [...document.querySelectorAll(".member-tools > summary")];
      return rows.length === 2 && rows.every(row => row.clientHeight <= 34 && row.scrollWidth <= row.clientWidth &&
        !row.textContent.includes("node ") && !row.parentElement.open) && rows[0].textContent.includes("1 次失败");
    })()`);
    await click(".member-tools:first-of-type > summary");
    await wait(".member-tools[open] .chat-tool-details code");
    await check("disclosure", `document.querySelectorAll(".member-tools[open] li").length === 2 &&
      document.querySelectorAll(".member-tools[open]").length === 1`);
    await ab("screenshot", file("details"));
    await click(".member-tools[open] > summary");
  }
  if (key === "delivery") {
    await ab("focus", ".split-handle[aria-controls=drawer]");
    await ab("press", "Home");
    await wait("280");
    await check("drawer minimum", "document.querySelector('#drawer').offsetWidth === 320");
  }
  await check("wide grid and legible dates", `(() => {
    const box = document.querySelector('${grid}'), table = box.querySelector("table");
    const row = table.tBodies[0].rows[0], line = parseFloat(getComputedStyle(row.cells[2]).lineHeight);
    return box.clientWidth < box.scrollWidth && box.scrollHeight > box.clientHeight &&
      box.parentElement.scrollWidth <= box.parentElement.clientWidth && box.tabIndex === 0 &&
      table.tBodies[0].rows.length === 47 && row.cells.length === 12 && row.cells[2].offsetWidth >= 78 &&
      row.cells[7].offsetWidth >= 78 && row.offsetHeight < line * 3 &&
      box.closest(".joi-md,.member-bubble").scrollWidth <= box.closest(".joi-md,.member-bubble").clientWidth &&
      document.querySelector("${actions}").scrollWidth <= document.querySelector("${actions}").clientWidth;
  })()`);
  if (tools) return;
  await click(actions + " button[aria-label=向右查看更多列]");
  await evaluate("document.querySelector('" + grid + "').scrollTop = 100000");
  await check("frozen axes", `(() => {
    const box = document.querySelector('${grid}'), table = box.querySelector("table"), bounds = box.getBoundingClientRect();
    return box.scrollLeft > 0 && box.scrollTop > 0 &&
      Math.abs(table.querySelector("th").getBoundingClientRect().top - bounds.top) < 2 &&
      Math.abs(table.rows[47].cells[0].getBoundingClientRect().left - bounds.left) < 2 &&
      table.rows[47].getBoundingClientRect().bottom <= bounds.bottom + 1;
  })()`);
  const position = await evaluate(`document.querySelector('${grid}').scrollTop`);
  await click(expand);
  await wait(".md-table-dialog[open] tbody tr:nth-child(47)");
  await check("modal", "document.querySelector('.md-table-dialog').offsetWidth > innerWidth * 0.9");
  await check("reading position after expanding", `(() => {
    const box = document.querySelector(".md-table-dialog .md-table-scroll");
    return box.scrollTop > 0 && Math.abs(box.getBoundingClientRect().bottom -
      box.querySelector("table").rows[47].getBoundingClientRect().bottom) <= 1;
  })()`);
  await ab("screenshot", file("expanded"));
  await ab("press", "Escape");
  await check("restore focus and position", `!document.querySelector('.md-table-dialog') &&
    document.activeElement === document.querySelector('${expand}') &&
    document.querySelector('${grid}').scrollTop === ${String(position)}`);
  await click(actions + " button[aria-label=逐条查看]");
  await click(".md-table-rows li:first-child summary");
  await check("all labeled fields", `(() => {
    const list = document.querySelector(".md-table-rows");
    return list.children.length === 47 && list.querySelectorAll("details[open] dd").length === 12 &&
      list.querySelector("details[open] a").href === "https://example.test/feedback/9012400101" &&
      list.scrollWidth <= list.clientWidth;
  })()`);
  await ab("mouse", "move", "1", "1");
  await ab("screenshot", file("by-row"));
  await click(actions + " button[aria-label=表格视图]");
  await check("back to grid", `document.querySelector('${grid}').scrollTop === ${String(position)}`);
}
const cases = [
  ["setup", "setup", "setup", ".journey-password"],
  ["connect", "setup/connect", "setup", ".api-grid", connect],
  ["ready", "setup/ready", "setup", ".scene-pick", ready],
  ["login", "login", "login", ".journey-password"],
  ["welcome", "welcome", "welcome", ".first-home"],
  ["home", "joi", "joi", ".home-report"],
  ["create", "new", "joi", ".compose-group", () => click(".start-chat")],
  ["presets", "new", "joi", ".preset-groups", async () => {
    await click(".start-chat");
    await click(".more-groups");
    if (await evaluate("document.querySelectorAll('.preset-groups button').length") !== 9) throw new Error("Missing preset groups");
  }],
  ["local", "new", "no-model", "[data-mode=local]", () => click(".start-chat")],
  ["issue", "group/weekly", "joi", ".agent-progress", inGroup],
  ["handoff", "group/weekly", "handoff", "[data-job=job-rose]", inGroup],
  [
    "parallel",
    "group/weekly/flow/parallel",
    "joi",
    ".agent-progress .agent-conclusion",
    async () => {
      await inGroup();
      await click(".flow-item:nth-child(2) .flow-tab");
    },
  ],
  ["book", "group/book", "joi", ".flow-result", () => click(".group[aria-label=读书会]")],
  ["tasks", "group/weekly/tasks", "joi", "#drawer .drawer-body", tool(2)],
  ["files", "group/weekly/files", "joi", ".desk-workspace", tool(3)],
  ["group", "group/weekly/info", "joi", "#drawer .identity", tool(4)],
  [
    "member",
    "group/weekly/chat/story/r0a0",
    "joi",
    ".member-composer",
    async () => {
      await inGroup();
      await click(".live-preview");
    },
  ],
  ["ask-home", "ask-home", "ask-home", ".joi-question"],
  [
    "ask-group",
    "ask-group",
    "ask-group",
    ".joi-question",
    async () => {
      await inGroup();
      await click(".flow-tab:has(.flow-dot.wait)");
    },
  ],
  ["fold", "fold", "fold", ".exchange", foldSite],
  ["folded", "fold", "fold", ".agent-progress .discussion-toggle", foldSite],
  [
    "reopen",
    "fold",
    "fold",
    ".agent-progress .discussion-log",
    async () => {
      await foldSite();
      await click(".fold-now");
      await click(".agent-progress .discussion-toggle");
    },
  ],
  ["ask-agent", "group/site", "joi", ".joi-question", () => click(".group-item:nth-child(3) button.group")],
  ["delivery", "group/research/work/survey/r0a0", "joi", ".member-conclusion .md-table-scroll", viewDelivery],
  ["small-delivery", "group/research/work/survey/r0a0", "joi", ".member-conclusion .md-table-scroll", viewDelivery, narrow],
  ["member-tools", "group/research/chat/survey/r0a0", "joi", ".member-tools", viewMemberTools],
  ["report", "group/research", "joi", ".flow-result", () => click(".group-item:nth-child(2) button.group")],
  [
    "reader",
    "joi/report/survey/0",
    "joi",
    ".desk-report .joi-md",
    () =>
      click(
        ".home-turn:last-of-type .home-report .flow-result, .home-turn:has(.home-report):not(:has(~ .home-turn .home-report)) .flow-result",
      ),
  ],
  ["agents", "agents", "joi", ".agent-directory article", feature(1)],
  [
    "scenes",
    "agents/scenes",
    "joi",
    ".catalog-sets",
    async () => {
      await feature(1)();
      await click(".agent-directory [role=tab]:nth-child(2)");
    },
  ],
  ["models", "models", "joi", ".model-source-manager", feature(2)],
  ["schedule", "routines", "joi", ".scheduled-item", feature(3)],
  ["usage", "stats", "joi", ".usage-overview .bars", feature(4)],
  ["archive", "archive", "joi", ".archive-page", feature(5)],
  ["settings", "settings", "joi", ".settings-tabs", feature(6)],
  ["medium", "group/weekly", "joi", ".agent-progress", inGroup, medium],
  ["compact", "group/weekly", "joi", ".agent-progress", inGroup, compact],
  ["phone", "group/weekly", "joi", ".agent-progress", inGroup, narrow],
  ["phone-activity", "joi/activity", "joi", ".activity-heading", () => click(".inbox"), narrow],
  ["phone-setup", "setup", "setup", ".journey-password", null, narrow],
  ["dark", "group/weekly", "joi", ".desktop-ui.dark .agent-progress", inGroup, standard, "theme=dark"],
  ["english", "joi", "joi", ".home-report", null, medium, "lang=en"],
];
const picks = process.argv.slice(2);
const output = resolve("tmp/desktop-review");
await mkdir(output, { recursive: true });
const proto = pathToFileURL(resolve("design/ui-redesign/prototypes/index.html")).href;
const server = await createServer({
  cacheDir: "tmp/visual-cache",
  server: { port: 0, host: "127.0.0.1", strictPort: false },
  plugins: [
    {
      name: "synthetic-data-only",
      configureServer(server) {
        server.middlewares.use("/api", (_req, res) => {
          res.writeHead(404);
          res.end();
        });
      },
    },
  ],
});
const measurements = `(()=>{
const markers={rail:"#rail",header:"main>header",pin:".pinned",drawer:"#drawer",composer:".desk-composer,.composer",tools:".group-tools",
  art:".visual-field",question:".joi-question",send:".send",directory:".directory article",page:".page",brand:".wordmark",title:".room-title",
  members:".room-link small",taskBar:"main>header + .flow-bar",
  report:".home-report",actor:".agent-progress",task:".flow-tab",first:".first-home",form:".compose-group",identity:".identity",footer:".rail-foot",grid:".md-table-block,.survey-table",memberHead:".member-chat .drawer-head"};
const result={};for(const [name,selector] of Object.entries(markers)){
const el=name==="report"?Array.from(document.querySelectorAll(selector)).at(-1):document.querySelector(selector);
if(!el)continue;const box=el.getBoundingClientRect();
if(box.width&&box.height)result[name]=[box.x,box.y,box.width,box.height]}
return {bounds:result, overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
  toolRows:new Set([...document.querySelectorAll('.group-tools button')].map(b=>Math.round(b.getBoundingClientRect().top))).size,
  liveHeight:Array.from(document.querySelectorAll(".agent-progress .live-preview"),preview=>Math.round(preview.getBoundingClientRect().height)),
  liveIndent:Array.from(document.querySelectorAll(".agent-progress .live-window"),el=>Math.round(el.getBoundingClientRect().left-el.parentElement.getBoundingClientRect().left)),
  noteSummaries:document.querySelectorAll(".goal-body details > summary").length,
  exchanges:document.querySelectorAll("#stream .exchange").length,
  discussions:document.querySelectorAll(".agent-progress .discussion-toggle").length,
  logItems:document.querySelectorAll(".agent-progress .discussion-log li").length,
  workCards:document.querySelectorAll(".agent-progress").length,
  planRows:document.querySelectorAll(".work-plan .agent-row").length,
  upcoming:document.querySelectorAll(".work-plan .agent-row.upcoming").length,
  alerts:document.querySelectorAll('[role=alert]').length,focus:document.activeElement?.tagName};
})()`;
const reportFile = join(output, "review.json");
const results = picks.length && existsSync(reportFile) ? JSON.parse(await readFile(reportFile, "utf8")) : {};
const entries = cases.filter(([key]) => !picks.length || picks.includes(key));
if (!entries.length) throw new Error("Unknown visual review case.");
try {
  await server.listen();
  // Prepare the fixture's module graph before the browser's navigation timer starts.
  await server.environments.client.transformRequest("/tests/visual/desktop.tsx");
  await server.environments.client.waitForRequestsIdle();
  const base = "http://127.0.0.1:" + String(server.httpServer.address().port) + "/tests/visual/desktop.html";
  await ab("open", base + "#joi");
  let index = 0;
  for (const [key, hash, seed, selector, prepare, [width, height] = standard, query = ""] of entries) {
    const file = (label) => join(output, key + "-" + label + ".png");
    try {
      await ab("set", "viewport", String(width), String(height));
      await ab("open", proto + "?capture=" + String(++index) + "#" + hash);
      if (key === "member-tools") await evaluate("document.querySelector('.chat-log').scrollTop = 0");
      if (key === "presets") await click(".more-groups");
      if (key === "local") await evaluate("sources.forEach(source=>source.ready=false);render();true");
      if (key === "handoff") {
        await click(".demo-controls summary");
        await click("[data-do='advance:story']");
      }
      if (key === "folded" || key === "reopen") {
        await click(".fold-now");
        await wait(".agent-progress .discussion-toggle");
        if (key === "reopen") {
          await wait("550");
          await click(".agent-progress .discussion-toggle");
          await wait(".agent-progress .discussion-log li");
        }
      }
      if (key === "dark") await evaluate('document.body.classList.add("dark")');
      await ab("mouse", "move", "1", "1");
      await wait("480");
      const reference = await evaluate(measurements);
      await ab("screenshot", file("prototype"));
      if (key === "delivery" || key === "small-delivery") {
        await click(".survey-table button[aria-label=向右查看更多列]");
        await click(".survey-view");
        await click(".survey-records li:first-child summary");
        if (!(await evaluate("document.querySelectorAll('.survey-records details[open] dd').length === 12"))) {
          throw new Error("Prototype row fields");
        }
        await click(".survey-table button[aria-label=放大表格]");
        await wait("#dialog[open] .survey-grid tbody tr:nth-child(47)");
        await ab("press", "Escape");
      }
      if (key === "member-tools") {
        await click(".survey-command:first-of-type summary");
        await wait(".survey-command[open] code");
      }
      await ab("open", base + "?capture=" + String(index) + "&" + query + "#" + seed);
      await wait(seed === "setup" || seed === "login" ? ".journey" : "#text");
      if (prepare) await prepare();
      await wait(selector);
      await ab("mouse", "move", "1", "1");
      await wait("460");
      const product = await evaluate(measurements);
      await ab("screenshot", file("product"));
      const diff = await ab("diff", "screenshot", "--baseline", file("prototype"), "--output", file("diff"));
      const delta = Object.fromEntries(
        Object.entries(product.bounds)
          .filter(([key]) => key in reference.bounds)
          .map(([key, box]) => [key, box.map((n, i) => Math.round(n - reference.bounds[key][i]))]),
      );
      const mismatch = Number(diff.mismatchPercentage.toFixed(3));
      results[key] = { width, height, reference, product, mismatch, delta };
      console.log(
        key,
        "pixels (%)",
        mismatch,
        "overflow",
        product.overflow,
        "tool rows",
        product.toolRows,
        "alerts",
        product.alerts,
      );
      if (seed === "fold" && (product.liveIndent.some((offset) => offset !== 0) || !product.noteSummaries)) {
        console.error(
          "Expected aligned output and a single current discussion summary",
          key,
          product.liveIndent,
          product.noteSummaries,
        );
        process.exitCode = 1;
      }
      if (
        seed === "fold" &&
        [product, reference].some(
          (page) =>
            page.exchanges !== (key === "fold" ? 2 : 0) ||
            page.discussions !== (key === "fold" ? 0 : 1) ||
            page.logItems !== (key === "reopen" ? 2 : 0),
        )
      ) {
        console.error("Task discussion count changed", key);
        process.exitCode = 1;
      }
      if (key === "handoff" && (product.liveHeight.length !== 2 || product.liveHeight[0] !== product.liveHeight[1])) {
        console.error("Member preview height changes between one and two lines", product.liveHeight);
        process.exitCode = 1;
      }
      if (["issue", "medium", "compact", "phone"].includes(key)) {
        for (const field of ["header", "title", "members", "taskBar", "actor"]) {
          if (!delta[field] || delta[field].some((value) => value !== 0)) {
            console.error("Group layout differs from prototype", key, field, delta[field]);
            process.exitCode = 1;
          }
        }
      }
      if (
        (key === "issue" || key === "handoff") &&
        (product.workCards !== reference.workCards ||
          product.planRows !== reference.planRows ||
          product.upcoming !== reference.upcoming ||
          product.workCards !== (key === "issue" ? 2 : 3))
      ) {
        console.error("Unexpected member handoff", key, product.workCards, product.planRows, product.upcoming);
        process.exitCode = 1;
      }
      if (["delivery", "small-delivery", "member-tools"].includes(key)) await checkMemberDelivery(key, file);
      if (key === "small-delivery") {
        await ab("open", base + "?lang=en&theme=dark#joi");
        await wait("#text");
        await viewDelivery();
        await wait(".desktop-ui.dark .md-table-toolbar button[aria-label='Read by row']");
        if (!(await evaluate(`(() => {
          const bar = document.querySelector(".md-table-toolbar");
          return bar.scrollWidth <= bar.clientWidth && document.documentElement.scrollWidth <= innerWidth;
        })()`))) throw new Error("Narrow English table toolbar");
        await ab("screenshot", file("dark-en"));
      }
      if (key === "schedule") await checkGroupSchedule(base, file);
      if (key === "report") await checkFileRows(".group-turn .result-card .result-file", 1, { compact: true, singleDelivery: true });
      if (key === "files") await checkFileRows(".chat-file-tree .result-file", 2);
      if (key === "reader") {
        await ab("set", "viewport", "1440", "1080");
        await ab("open", base + "?capture=folders#file-rows");
        await wait("#text");
        await click("button.group[aria-label=读者研究]");
        await wait(".mine .sent-file");
        if (!(await evaluate(`(() => {
          const file = document.querySelector(".mine .sent-file");
          const text = document.createRange();
          text.selectNodeContents(file.lastChild);
          file.scrollIntoView({ block: "center" });
          return Math.abs(file.getBoundingClientRect().right - text.getBoundingClientRect().right) < 1;
        })()`))) throw new Error("Outgoing attachment alignment");
        if (!(await evaluate("Boolean(document.querySelector('.goal-body'))"))) await click(".group-tools button:first-child");
        await click(".goal-body details:has(.report-files) > summary");
        await checkFileRows(".goal-body .report-files .result-file", 1);
        await ab("screenshot", file("attachment"));
        await evaluate("document.querySelector('.group-turn .flow-result').scrollIntoView({block:'end'})");
        await click(".group-turn .flow-result");
        await wait(".desk-report .report-files");
        await evaluate("document.querySelector('.desk-report .report-files').scrollIntoView({block:'center'})");
        await checkFileRows(".result-card .result-file", 5, { compact: true });
        await checkFileRows(".desk-report .result-file", 5);
        await ab("screenshot", file("file-rows"));
        await ab("focus", ".split-handle[aria-controls=drawer]");
        await ab("press", "Home");
        await wait("300");
        await checkFileRows(".desk-report .result-file", 5);
        await ab("screenshot", file("file-rows-narrow"));
        await click(".agent-progress .agent-conclusion");
        await wait(".member-conclusion .md-table-toolbar");
        await click(".member-conclusion > .actions button:first-child");
        await wait(".desk-agent-log .agent-artifact:last-child");
        await checkFileRows(".desk-agent-log .result-file", 5);
        if (!(await evaluate(`(() => {
          const log = document.querySelector(".desk-agent-log [role=log]");
          const last = log.querySelector(".agent-artifact:last-child .result-file");
          log.scrollTop = log.scrollHeight;
          const bounds = last.getBoundingClientRect();
          return bounds.bottom <= log.getBoundingClientRect().bottom + 1 &&
            bounds.bottom <= document.querySelector(".member-chat .chat-end").getBoundingClientRect().top + 1;
        })()`))) throw new Error("Last attachment obscured by the member actions");
        await ab("screenshot", file("file-rows-member"));
      }
      if (product.overflow || product.toolRows > 1 || diff.dimensionMismatch || product.alerts) process.exitCode = 1;
    } catch {
      results[key] = { width, height, failed: true };
      await ab("screenshot", file("product")).catch(() => undefined);
      console.error("Check failed", key, selector);
      process.exitCode = 1;
    }
    await writeFile(reportFile, JSON.stringify(results, null, 2) + "\n");
  }
  await writeReview(output, results);
} finally {
  await ab("close").catch(() => undefined);
  await server.close();
}
