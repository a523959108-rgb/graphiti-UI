const { app, BrowserWindow } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const host = "127.0.0.1";
const port = process.env.GRAPHITI_UI_PORT || "4177";

function firstExisting(candidates) {
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

function serverEntry() {
  return firstExisting([
    path.join(process.resourcesPath, "server", "index.js"),
    path.join(__dirname, "../server/dist/index.js"),
  ]);
}

function staticDir() {
  return firstExisting([
    path.join(process.resourcesPath, "web"),
    path.join(__dirname, "../web/dist"),
  ]);
}

let child = null;

function startServer() {
  const entry = serverEntry();
  child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      GRAPHITI_UI_HOST: host,
      GRAPHITI_UI_PORT: String(port),
      GRAPHITI_UI_STATIC: staticDir(),
      GRAPHITI_UI_DATA: path.join(app.getPath("userData"), "data"),
    },
    stdio: "inherit",
  });
}

function waitForApi() {
  const url = `http://${host}:${port}/api/health`;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode === 200) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started > 15000) reject(new Error("本控制台没有在 127.0.0.1 上启动"));
      else setTimeout(tick, 200);
    };
    tick();
  });
}

app.whenReady().then(async () => {
  startServer();
  await waitForApi();
  const window = new BrowserWindow({
    width: 1280,
    height: 840,
    title: "Graphiti 共享记忆",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await window.loadURL(`http://${host}:${port}/`);
});

app.on("before-quit", () => {
  if (child && !child.killed) child.kill("SIGTERM");
});

app.on("window-all-closed", () => {
  app.quit();
});
