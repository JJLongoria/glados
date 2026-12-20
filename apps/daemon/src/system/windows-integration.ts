import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import type { WindowsIntegrationStatus } from "@glados/shared";

const execFileAsync = promisify(execFile);

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp 32x32 Aperture Science amber eye icon wrapped in a standard
 * Windows `.ico` container (PNG-in-ICO, natively supported on Windows Vista–11).
 */
export function buildApertureIcoBuffer(): Buffer {
  const size = 32;
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (dist <= 15.2) {
        // Dark titanium housing
        r = 14;
        g = 18;
        b = 26;
        a = 255;
      }
      if (dist >= 13.4 && dist <= 15.0) {
        // Subtle metallic bezel
        r = 46;
        g = 56;
        b = 76;
        a = 255;
      }
      if (dist >= 10.2 && dist <= 13.2) {
        // Aperture amber outer ring
        r = 255;
        g = 140;
        b = 26;
        a = 255;
      }
      if (dist >= 7.0 && dist < 10.2) {
        // Inner dark aperture chamber
        r = 18;
        g = 22;
        b = 32;
        a = 255;
      }
      if (dist <= 6.8) {
        // Glowing amber optic core
        r = 255;
        g = 158;
        b = 34;
        a = 255;
      }
      if (dist <= 3.2) {
        // Bright iris center
        r = 255;
        g = 236;
        b = 188;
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
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw);
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    pngSig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);

  // ICONDIR (6 bytes) + ICONDIRENTRY (16 bytes) = 22-byte header
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = ICO
  header.writeUInt16LE(1, 4); // count: 1 image
  header[6] = size; // width
  header[7] = size; // height
  header[8] = 0; // color palette
  header[9] = 0; // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14); // image size
  header.writeUInt32LE(22, 18); // offset to image data

  return Buffer.concat([header, png]);
}

function psSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export interface WindowsIntegrationOptions {
  desktopDir?: string;
  startMenuProgramsDir?: string;
  startupDir?: string;
  electronExe?: string;
}

/**
 * Manages Windows zero-terminal shortcuts (Desktop, Start Menu, and Startup autostart)
 * by creating `.lnk` files pointing directly to Electron's Windows GUI executable,
 * which silently starts the GLaDOS daemon with `windowsHide: true` and keeps the HUD in the tray.
 */
export class WindowsIntegrationService {
  private cachedDesktopDir: string | null = null;
  private readonly shortcutName = "GLaDOS.lnk";

  constructor(
    private readonly homeDir: string,
    private readonly projectRoot: string,
    private readonly options?: WindowsIntegrationOptions
  ) {}

  private isSupported(): boolean {
    return process.platform === "win32";
  }

  private getElectronExe(): string {
    if (this.options?.electronExe) return this.options.electronExe;
    return path.join(this.projectRoot, "node_modules", "electron", "dist", "electron.exe");
  }

  private getOverlayDir(): string {
    return path.join(this.projectRoot, "apps", "overlay");
  }

  private getIconPath(): string {
    return path.join(this.homeDir, "glados.ico");
  }

  private resolveDesktopDirSync(): string {
    if (this.options?.desktopDir) return this.options.desktopDir;
    if (this.cachedDesktopDir) return this.cachedDesktopDir;

    // Prefer OneDrive Desktop if present and real Desktop doesn't exist
    const userHome = os.homedir();
    const oneDriveDesktop = process.env.OneDrive
      ? path.join(process.env.OneDrive, "Desktop")
      : "";
    const defaultDesktop = path.join(userHome, "Desktop");

    if (oneDriveDesktop && fs.existsSync(oneDriveDesktop) && !fs.existsSync(defaultDesktop)) {
      this.cachedDesktopDir = oneDriveDesktop;
      return oneDriveDesktop;
    }
    return defaultDesktop;
  }

  private async resolveDesktopDirAsync(): Promise<string> {
    if (this.options?.desktopDir) return this.options.desktopDir;
    if (this.cachedDesktopDir) return this.cachedDesktopDir;
    if (!this.isSupported()) return path.join(os.homedir(), "Desktop");

    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetFolderPath('Desktop')"],
        { windowsHide: true, timeout: 5000 }
      );
      const resolved = stdout.trim();
      if (resolved && fs.existsSync(resolved)) {
        this.cachedDesktopDir = resolved;
        return resolved;
      }
    } catch {
      // fallback below
    }
    const fallback = this.resolveDesktopDirSync();
    this.cachedDesktopDir = fallback;
    return fallback;
  }

  private getStartMenuProgramsDir(): string {
    if (this.options?.startMenuProgramsDir) return this.options.startMenuProgramsDir;
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
  }

  private getStartupDir(): string {
    if (this.options?.startupDir) return this.options.startupDir;
    return path.join(this.getStartMenuProgramsDir(), "Startup");
  }

  ensureIconFile(): string {
    const iconPath = this.getIconPath();
    fs.mkdirSync(path.dirname(iconPath), { recursive: true });
    if (!fs.existsSync(iconPath)) {
      fs.writeFileSync(iconPath, buildApertureIcoBuffer());
    }
    return iconPath;
  }

  async getStatus(): Promise<WindowsIntegrationStatus> {
    const desktopDir = await this.resolveDesktopDirAsync();
    const startMenuDir = this.getStartMenuProgramsDir();
    const startupDir = this.getStartupDir();

    const desktopPath = path.join(desktopDir, this.shortcutName);
    const startMenuPath = path.join(startMenuDir, this.shortcutName);
    const startupPath = path.join(startupDir, this.shortcutName);
    const iconPath = this.getIconPath();

    const daemonEntry = path.join(this.projectRoot, "apps", "daemon", "dist", "index.js");
    const webEntry = path.join(this.projectRoot, "apps", "web", "dist", "index.html");

    return {
      supported: this.isSupported(),
      autoStartEnabled: fs.existsSync(startupPath),
      desktopShortcutExists: fs.existsSync(desktopPath),
      startMenuShortcutExists: fs.existsSync(startMenuPath),
      electronAvailable: fs.existsSync(this.getElectronExe()),
      daemonBuilt: fs.existsSync(daemonEntry),
      webBuilt: fs.existsSync(webEntry),
      iconPath,
      startupPath,
      desktopPath,
      startMenuPath,
    };
  }

  private async createWindowsShortcut(params: {
    lnkPath: string;
    minimized: boolean;
    description: string;
  }): Promise<void> {
    if (!this.isSupported()) {
      throw new Error("Los accesos directos de Windows solo están disponibles en Windows.");
    }

    const electronExe = this.getElectronExe();
    if (!fs.existsSync(electronExe)) {
      throw new Error(
        `No se encontró electron.exe en ${electronExe}. Ejecuta "npm install" primero.`
      );
    }

    const overlayDir = this.getOverlayDir();
    if (!fs.existsSync(overlayDir)) {
      throw new Error(`No se encontró la carpeta del Overlay en ${overlayDir}.`);
    }

    const iconPath = this.ensureIconFile();
    fs.mkdirSync(path.dirname(params.lnkPath), { recursive: true });

    const args = params.minimized ? `"${overlayDir}" --minimized` : `"${overlayDir}"`;

    const scriptLines = [
      "$ErrorActionPreference = 'Stop'",
      "$ws = New-Object -ComObject WScript.Shell",
      `$s = $ws.CreateShortcut(${psSingleQuote(params.lnkPath)})`,
      `$s.TargetPath = ${psSingleQuote(electronExe)}`,
      `$s.Arguments = ${psSingleQuote(args)}`,
      `$s.WorkingDirectory = ${psSingleQuote(overlayDir)}`,
      `$s.IconLocation = ${psSingleQuote(`${iconPath},0`)}`,
      `$s.Description = ${psSingleQuote(params.description)}`,
      "$s.Save()",
    ];

    const tmpScript = path.join(
      os.tmpdir(),
      `glados-shortcut-${process.pid}-${Date.now()}.ps1`
    );
    // Write UTF-8 with BOM so Windows PowerShell 5.1 preserves accents/spaces in user profile paths
    fs.writeFileSync(tmpScript, "\uFEFF" + scriptLines.join("\r\n") + "\r\n", "utf8");

    try {
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tmpScript],
        { windowsHide: true, timeout: 10_000 }
      );
    } finally {
      try {
        if (fs.existsSync(tmpScript)) fs.unlinkSync(tmpScript);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  private removeShortcut(lnkPath: string): void {
    if (fs.existsSync(lnkPath)) {
      fs.unlinkSync(lnkPath);
    }
  }

  async setAutoStart(enabled: boolean): Promise<WindowsIntegrationStatus> {
    const startupPath = path.join(this.getStartupDir(), this.shortcutName);
    if (enabled) {
      await this.createWindowsShortcut({
        lnkPath: startupPath,
        minimized: true,
        description: "GLaDOS — Aperture Agentic OS (Inicio automático en bandeja del sistema)",
      });
    } else {
      this.removeShortcut(startupPath);
    }
    return this.getStatus();
  }

  async setDesktopShortcut(enabled: boolean): Promise<WindowsIntegrationStatus> {
    const desktopDir = await this.resolveDesktopDirAsync();
    const desktopPath = path.join(desktopDir, this.shortcutName);
    if (enabled) {
      await this.createWindowsShortcut({
        lnkPath: desktopPath,
        minimized: false,
        description: "GLaDOS — Aperture Agentic OS",
      });
    } else {
      this.removeShortcut(desktopPath);
    }
    return this.getStatus();
  }

  async setStartMenuShortcut(enabled: boolean): Promise<WindowsIntegrationStatus> {
    const startMenuPath = path.join(this.getStartMenuProgramsDir(), this.shortcutName);
    if (enabled) {
      await this.createWindowsShortcut({
        lnkPath: startMenuPath,
        minimized: false,
        description: "GLaDOS — Aperture Agentic OS",
      });
    } else {
      this.removeShortcut(startMenuPath);
    }
    return this.getStatus();
  }
}

