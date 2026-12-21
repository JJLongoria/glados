import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} from "electron";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.GLADOS_PORT ?? 4242);
const HOST = process.env.GLADOS_HOST ?? "127.0.0.1";
const BASE_URL = process.env.GLADOS_OVERLAY_URL ?? `http://${HOST}:${PORT}`;
const OVERLAY_URL = `${BASE_URL}/?mode=overlay`;
const START_MINIMIZED =
  process.argv.includes("--minimized") || process.env.GLADOS_START_MINIMIZED === "1";
const HUD_WIDTH = 580;
const HUD_INITIAL_HEIGHT = 138;
const RING_SIZE = 240;
const GLADOS_HOME = path.resolve(process.env.GLADOS_HOME ?? path.join(os.homedir(), ".glados"));
const OVERLAY_PID_FILE = path.join(GLADOS_HOME, "overlay.pid");

function writePidFile() {
  try {
    mkdirSync(GLADOS_HOME, { recursive: true });
    writeFileSync(OVERLAY_PID_FILE, String(process.pid), "utf8");
  } catch {
    // ignore
  }
}

function removePidFile() {
  try {
    if (existsSync(OVERLAY_PID_FILE)) unlinkSync(OVERLAY_PID_FILE);
  } catch {
    // ignore
  }
}

let hudWindow = null;
let ringWindow = null;
let ringHideTimer = null;
let tray = null;
let daemonProcess = null;
let isQuitting = false;
let activeToggleShortcut = "Alt+Space";

// Allow Web Audio wake chimes and Neural TTS playback in the HUD without requiring a prior click
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

// Ensure single instance of the overlay companion
if (process.platform === "win32") {
  app.setAppUserModelId("com.aperture.glados");
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

app.on("second-instance", () => {
  showAndFocusHud();
});

// ---------------------------------------------------------------------------
// Programmatic 16x16 Aperture Science Eye PNG for Windows System Tray
// ---------------------------------------------------------------------------
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildApertureTrayIcon() {
  const size = 16;
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = 7.5;
  const cy = 7.5;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (dist <= 7.4) {
        // Outer metallic ring
        r = 18;
        g = 22;
        b = 32;
        a = 255;
      }
      if (dist >= 5.2 && dist <= 7.0) {
        // Aperture amber rim
        r = 255;
        g = 140;
        b = 26;
        a = 255;
      }
      if (dist <= 3.1) {
        // Glowing amber core
        r = 255;
        g = 162;
        b = 42;
        a = 255;
      }
      if (dist <= 1.35) {
        // Hot white-yellow iris center
        r = 255;
        g = 240;
        b = 200;
        a = 255;
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);

  return nativeImage.createFromBuffer(png);
}

// ---------------------------------------------------------------------------
// Daemon health check & auto-launcher
// ---------------------------------------------------------------------------
async function isDaemonHealthy() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`${BASE_URL}/api/health`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function ensureDaemonRunning() {
  if (await isDaemonHealthy()) {
    return;
  }

  const daemonEntry = path.resolve(__dirname, "../../daemon/dist/index.js");
  if (!existsSync(daemonEntry)) {
    console.error(`[GLaDOS Overlay] Daemon build not found at ${daemonEntry}. Run "npm run build" first.`);
    return;
  }

  console.log(`[GLaDOS Overlay] Starting GLaDOS daemon at ${daemonEntry}...`);
  const env = {
    ...process.env,
    GLADOS_PORT: String(PORT),
    GLADOS_HOST: HOST,
  };
  delete env.ELECTRON_RUN_AS_NODE;

  try {
    daemonProcess = spawn("node", [daemonEntry], {
      cwd: path.resolve(__dirname, "../../.."),
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    daemonProcess = spawn(process.execPath, [daemonEntry], {
      cwd: path.resolve(__dirname, "../../.."),
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  daemonProcess.stdout?.on("data", (chunk) => {
    process.stdout.write(`[daemon] ${chunk}`);
  });
  daemonProcess.stderr?.on("data", (chunk) => {
    process.stderr.write(`[daemon] ${chunk}`);
  });
  daemonProcess.on("exit", (code) => {
    console.log(`[GLaDOS Overlay] Daemon exited with code ${code ?? "null"}`);
    daemonProcess = null;
  });

  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    if (await isDaemonHealthy()) {
      console.log("[GLaDOS Overlay] Daemon is healthy.");
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  console.warn("[GLaDOS Overlay] Daemon did not respond within 9s; loading overlay anyway.");
}

// ---------------------------------------------------------------------------
// HUD Window & Click-Through Targeting Ring Window
// ---------------------------------------------------------------------------
function createHudWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const initialX = Math.round(workArea.x + (workArea.width - HUD_WIDTH) / 2);
  const initialY = Math.round(workArea.y + 18);

  hudWindow = new BrowserWindow({
    title: "GLaDOS Overlay",
    x: initialX,
    y: initialY,
    width: HUD_WIDTH,
    height: HUD_INITIAL_HEIGHT,
    show: !START_MINIMIZED,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  hudWindow.setAlwaysOnTop(true, "screen-saver");
  hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  void hudWindow.loadURL(OVERLAY_URL);

  hudWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hudWindow?.hide();
    }
  });

  hudWindow.on("closed", () => {
    hudWindow = null;
  });
}

function createRingWindow() {
  ringWindow = new BrowserWindow({
    title: "GLaDOS Overlay Target",
    width: RING_SIZE,
    height: RING_SIZE,
    show: false,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    hasShadow: false,
    fullscreenable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  ringWindow.setIgnoreMouseEvents(true, { forward: true });
  ringWindow.setAlwaysOnTop(true, "screen-saver");
  ringWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  void ringWindow.loadFile(path.join(__dirname, "target-ring.html"));

  ringWindow.on("closed", () => {
    ringWindow = null;
  });
}

function showAndFocusHud() {
  if (!hudWindow) {
    createHudWindow();
  }
  if (!hudWindow) return;
  hudWindow.show();
  hudWindow.focus();
  hudWindow.webContents.send("overlay:focus-input");
}

function toggleHud() {
  if (!hudWindow) {
    showAndFocusHud();
    return;
  }
  if (hudWindow.isVisible() && hudWindow.isFocused()) {
    hudWindow.hide();
  } else {
    showAndFocusHud();
  }
}

function triggerGlobalKill() {
  if (!hudWindow) return;
  if (!hudWindow.isVisible()) {
    hudWindow.showInactive();
  }
  hudWindow.webContents.send("overlay:global-kill");
}

function flashTargetAt(physicalX, physicalY, label) {
  if (!ringWindow) createRingWindow();
  if (!ringWindow) return;

  const px = Number(physicalX);
  const py = Number(physicalY);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return;

  // Convert physical Windows screen pixels (from DPI-aware desktop.ts) to Electron DIP coordinates
  let dipPoint = { x: Math.round(px), y: Math.round(py) };
  try {
    if (typeof screen.screenToDipPoint === "function") {
      dipPoint = screen.screenToDipPoint({ x: Math.round(px), y: Math.round(py) });
    }
  } catch {
    // fallback to raw coords
  }

  const winX = Math.round(dipPoint.x - RING_SIZE / 2);
  const winY = Math.round(dipPoint.y - RING_SIZE / 2);

  ringWindow.setResizable(true);
  ringWindow.setBounds({ x: winX, y: winY, width: RING_SIZE, height: RING_SIZE }, false);
  ringWindow.setResizable(false);
  ringWindow.setIgnoreMouseEvents(true, { forward: true });
  ringWindow.setAlwaysOnTop(true, "screen-saver");
  ringWindow.showInactive();

  const serializedLabel = JSON.stringify(label ? String(label).slice(0, 60) : "");
  void ringWindow.webContents
    .executeJavaScript(`window.flashApertureTarget && window.flashApertureTarget(${serializedLabel});`)
    .catch(() => {});

  if (ringHideTimer) clearTimeout(ringHideTimer);
  ringHideTimer = setTimeout(() => {
    ringWindow?.hide();
  }, 1150);
}

// ---------------------------------------------------------------------------
// System Tray & Global Shortcuts
// ---------------------------------------------------------------------------
function registerShortcuts() {
  const toggleCandidates = ["Alt+Space", "CommandOrControl+Shift+Space"];
  let registered = null;
  for (const accel of toggleCandidates) {
    if (globalShortcut.register(accel, toggleHud)) {
      registered = accel;
      break;
    }
  }
  activeToggleShortcut = registered ?? "Ctrl+Shift+G";

  // Always also bind Ctrl+Shift+G as a reliable GLaDOS shortcut
  if (activeToggleShortcut !== "CommandOrControl+Shift+G") {
    globalShortcut.register("CommandOrControl+Shift+G", toggleHud);
  }

  // Emergency Kill Switch
  globalShortcut.register("CommandOrControl+Shift+Escape", triggerGlobalKill);
}

function createTray() {
  const icon = buildApertureTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip(`GLaDOS Overlay (${activeToggleShortcut})`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `Mostrar / Ocultar HUD (${activeToggleShortcut})`,
      click: () => toggleHud(),
    },
    {
      label: "Abrir Consola Web Completa",
      click: () => {
        void shell.openExternal(BASE_URL);
      },
    },
    { type: "separator" },
    {
      label: "Parada de emergencia (Ctrl+Shift+Esc)",
      click: () => triggerGlobalKill(),
    },
    { type: "separator" },
    {
      label: "Salir de GLaDOS Overlay",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("click", () => toggleHud());
}

// ---------------------------------------------------------------------------
// IPC Handlers
// ---------------------------------------------------------------------------
ipcMain.on("overlay:show", () => {
  showAndFocusHud();
});

ipcMain.on("overlay:hide", () => {
  hudWindow?.hide();
});

ipcMain.on("overlay:quit", () => {
  isQuitting = true;
  app.quit();
});

ipcMain.on("overlay:open-console", () => {
  void shell.openExternal(BASE_URL);
});

ipcMain.on("overlay:set-height", (_event, rawHeight) => {
  if (!hudWindow) return;
  const clamped = Math.max(72, Math.min(640, Math.round(Number(rawHeight) || HUD_INITIAL_HEIGHT)));
  const bounds = hudWindow.getBounds();
  if (bounds.height === clamped) return;

  // Windows frameless non-resizable windows need resizable temporarily toggled for reliable setBounds
  hudWindow.setResizable(true);
  hudWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: clamped }, false);
  hudWindow.setResizable(false);
});

ipcMain.on("overlay:flash-target", (_event, payload) => {
  if (!payload || typeof payload !== "object") return;
  flashTargetAt(payload.x, payload.y, payload.label);
});

ipcMain.on("overlay:notify", (_event, payload) => {
  if (!payload || typeof payload !== "object") return;
  const title = String(payload.title || "GLaDOS").slice(0, 120);
  const body = String(payload.body || "").slice(0, 260);
  if (Notification.isSupported()) {
    const notif = new Notification({
      title,
      body,
      icon: buildApertureTrayIcon(),
    });
    notif.on("click", () => {
      showAndFocusHud();
    });
    notif.show();
  }
  if (payload.openHud) {
    showAndFocusHud();
  }
});

// ---------------------------------------------------------------------------
// App Lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(async () => {
  // Explicitly allow microphone capture for our local GLaDOS daemon origin
  const allowedOrigin = new URL(BASE_URL).origin;
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const reqUrl = webContents.getURL();
    const isLocal = reqUrl.startsWith(allowedOrigin);
    if (isLocal && (permission === "media" || permission === "audioCapture")) {
      callback(true);
      return;
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (
      requestingOrigin === allowedOrigin &&
      (permission === "media" || permission === "audioCapture")
    ) {
      return true;
    }
    return false;
  });

  await ensureDaemonRunning();
  writePidFile();
  createHudWindow();
  createRingWindow();
  registerShortcuts();
  createTray();
});

app.on("window-all-closed", (event) => {
  // Keep alive in System Tray until explicit Quit
  if (!isQuitting) {
    event.preventDefault();
  }
});

app.on("will-quit", () => {
  isQuitting = true;
  removePidFile();
  globalShortcut.unregisterAll();
  if (ringHideTimer) clearTimeout(ringHideTimer);
  if (daemonProcess && !daemonProcess.killed) {
    daemonProcess.kill();
    daemonProcess = null;
  }
});

