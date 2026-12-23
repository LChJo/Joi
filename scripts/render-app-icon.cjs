const { app, BrowserWindow } = require("electron");
const {panels,bitmap24} = require("./installer-art.cjs");
const { Buffer } = require("node:buffer");
const { createHash } = require("node:crypto");
const { mkdtempSync } = require("node:fs");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const process = require("node:process");
const { setTimeout: delay } = require("node:timers/promises");

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "joi-icon-render-")));

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function isValidIcon(png) {
  return png.byteLength >= 4_096
    && png.subarray(0, 8).equals(PNG_SIGNATURE)
    && png.readUInt32BE(16) === 1024
    && png.readUInt32BE(20) === 1024;
}

async function writeIconCopies(directory, png) {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "icon.png"), png);
  const publicDirectory = path.resolve("public");
  await mkdir(publicDirectory, { recursive: true });
  await writeFile(path.join(publicDirectory, "icon.png"), png);
}

async function capturePanels(window,source) {
  for (const {filename,width,height,svg} of panels(source)) {
    const body=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`;
    await window.loadURL("data:image/svg+xml;charset=utf-8,"+encodeURIComponent(body));
    const image=await capture(window,width,height);
    const size=image.getSize();
    if(size.width!==width||size.height!==height || image.isEmpty())throw new Error("Could not render installer panel.");
    const result=filename.endsWith(".bmp") ? bitmap24(image,width,height):image.toPNG({scaleFactor:1});
    await writeFile(path.resolve("packaging",filename),result);
  }
}

async function capture(window,width,height) {
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    window.webContents.invalidate();
    await delay(attempt * 150);
    try {
      const image = await window.webContents.capturePage({height,width,x:0,y:0});
      const size=image.getSize();
      if(size.width===width && size.height===height && !image.isEmpty())return image;
      lastError=new Error(`The Joi bitmap has an unexpected size (${String(size.width)}x${String(size.height)}).`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The Joi asset could not be rendered.");
}

app.whenReady().then(async () => {
  const directory = path.resolve("resources/branding");
  const sourceHashPath = path.resolve("scripts/render-app-icon.sha256");
  const svgBuffer = await readFile(path.join(directory, "icon.svg"));
  const sourceHash = createHash("sha256").update(svgBuffer).update(await readFile(path.resolve("scripts/installer-art.cjs"))).digest("hex");
  const [cachedHash, cachedPng] = await Promise.all([
    readFile(sourceHashPath, "utf8").catch(() => ""),
    readFile(path.join(directory, "icon.png")).catch(() => undefined),
  ]);
  const [cachedSourceHash, cachedPngHash,installerHash] = cachedHash.trim().split(/\s+/u);
  const panelHash=async()=>{
    const hash=createHash("sha256");
    for(const panel of panels(svgBuffer.toString("utf8")))hash.update(await readFile(path.resolve("packaging",panel.filename)));
    return hash.digest("hex");
  };
  const actualPngHash = cachedPng === undefined ? "" : createHash("sha256").update(cachedPng).digest("hex");
  if (cachedSourceHash === sourceHash && cachedPngHash === actualPngHash && cachedPng !== undefined && isValidIcon(cachedPng) && installerHash && installerHash===await panelHash().catch(()=>null)) {
    await writeIconCopies(directory, cachedPng);
    process.stdout.write("The cached 1024x1024 joi icon matches resources/branding/icon.svg.\n");
    app.quit();
    return;
  }

  const window = new BrowserWindow({
    backgroundColor: "#00000000",
    focusable: false,
    useContentSize: true,
    enableLargerThanScreen: true,
    frame: false,
    height: 1024,
    show: true,
    skipTaskbar: true,
    transparent: true,
    webPreferences: { backgroundThrottling: false, sandbox: true },
    width: 1024,
    x: -10_000,
    y: -10_000,
  });
  try {
    window.setMenu(null);
    window.setContentSize(1024,1024);
    await window.loadFile(path.join(directory, "icon.svg"));
    const png = (await capture(window,1024,1024)).toPNG({scaleFactor:1});
    if(!isValidIcon(png))throw new Error("Invalid Joi icon");
    await writeIconCopies(directory, png);
    await capturePanels(window,svgBuffer.toString("utf8"));
    await writeFile(sourceHashPath, `${sourceHash} ${createHash("sha256").update(png).digest("hex")} ${await panelHash()}\n`, "utf8");
    process.stdout.write("Rendered 1024x1024 joi icons from resources/branding/icon.svg.\n");
  } finally {
    window.destroy();
  }
  app.quit();
}).catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  app.exit(1);
});
