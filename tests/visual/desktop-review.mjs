import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const names = {
  setup: "设置密码",
  connect: "连接模型",
  ready: "选择场景",
  login: "浏览器登录",
  welcome: "首次首页",
  home: "Joi 首页",
  create: "聊天式建群",
  presets: "更多预设群",
  local: "无模型建群",
  issue: "群聊与并行分工",
  handoff: "成员接手与分工",
  fold: "回答与补充",
  folded: "自动收进任务卡",
  reopen: "在原卡展开回看",
  tasks: "全部任务",
  files: "群工作区",
  group: "群资料",
  member: "成员对话",
  "ask-home": "首页提问",
  "ask-group": "群内提问",
  "ask-agent": "成员提问",
  report: "完成汇报",
  delivery: "伙伴交接正文",
  "small-delivery": "窄屏逐条阅读",
  "member-tools": "伙伴工具调用",
  reader: "从首页查看报告",
  parallel: "切换并行任务",
  book: "三人接力交付",
  agents: "查看伙伴",
  scenes: "场景",
  models: "模型连接",
  schedule: "定时任务",
  usage: "用量统计",
  archive: "归档",
  settings: "设置",
  medium: "标准桌面",
  compact: "最窄桌面",
  phone: "移动窗口",
  "phone-activity": "移动动态",
  "phone-setup": "移动首启",
  dark: "深色主题",
  english: "英文首页",
};

const guide = {
  setup: ["对齐首启的 Joi 形象、步骤和表单。客户端使用真实密码输入和语言选择，移除演示填充。", "native-setup"],
  connect: ["可验证模型来源，也能稍后连接。输入框与提示取决于实际来源。", "native-connect"],
  ready: ["选择场景后可把示例带到首页修改，由你决定何时发送。", "native-welcome", "native-agents"],
  login: ["核对登录页的语言选择和窄窗布局。已有密码的用户直接登录。"],
  welcome: ["首次进入时没有示例历史或空群，右侧保留空的全部动态。", "native-welcome"],
  home: [
    "左侧 Joi 常驻，首页回复和汇报靠左。右侧动态按任务状态和时间排列，日期与演示有差异。",
    "native-editor-reports",
    "native-receipt",
  ],
  create: ["在聊天区描述目录和分工。创建成功后进入群，待办内容留给用户决定何时发送。", "native-group"],
  presets: ["三项常用示例下方展开其余九个预设群，选择后带入可编辑的示例与伙伴。"],
  local: ["没有可用模型时可本地建群。目录提示不授予工作区访问权。", "native-group"],
  issue: ["小墨和小绘各有进度卡，右侧的并行节点与两张卡一一对应。小播还在准备。", "native-editor", "native-editor-parallel"],
  handoff: ["小播接手时在原节点更新，聊天中新增一张执行卡。小绘继续自己的工作。", "native-editor"],
  fold: ["定向补充和确认短暂留在对话里。成员收件和 Joi 核对分别记录。", "native-editor-note"],
  folded: ["补充归入对应成员卡，可以继续输入。未送达和待处理的问题仍保留在对话里。", "native-editor-note"],
  reopen: ["展开原卡可回看完整补充、发送时间和接收情况。", "native-editor-note"],
  tasks: ["只列出本群尚未归档的任务。选择某一项即可切换对应对话。", "native-editor-parallel"],
  files: ["从常驻工具切入工作区，文件等一级内容直接接在工具下方。"],
  group: ["检查群资料、成员、邀请入口和目录。单成员也按群管理。", "native-group"],
  delivery: ["点开伙伴交付，检查 47 行明细、固定表头和原文末段。拖窄右栏后左右翻列，再放大和返回。", "native-member-delivery"],
  "small-delivery": ["窄屏内表格独立滚动。逐条展开时显示全部字段，并保留链接。"],
  "member-tools": ["每组只显示动作、必要次数和失败情况。展开后逐项核对命令和结果。"],
  member: ["卡片保留最近两条公开输出，右栏可读本次分工的完整对话。", "native-editor"],
  "ask-home": ["Joi 在分发前确认。卡片上的选择和补充独立保存，普通聊天不会替你提交。", "native-ask"],
  "ask-group": ["问题属于原任务。客户端在卡片下方保留默认回答设置，当前示例因此比原型高一行。", "native-approval"],
  "ask-agent": ["成员提问与 Joi 提问区分来源。答复会送回对应分工。"],
  report: [
    "成员交付留在左侧。群内 Joi 在右侧给出最终摘要，「查看报告」打开对应版本。",
    "native-report",
    "native-editor-parallel",
  ],
  reader: ["从首页就地读报告。客户端保留返回入口、真实日期、文件操作和版本信息。", "native-receipt", "native-report"],
  parallel: [
    "同一个群只出现在左栏一次。切换标题旁的任务页签，草稿和发送去向随之切换。",
    "native-editor-parallel",
    "native-parallel",
  ],
  book: ["核对多人接力后的个人交付和整体汇报。目标栏只呈现本轮安排。", "native-editor-reports"],
  agents: ["目录展示十二个场景中的十八位成员。可查看、编辑或邀请到群。", "native-agents"],
  scenes: ["每个场景显示成员、职责和示例。共享的角色复用同一身份。", "native-agents"],
  models: ["全部功能直达模型连接，设置中仍可切换到同一配置。"],
  schedule: ["定时任务仍能从左下角的全部功能进入。"],
  usage: ["统计保留真实周期、用量口径和筛选，具体数值使用场景数据。"],
  archive: ["归档只含群聊和群里的任务。恢复后可以回到原来的群。"],
  settings: ["设置从全部功能打开。核对可调分栏和六个设置分类。"],
  medium: ["标题、任务和四个工具保持同一排，主对话保留输入空间。", "native-attachments"],
  compact: ["缩至桌面窄窗时，群工具保持可达，成员卡保留固定的正文高度。", "native-attachments"],
  phone: ["在 390 像素宽的窗口核对群标题、任务切换、成员卡和输入区。此项验证响应式窗口。"],
  "phone-activity": ["窄窗口通过右上角打开全部动态，仍能进入指定群和任务。"],
  "phone-setup": ["去除演示密码与示例说明后，真实输入区重新居中。保留语言选择。", "native-setup"],
  dark: ["在深色主题核对角色、状态颜色、对话卡和右侧分工。", "native-editor"],
  english: ["参考画面只有中文。右侧用英文检查换行、截断和操作空间。", "native-welcome"],
  "native-setup": ["验证两次密码是否一致，输入时 Joi 闭眼。画面使用隔离环境的测试凭据。", "setup", "phone-setup"],
  "native-connect": ["完成本机设置后选择模型来源，或点击「稍后连接」直接进入首页。", "connect"],
  "native-welcome": ["跳过模型步骤后的空首页。没有用户群聊，也没有预置任务。", "ready", "welcome", "english"],
  "native-agents": ["首次安装已准备好成员。完成首启并不依赖模型连接。", "ready", "agents", "scenes"],
  "native-group": ["从空首页新建群，核对本地创建提示和群资料。", "create", "local", "group"],
  "native-attachments": ["缩小窗口，核对已选择的附件、提及对象和发送按钮。", "medium", "compact"],
  "native-ask": ["Joi 先澄清采访范围，确认后才会把原要求发往目标群。", "ask-home"],
  "native-approval": ["指定了显式同意要求的测试任务。成员已经交付，Joi 等待用户选择后才结项。", "ask-group"],
  "native-receipt": ["从首页点群标和标题可进入原任务。「查看报告」保留当前页面并打开对应版本。", "home", "reader"],
  "native-report": ["从对应任务阅读完整结论，首页卡与群内卡共享同一份交付记录。", "report", "reader"],
  "native-parallel": ["一个请求明确要求两份独立交付。回执显示两个目标，点击各自进入对应对话。", "parallel"],
  "native-editor": ["小墨正在写周刊开头。左边是最新可见进度，右边是原工作中的实时对话。", "issue", "handoff", "member", "dark"],
  "native-editor-parallel": [
    "周刊开头还在进行，同一位小墨已先完成采访提纲。两项任务在同一群中独立推进。",
    "issue",
    "tasks",
    "report",
    "parallel",
  ],
  "native-editor-note": ["在周刊开头的进度卡上回看补充。小墨已收到，Joi 也已核对这条写作偏好。", "fold", "folded", "reopen"],
  "native-editor-reports": ["两项都已完成，首页出现两张可以独立打开的报告卡。周刊开头的补充只更新了该任务。", "home", "book"],
};

export async function writeReview(output, results) {
  const actual = {
    setup: "初次设置",
    connect: "连接来源",
    welcome: "首次使用",
    agents: "预装成员",
    group: "本地建群",
    attachments: "窄屏附件与提及",
    ask: "回答首页问题",
    approval: "交付前确认",
    receipt: "汇报回到首页",
    report: "查看群内报告",
    "member-delivery": "伙伴完整交付",
    parallel: "一次分发两项任务",
    editor: "成员正文与实时对话",
    "editor-parallel": "同一成员先完成第二项",
    "editor-note": "定向补充收件与核对",
    "editor-reports": "两项报告回到首页",
  };
  const rows = Object.entries(results).map(([key, record]) => ({ key, label: names[key] ?? key, ...record }));
  for (const [key, label] of Object.entries(actual)) {
    const image = "desktop-" + key + ".png";
    if (existsSync(join(output, image))) rows.push({ key: "native-" + key, label, image });
  }
  const scenes = rows.map((row) => {
    const [note, ...related] = guide[row.key] ?? [];
    const hasDiff = !row.image && existsSync(join(output, row.key + "-diff.png"));
    return { ...row, note, hasDiff, related: related.filter((key) => rows.some((entry) => entry.key === key)) };
  });
  const safe = JSON.stringify(scenes).replaceAll("<", "\\u003c");
  await writeFile(
    join(output, "index.html"),
    `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Joi · 桌面原型复验</title>
<style>
*{box-sizing:border-box}[hidden]{display:none!important}
aside span{display:block;margin:18px 10px 8px;font-size:12px;letter-spacing:.04em;color:#67746d}
aside span:first-of-type{margin-top:0}
#jump{position:sticky;top:-20px;background:white;padding:18px 0 12px;z-index:1;margin:-20px 0 6px}
#jump strong{margin-bottom:10px}
#jump div{display:flex;justify-content:space-evenly;border-radius:16px;background:#f4f6f4;padding:3px}
#jump a{font-size:13px;white-space:nowrap;color:#266847;border-radius:18px;padding:5px 9px;justify-content:center;flex:1}
#jump a.on{color:#15492f;background:white;box-shadow:0 1px 4px #203a2b1c}
aside a{justify-content:space-between;scroll-margin-top:104px}
#review-note{margin:-5px 0 17px;color:#414f47;font-size:14px;line-height:1.8;max-width:64em}
#related{display:flex;align-items:center;flex-wrap:wrap;gap:5px 14px;margin:18px 0}
section output{display:block;border:1px solid #dce2dd;padding:40px 20px;text-align:center;font-weight:600;background:white;color:#1a6540}
#related:empty{display:none}#related span{font-weight:600}
body.pair #review-note,body.pair #related{display:none}section[data-mode="1"]{touch-action:pan-y}#range{max-width:100%;margin:8px 0 0}
@media(max-width:800px){#jump{position:static;margin:0;padding:0}aside span{margin-top:8px!important}pre{overflow-x:auto}nav{flex-wrap:wrap}}
 body{margin:0;color:#17201b;font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;background:#f7f8f7}
aside{position:fixed;inset:0 auto 0 0;width:226px;background:#fff;overflow:auto;padding:20px 14px;border-right:1px solid #e3e8e4}
aside strong{display:block;font-size:19px;margin:0 10px 18px}aside a,header,nav,footer,summary{display:flex;align-items:center;gap:10px}aside a{padding:9px 11px;margin:1px 0;color:inherit;text-decoration:none;border-radius:10px;justify-content:space-between}
aside a:hover,button:hover{background:#f2f4f2}aside a.on{background:#e6f1eb;color:#185539;font-weight:650}
small{font:12px system-ui;color:#5a6860;font-variant-numeric:tabular-nums}main{margin-left:226px;padding:20px 28px}header{justify-content:space-between;margin:0 0 20px;flex-wrap:wrap}
h1{font-size:23px;letter-spacing:-.45px;margin:0}button{border-radius:22px;padding:6px 15px;font:inherit;cursor:pointer;border:1px solid #dce1de;color:inherit;background:white}button.on{background:#15251e;color:white}
section {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;justify-content:center}figure{margin:0;min-width:0}figure img{width:100%;display:block;border:1px solid #dce2dd}
figcaption{margin-bottom:8px;font-weight:600}a{color:#196946;text-underline-offset:3px}
section:not([data-mode="0"]){display:block}section[data-mode="1"]{position:relative}section[data-mode="1"] figure+figure{position:absolute;inset:0;clip-path:inset(0 calc(100% - var(--show)) 0 0)}section[data-mode="1"] figure{cursor:ew-resize}
section[data-mode="1"]:after{content:"";position:absolute;inset:0 auto 0 var(--show);background:#05764b;width:2px;pointer-events:none}
#range{width:100%;accent-color:#196946} footer,summary{margin-top:14px;flex-wrap:wrap}summary{cursor:pointer}pre{white-space:pre-wrap;background:white;padding:15px}
body.pair aside,body.pair header,body.pair footer,body.pair details,body.pair figcaption,body.pair input{display:none}body.pair main{margin:0;padding:0}body.pair section{gap:0}body.pair img{border:0}
@media(max-width:800px){aside{position:static;width:auto;display:flex;white-space:nowrap;padding:8px}aside strong{display:none}main{margin:0;padding:14px}nav{gap:4px}button{padding:5px 9px}}
</style>
<aside aria-label="复验场景"><div id="jump"><strong>Joi · 原型复验</strong><div></div></div></aside>
<main><header><div><h1></h1><small></small></div><nav>
<button>并排</button><button>叠加</button><button>差异</button><button>产品</button><button>原型</button>
</nav></header><p id="review-note"></p><section></section><input type="range" id="range" aria-label="产品画面所占宽度" value="50">
<footer></footer><div id="related"></div><details><summary>查看分区位置与大小变化</summary><pre></pre></details>
<p hidden id="error">这次采集未完成，请复查所选场景。</p></main>
<script>
const all=${safe},el=s=>document.querySelector(s),buttons=[...document.querySelectorAll("button")],panel=el("section"),range=el("#range");
let mode=0,active;
if(new URLSearchParams(location.search).has("pair"))document.body.className="pair";
const groups=["pair","native"].map((key,i)=>{
  const list=all.filter(row=>!!row.image===!!i);
  if(!list.length)return;
  const link=document.createElement("a");link.href="#"+list[0].key;link.dataset.skip=key;
  link.textContent=(i?"实测":"对照")+" · "+list.length;el("#jump div").append(link);return link;
});
const entries=all.map((row,i)=>{
  if(!i || !!row.image!==!!all[i-1].image){
    const label=document.createElement("span");label.textContent=row.image?"Electron 运行截图":"原型与产品";
    label.dataset.group=row.image?"native":"pair";el("aside").append(label);
  }
  const link=document.createElement('a');link.href="#"+row.key;link.textContent=row.label;
  const delta=document.createElement('small');delta.textContent=row.image?"":row.failed?'采集失败':row.mismatch+'%';link.append(delta);el("aside").append(link);return link;
});
function render(){
  const row=all.find(r=>r.key===location.hash.slice(1))??all[0];active=all.indexOf(row);
  groups.forEach((a,i)=>a?.classList.toggle("on",!!i===!!row.image));
  document.querySelectorAll("aside [data-group]").forEach(heading=>heading.hidden=(heading.dataset.group==="native")!==!!row.image);
  entries.forEach((a,i)=>a.hidden=!!all[i].image!==!!row.image);
  entries.forEach((a,i)=>{a.classList.toggle("on",i===active);if(i===active)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current")});
  if(!document.body.className){
    entries[active].scrollIntoView({block:"nearest",inline:"nearest"});
    window.scrollTo(0,0);
  }
  el("#review-note").textContent=row.note??"";
  const links=el("#related");links.replaceChildren();
  if(row.related.length&&!row.failed){
    const caption=document.createElement("span");caption.textContent=row.image?"对照原型":"查看实测";links.append(caption);
    for(const key of row.related){const target=all.find(entry=>entry.key===key);
      const a=document.createElement("a");a.href="#"+key;a.textContent=target.label;links.append(a)}
  }
  el("nav").hidden=!!row.image;
  if(row.image){
    el("h1").textContent=row.label;
    el("header small").textContent="桌面客户端 · 隔离测试环境 · 示例内容";
    range.hidden=el("#error").hidden=el("details").hidden=true;
    panel.replaceChildren();
    panel.dataset.mode="3";
    panel.style.maxWidth="1440px";
    const f=document.createElement("figure"),img=new Image(),link=document.createElement("a");
    img.src=link.href=row.image;img.alt=row.label;link.target="_blank";link.textContent="查看原图";
    f.append(img);panel.append(f);el("footer").replaceChildren(link);
    return;
  }
  buttons.forEach((b,i)=>{b.classList.toggle("on",mode===i);b.setAttribute('aria-pressed',mode===i)});
  el("h1").textContent=row.label;el("header small").textContent=row.width+' × '+row.height+' · '+(row.failed?'未完成':'像素差异 '+row.mismatch+'% · 含内容、语言与主题差异');
  el("#error").hidden=!row.failed;el("details").hidden=!!row.failed;range.hidden=mode!==1||!!row.failed;
  panel.dataset.mode=mode;panel.replaceChildren();el('footer').replaceChildren();if(row.failed)return;
  panel.style.maxWidth=(mode===0?row.width*2+14:row.width)+'px';
  const types=['prototype','product','diff'],labels=['原型','产品','差异'];
  for(const i of [0,1,2]){
    if(i===2&&!row.hasDiff){
      if(mode===2){const message=document.createElement("output");
        message.textContent=row.mismatch===0?"在这个窗口尺寸下，两张画面没有可见的像素差异。":"没有差异图，请并排查看原图。";
        panel.append(message);
      }
      continue;
    }
    const a=document.createElement('a');a.href=row.key+'-'+types[i]+'.png';a.textContent=labels[i]+'原图';a.target='_blank';el('footer').append(a);
    if(!(mode<2?i<2:mode===2?i===2:mode===3?i===1:i===0))continue;
    const f=document.createElement("figure"),c=document.createElement("figcaption"),img=new Image();
    c.textContent=labels[i];img.src=a.href;img.alt=row.label+' · '+labels[i];img.draggable=false;if(mode!==1)f.append(c);f.append(img);panel.append(f);
  }
  el("pre").textContent="产品减原型，单位为像素。依次为左、上、宽、高。\\n"+Object.entries(row.delta).map(([key,val])=>key.padEnd(15)+val.join('    ')).join('\\n');
}
range.oninput=()=>panel.style.setProperty('--show',range.value+'%');range.oninput();
panel.onpointerdown=e=>{if(panel.dataset.mode==="1")panel.setPointerCapture(e.pointerId)};
panel.onpointermove=e=>{if(mode===1&&panel.hasPointerCapture(e.pointerId)){range.value=String(100*(e.clientX-panel.getBoundingClientRect().left)/panel.clientWidth);range.oninput()}};
buttons.forEach((b,i)=>b.onclick=()=>{mode=i;render()});onhashchange=render;onkeydown=e=>{
  if(e.target===range)return;
  const dir=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;
  if(dir)location.hash=all[(active+all.length+dir)%all.length].key;
};render();
</script></html>`,
    "utf8",
  );
}
