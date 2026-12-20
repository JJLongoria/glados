import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerWsMessage } from "@glados/shared";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface OverlayStatus {
  available: boolean;
  running: boolean;
  pid: number | null;
  error: string | null;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export class OverlayManager {
  private readonly pidFile: string;
  private readonly launcherPath: string | null;
  private readonly port: number;
  private readonly host: string;
  private readonly homeDir: string;
  private readonly broadcast: (msg: ServerWsMessage) => void;
  private child: ChildProcess | null = null;
  private lastError: string | null = null;

  constructor(options: {
    homeDir: string;
    port: number;
    host: string;
    broadcast: (msg: ServerWsMessage) => void;
  }) {
    this.homeDir = options.homeDir;
    this.pidFile = path.join(options.homeDir, "overlay.pid");
    this.port = options.port;
    this.host = options.host;
    this.broadcast = options.broadcast;

    const candidates = [
      path.resolve(__dirname, "../../../overlay/src/launch.mjs"),
      path.resolve(__dirname, "../../../../overlay/src/launch.mjs"),
    ];
    this.launcherPath = candidates.find((p) => fs.existsSync(p)) ?? null;
  }

  private readPidFile(): number | null {
    try {
      if (!fs.existsSync(this.pidFile)) return null;
      const raw = fs.readFileSync(this.pidFile, "utf8").trim();
      const pid = Number(raw);
      if (!Number.isInteger(pid) || pid <= 0) return null;
      if (isProcessAlive(pid)) return pid;
      // Clean up stale PID file
      try {
        fs.unlinkSync(this.pidFile);
      } catch {
        // ignore
      }
      return null;
    } catch {
      return null;
    }
  }

  private getActivePid(): number | null {
    const filePid = this.readPidFile();
    if (filePid) return filePid;
    if (this.child && this.child.exitCode === null && !this.child.killed && this.child.pid) {
      if (isProcessAlive(this.child.pid)) return this.child.pid;
    }
    return null;
  }

  getStatus(): OverlayStatus {
    const pid = this.getActivePid();
    return {
      available: this.launcherPath !== null,
      running: pid !== null,
      pid,
      error: this.lastError,
    };
  }

  async start(overlayOrigin?: string): Promise<OverlayStatus> {
    if (!this.launcherPath) {
      this.lastError = "No se encontró apps/overlay/src/launch.mjs";
      return this.getStatus();
    }

    const existingPid = this.getActivePid();
    if (existingPid) {
      this.broadcast({ type: "overlay.command", action: "show" });
      return this.getStatus();
    }

    this.lastError = null;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GLADOS_PORT: String(this.port),
      GLADOS_HOST: this.host,
      GLADOS_HOME: this.homeDir,
    };
    delete env.ELECTRON_RUN_AS_NODE;

    if (overlayOrigin && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(overlayOrigin)) {
      env.GLADOS_OVERLAY_URL = overlayOrigin;
    }

    const child = spawn(process.execPath, [this.launcherPath], {
      cwd: path.resolve(this.launcherPath, "../.."),
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    this.child = child;
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
    });
    child.on("exit", (code) => {
      if (this.child === child) {
        this.child = null;
      }
      if (code && code !== 0 && stderrTail.trim()) {
        this.lastError = stderrTail.trim();
      }
    });

    // Wait briefly for Electron to write overlay.pid or stay alive
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (this.readPidFile() !== null) break;
      if (child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    return this.getStatus();
  }

  async stop(): Promise<OverlayStatus> {
    const pid = this.getActivePid();
    if (!pid) {
      return this.getStatus();
    }

    // 1. Ask Electron to quit gracefully via WebSocket so Windows tray icon disappears cleanly
    this.broadcast({ type: "overlay.command", action: "quit" });

    const deadline = Date.now() + 1400;
    while (Date.now() < deadline) {
      if (this.getActivePid() === null) {
        return this.getStatus();
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    // 2. Fallback: terminate process if it didn't exit via WS
    const remainingPid = this.getActivePid();
    if (remainingPid) {
      try {
        process.kill(remainingPid, "SIGTERM");
      } catch {
        // ignore
      }
    }
    if (this.child && this.child.exitCode === null) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(this.pidFile)) fs.unlinkSync(this.pidFile);
    } catch {
      // ignore
    }

    await new Promise((r) => setTimeout(r, 200));
    return this.getStatus();
  }
}

