import fs from "node:fs";
import path from "node:path";
import type {
  JanitorBucketStats,
  JanitorRunReport,
  JanitorStatus,
} from "@glados/shared";
import type { GladosPaths } from "../config/paths.js";
import type { ConfigStore } from "../config/store.js";
import type { GladosDatabase } from "../db/database.js";
import type { ProjectManager } from "../projects/manager.js";

const DAY_MS = 24 * 60 * 60 * 1000;

interface ScannedFile {
  absPath: string;
  size: number;
  mtimeMs: number;
  expired: boolean;
}

function collectFilesInDirs(
  dirs: string[],
  retentionDays: number,
  options?: { protectedPaths?: Set<string> }
): ScannedFile[] {
  const cutoffMs = Date.now() - retentionDays * DAY_MS;
  const seen = new Set<string>();
  const out: ScannedFile[] = [];

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.resolve(dir, entry.name);
      if (seen.has(full)) continue;
      seen.add(full);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          const isProtected = options?.protectedPaths?.has(full) ?? false;
          out.push({
            absPath: full,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            expired: !isProtected && stat.mtimeMs < cutoffMs,
          });
        } catch {
          // ignore race conditions
        }
      }
    }
  };

  for (const dir of dirs) {
    walk(path.resolve(dir));
  }
  return out;
}

function summarizeBucket(files: ScannedFile[], retentionDays: number): JanitorBucketStats {
  let bytes = 0;
  let expiredCount = 0;
  let expiredBytes = 0;
  for (const f of files) {
    bytes += f.size;
    if (f.expired) {
      expiredCount += 1;
      expiredBytes += f.size;
    }
  }
  return {
    count: files.length,
    bytes,
    expiredCount,
    expiredBytes,
    retentionDays,
  };
}

/**
 * Automatic Janitor & SQLite maintenance service:
 * cleans old screenshots, offloaded tool results, and stale archived transcripts
 * (preserving any transcript still referenced by active session compactions)
 * plus runs SQLite WAL checkpoint + VACUUM.
 */
export class JanitorService {
  private lastRunAt: string | null = null;
  private lastReport: JanitorRunReport | null = null;
  private bootTimer: NodeJS.Timeout | null = null;
  private dailyTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly paths: GladosPaths,
    private readonly configStore: ConfigStore,
    private readonly database: GladosDatabase,
    private readonly projectManager?: ProjectManager
  ) {}

  private getScreenshotDirs(): string[] {
    const cfg = this.configStore.get();
    const dirs = new Set<string>([
      path.join(this.paths.homeDir, "screenshots"),
      path.join(this.paths.homeDir, ".glados-screenshots"),
    ]);
    if (cfg.workspacePath) {
      dirs.add(path.join(cfg.workspacePath, ".glados-screenshots"));
    }
    if (this.projectManager) {
      for (const proj of this.projectManager.list()) {
        dirs.add(path.join(proj.rootPath, ".glados-screenshots"));
      }
    }
    return [...dirs];
  }

  private scanAll() {
    const cfg = this.configStore.get();
    const activeTranscripts = this.database.listActiveCompactionTranscriptPaths();

    const screenshotFiles = collectFilesInDirs(
      this.getScreenshotDirs(),
      cfg.janitorScreenshotsDays
    );
    const toolResultFiles = collectFilesInDirs(
      [this.paths.toolResultsDir],
      cfg.janitorToolResultsDays
    );
    const transcriptFiles = collectFilesInDirs(
      [this.paths.transcriptsDir],
      cfg.janitorTranscriptsDays,
      { protectedPaths: activeTranscripts }
    );

    return { cfg, screenshotFiles, toolResultFiles, transcriptFiles };
  }

  getStatus(): JanitorStatus {
    const { cfg, screenshotFiles, toolResultFiles, transcriptFiles } = this.scanAll();
    const screenshots = summarizeBucket(screenshotFiles, cfg.janitorScreenshotsDays);
    const toolResults = summarizeBucket(toolResultFiles, cfg.janitorToolResultsDays);
    const transcripts = summarizeBucket(transcriptFiles, cfg.janitorTranscriptsDays);

    return {
      autoEnabled: cfg.janitorAutoEnabled,
      dbBytes: this.database.getDbSizeBytes(),
      screenshots,
      toolResults,
      transcripts,
      totalReclaimableBytes:
        screenshots.expiredBytes + toolResults.expiredBytes + transcripts.expiredBytes,
      lastRunAt: this.lastRunAt,
      lastReport: this.lastReport,
    };
  }

  runCleanup(options?: { vacuum?: boolean; dryRun?: boolean }): JanitorRunReport {
    const dryRun = options?.dryRun ?? false;
    const doVacuum = options?.vacuum ?? true;
    const { screenshotFiles, toolResultFiles, transcriptFiles } = this.scanAll();

    let deletedScreenshots = 0;
    let deletedToolResults = 0;
    let deletedTranscripts = 0;
    let freedBytes = 0;
    const errors: string[] = [];

    const deleteExpired = (files: ScannedFile[], counter: () => void) => {
      for (const f of files) {
        if (!f.expired) continue;
        if (dryRun) {
          freedBytes += f.size;
          counter();
          continue;
        }
        try {
          fs.unlinkSync(f.absPath);
          freedBytes += f.size;
          counter();
        } catch (err) {
          errors.push(`${f.absPath}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    deleteExpired(screenshotFiles, () => {
      deletedScreenshots += 1;
    });
    deleteExpired(toolResultFiles, () => {
      deletedToolResults += 1;
    });
    deleteExpired(transcriptFiles, () => {
      deletedTranscripts += 1;
    });

    let dbBytesBefore = this.database.getDbSizeBytes();
    let dbBytesAfter = dbBytesBefore;
    let vacuumed = false;

    if (doVacuum && !dryRun) {
      try {
        const res = this.database.vacuum();
        dbBytesBefore = res.bytesBefore;
        dbBytesAfter = res.bytesAfter;
        vacuumed = true;
      } catch (err) {
        errors.push(`SQLite VACUUM: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const report: JanitorRunReport = {
      ranAt: new Date().toISOString(),
      dryRun,
      deletedScreenshots,
      deletedToolResults,
      deletedTranscripts,
      freedBytes,
      vacuumed,
      dbBytesBefore,
      dbBytesAfter,
      errors,
    };

    if (!dryRun) {
      this.lastRunAt = report.ranAt;
      this.lastReport = report;
    }

    return report;
  }

  startAutoSchedule(): void {
    this.stopAutoSchedule();
    this.bootTimer = setTimeout(() => {
      if (this.configStore.get().janitorAutoEnabled) {
        try {
          this.runCleanup({ vacuum: true });
        } catch {
          // non-fatal
        }
      }
    }, 60_000);
    this.bootTimer.unref?.();

    this.dailyTimer = setInterval(() => {
      if (this.configStore.get().janitorAutoEnabled) {
        try {
          this.runCleanup({ vacuum: true });
        } catch {
          // non-fatal
        }
      }
    }, DAY_MS);
    this.dailyTimer.unref?.();
  }

  stopAutoSchedule(): void {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.dailyTimer) {
      clearInterval(this.dailyTimer);
      this.dailyTimer = null;
    }
  }
}

