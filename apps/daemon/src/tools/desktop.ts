import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const WIN32_ENUM_PREAMBLE = String.raw`
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class Win32Desktop {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion U;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public class WinInfo {
    public IntPtr Hwnd;
    public uint Pid;
    public string Title;
    public int X;
    public int Y;
    public int Width;
    public int Height;
    public bool Minimized;
  }

  public static void SendUnicodeString(string text) {
    if (string.IsNullOrEmpty(text)) return;
    int size = Marshal.SizeOf(typeof(INPUT));
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') {
        TapVk(0x0D);
        continue;
      }
      var inputs = new INPUT[2];
      inputs[0].type = 1; // INPUT_KEYBOARD
      inputs[0].U.ki.wVk = 0;
      inputs[0].U.ki.wScan = (ushort)c;
      inputs[0].U.ki.dwFlags = 0x0004; // KEYEVENTF_UNICODE

      inputs[1].type = 1;
      inputs[1].U.ki.wVk = 0;
      inputs[1].U.ki.wScan = (ushort)c;
      inputs[1].U.ki.dwFlags = 0x0004 | 0x0002; // KEYEVENTF_UNICODE | KEYEVENTF_KEYUP

      SendInput(2, inputs, size);
      System.Threading.Thread.Sleep(6);
    }
  }

  public static void TapVk(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(15);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }

  public static void TapCtrlKey(byte vk) {
    keybd_event(0x11, 0, 0, UIntPtr.Zero); // VK_CONTROL down
    System.Threading.Thread.Sleep(15);
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(20);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
    System.Threading.Thread.Sleep(15);
    keybd_event(0x11, 0, 2, UIntPtr.Zero); // VK_CONTROL up
  }

  public static void ForceRestoreAndFocus(IntPtr hWnd) {
    IntPtr root = GetAncestor(hWnd, 2);
    if (root == IntPtr.Zero) root = hWnd;
    IntPtr fg = GetForegroundWindow();
    uint curTid = GetCurrentThreadId();
    uint dummy;
    uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
    uint targetTid = GetWindowThreadProcessId(root, out dummy);

    if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, true);
    if (targetTid != 0 && targetTid != curTid) AttachThreadInput(curTid, targetTid, true);
    try {
      ShowWindow(root, 5); // SW_SHOW
      if (IsIconic(root)) ShowWindow(root, 9); // SW_RESTORE
      BringWindowToTop(root);
      SetForegroundWindow(root);
    } finally {
      if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, false);
      if (targetTid != 0 && targetTid != curTid) AttachThreadInput(curTid, targetTid, false);
    }
  }

  public static List<WinInfo> GetVisibleWindows() {
    var list = new List<WinInfo>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (title.Length == 0) return true;
      bool minimized = IsIconic(hWnd);
      RECT r;
      if (!GetWindowRect(hWnd, out r)) return true;
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (!minimized && (w < 40 || h < 40)) return true;
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      list.Add(new WinInfo { Hwnd = hWnd, Pid = pid, Title = title, X = r.Left, Y = r.Top, Width = w, Height = h, Minimized = minimized });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
[void][Win32Desktop]::SetProcessDPIAware()
`;

const PS_UIA_HELPERS = String.raw`
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Clean-Whitespace([string]$s) {
  if ([string]::IsNullOrEmpty($s)) { return "" }
  return [System.Text.RegularExpressions.Regex]::Replace($s, '\s+', ' ').Trim()
}

function Remove-Diacritics([string]$s) {
  if ([string]::IsNullOrEmpty($s)) { return "" }
  $norm = $s.Normalize([System.Text.NormalizationForm]::FormD)
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $norm.ToCharArray()) {
    if ([System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch) -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) {
      [void]$sb.Append($ch)
    }
  }
  return $sb.ToString().ToLowerInvariant()
}

function Get-ControlTypeShort($ct) {
  $prog = $ct.ProgrammaticName
  if ($prog.StartsWith("ControlType.")) {
    return $prog.Substring(12)
  }
  return $prog
}

function Is-GladosConsoleTitle([string]$title) {
  $low = Remove-Diacritics($title)
  return ($low.Contains("glados") -and ($low.Contains("aperture") -or $low.Contains("overlay")))
}

function Match-WindowFilter([string]$title, [string]$procName, [string]$filter) {
  if ($filter.Length -ge 3 -and $filter.StartsWith("/") -and $filter.EndsWith("/")) {
    $pattern = $filter.Substring(1, $filter.Length - 2)
    try {
      return ([System.Text.RegularExpressions.Regex]::IsMatch($title, $pattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) -or
             ([System.Text.RegularExpressions.Regex]::IsMatch($procName, $pattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase))
    } catch {}
  }
  $needle = Remove-Diacritics($filter)
  return (Remove-Diacritics($title)).Contains($needle) -or (Remove-Diacritics($procName)).Contains($needle)
}

function Get-MatchingWindowHandles([string]$titleFilter) {
  $handles = New-Object System.Collections.ArrayList
  $seen = New-Object 'System.Collections.Generic.HashSet[long]'
  $allWins = [Win32Desktop]::GetVisibleWindows()
  $wantsGlados = (-not [string]::IsNullOrWhiteSpace($titleFilter)) -and (Remove-Diacritics($titleFilter)).Contains("glados")

  if (-not [string]::IsNullOrWhiteSpace($titleFilter)) {
    $matchedPids = New-Object 'System.Collections.Generic.HashSet[uint32]'
    foreach ($w in $allWins) {
      if (-not $wantsGlados -and (Is-GladosConsoleTitle $w.Title)) { continue }
      $procName = ""
      try { $procName = (Get-Process -Id $w.Pid -ErrorAction SilentlyContinue).ProcessName } catch {}
      if (Match-WindowFilter $w.Title $procName $titleFilter) {
        if ($seen.Add($w.Hwnd.ToInt64())) {
          [void]$handles.Add([PSCustomObject]@{ Hwnd = $w.Hwnd; Title = $w.Title; Process = $procName; Win = $w })
          [void]$matchedPids.Add($w.Pid)
        }
      }
    }
    if ($matchedPids.Count -gt 0) {
      try {
        $childPids = New-Object 'System.Collections.Generic.HashSet[uint32]'
        $cimProcs = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR Name='WebViewHost.exe'" -ErrorAction SilentlyContinue
        foreach ($cp in $cimProcs) {
          if ($matchedPids.Contains([uint32]$cp.ParentProcessId)) {
            [void]$childPids.Add([uint32]$cp.ProcessId)
          }
        }
        foreach ($w in $allWins) {
          if (-not $wantsGlados -and (Is-GladosConsoleTitle $w.Title)) { continue }
          if ($childPids.Contains($w.Pid) -and $seen.Add($w.Hwnd.ToInt64())) {
            [void]$handles.Add([PSCustomObject]@{ Hwnd = $w.Hwnd; Title = $w.Title; Process = "msedgewebview2"; Win = $w })
          }
        }
      } catch {}
    }
    # Strict filter: NEVER silently fall back to foreground window (which may be GLaDOS Console!)
    return $handles
  }

  $fg = [Win32Desktop]::GetForegroundWindow()
  if ($fg -ne [IntPtr]::Zero) {
    $fgWin = $allWins | Where-Object { $_.Hwnd -eq $fg } | Select-Object -First 1
    $fgTitle = if ($fgWin) { $fgWin.Title } else { "" }
    if (-not (Is-GladosConsoleTitle $fgTitle)) {
      [void]$handles.Add([PSCustomObject]@{ Hwnd = $fg; Title = $fgTitle; Process = ""; Win = $fgWin })
    }
  }
  return $handles
}

function Get-ElementTextValue($el) {
  $val = ""
  try {
    $vp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
      $val = $vp.Current.Value
    }
  } catch {}
  if ([string]::IsNullOrEmpty($val)) {
    try {
      $tp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
        $val = $tp.DocumentRange.GetText(4000)
      }
    } catch {}
  }
  # WebView2 / Electron contenteditable editors (like WhatsApp Lexical) store typed text in child Text elements
  if ([string]::IsNullOrEmpty($val)) {
    try {
      $textCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
      $children = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $textCond)
      $parentName = Clean-Whitespace($el.Current.Name)
      $parts = New-Object System.Collections.ArrayList
      foreach ($ch in $children) {
        $t = Clean-Whitespace($ch.Current.Name)
        if ($t.Length -gt 0 -and $t -ne $parentName) {
          [void]$parts.Add($t)
        }
      }
      if ($parts.Count -gt 0) {
        $val = ($parts -join " ")
      }
    } catch {}
  }
  if ($null -eq $val) { $val = "" }
  return $val.Replace([string][char]13, "").Trim()
}

function Focus-Handle([IntPtr]$hwnd) {
  [Win32Desktop]::ForceRestoreAndFocus($hwnd)
  Start-Sleep -Milliseconds 150
}
`;

/**
 * Runs a PowerShell script via a temporary UTF-8 BOM `.ps1` file so scripts never hit
 * Windows's 32KB command-line limit (`ENAMETOOLONG`) and never suffer shell-escaping bugs.
 */
function runPowerShell(script: string, timeoutMs = 20_000, signal?: AbortSignal): Promise<string> {
  if (process.platform !== "win32") {
    return Promise.reject(
      new Error("Desktop control bridge v1 currently supports Windows hosts only.")
    );
  }

  return new Promise((resolve, reject) => {
    const tempFile = path.join(os.tmpdir(), `glados-ps-${crypto.randomUUID()}.ps1`);
    // UTF-8 BOM ensures Windows PowerShell 5.1 reads accented characters as UTF-8
    fs.writeFileSync(tempFile, `\uFEFF${script}`, "utf8");

    const cleanupFile = () => {
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // ignore
      }
    };

    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", tempFile],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const timer = setTimeout(() => {
      child.kill();
      cleanupFile();
      reject(new Error(`Desktop action timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const onAbort = () => {
      child.kill();
      cleanupFile();
      reject(new Error("Desktop action aborted by user (Kill Switch)."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      cleanupFile();
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `PowerShell exited with code ${code}`));
        return;
      }
      resolve(stdout.trim());
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      cleanupFile();
      reject(err);
    });
  });
}

function psSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function waitDesktop(ms: number, signal?: AbortSignal): Promise<string> {
  const clamped = Math.min(Math.max(Math.round(ms), 100), 10_000);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, clamped);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Wait aborted by user."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  return `Waited ${clamped}ms.`;
}

export async function listWindows(signal?: AbortSignal): Promise<string> {
  const script = `
${WIN32_ENUM_PREAMBLE}
$fg = [Win32Desktop]::GetForegroundWindow()
$wins = [Win32Desktop]::GetVisibleWindows() | ForEach-Object {
  $procName = ""
  try { $procName = (Get-Process -Id $_.Pid -ErrorAction SilentlyContinue).ProcessName } catch {}
  [PSCustomObject]@{
    pid = $_.Pid
    process = $procName
    title = $_.Title
    focused = ($_.Hwnd -eq $fg)
    minimized = $_.Minimized
    x = $_.X
    y = $_.Y
    w = $_.Width
    h = $_.Height
    centerX = [int]($_.X + ($_.Width / 2))
    centerY = [int]($_.Y + ($_.Height / 2))
  }
}
$wins | ConvertTo-Json -Depth 3 -Compress
`;
  const raw = await runPowerShell(script, 12_000, signal);
  return raw || "[]";
}

/**
 * Inspects interactive UI elements across ALL windows matching `windowTitle`
 * (including child `msedgewebview2` / WebView2 windows) and returns a compact,
 * token-efficient summary.
 */
export async function inspectUiTree(params: {
  windowTitle?: string;
  query?: string;
  includeText?: boolean;
  maxElements?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const maxElements = Math.min(Math.max(params.maxElements ?? 80, 10), 140);
  const titleFilter = params.windowTitle ? psSingleQuote(params.windowTitle) : "''";
  const queryFilter = params.query ? psSingleQuote(params.query.trim()) : "''";
  const includeTextFlag = params.includeText ? "$true" : "$false";

  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}

$targetTitle = ${titleFilter}
$query = Remove-Diacritics(${queryFilter})
$includeText = ${includeTextFlag}
$targets = Get-MatchingWindowHandles $targetTitle

if ($targets.Count -eq 0) {
  throw "No matching window found for windowTitle='${(params.windowTitle ?? "").replace(/'/g, "''")}' (GLaDOS Console is excluded by default). If the app is minimized/hidden, call desktop_focus_window first."
}

$conds = @(
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Hyperlink)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::CheckBox)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ComboBox)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::DataItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document))
)
if ($includeText -or $query -ne '') {
  $conds += (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text))
  $conds += (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Group))
}
$orCond = New-Object System.Windows.Automation.OrCondition($conds)

$lines = New-Object System.Collections.ArrayList
$winHeaders = New-Object System.Collections.ArrayList
$count = 0

foreach ($t in $targets) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($t.Hwnd)
    $wr = $root.Current.BoundingRectangle
    $cxW = if ([double]::IsInfinity($wr.Width)) { 0 } else { [int]($wr.Left + ($wr.Width / 2)) }
    $cyW = if ([double]::IsInfinity($wr.Height)) { 0 } else { [int]($wr.Top + ($wr.Height / 2)) }
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
    [void]$winHeaders.Add("Window: '$($t.Title)' ($($t.Process)) bounds=($([int]$wr.Left),$([int]$wr.Top),$([int]$wr.Width)x$([int]$wr.Height)) center=($cxW,$cyW) scanned=$($all.Count)")

    foreach ($el in $all) {
      if ($count -ge ${maxElements}) { break }
      try {
        $cur = $el.Current
        if ($cur.IsOffscreen) { continue }
        $rect = $cur.BoundingRectangle
        if ([double]::IsInfinity($rect.Width) -or $rect.Width -lt 4 -or $rect.Height -lt 4) { continue }
        $name = Clean-Whitespace($cur.Name)
        $autoId = Clean-Whitespace($cur.AutomationId)
        $help = Clean-Whitespace($cur.HelpText)
        $ct = $cur.ControlType
        $typeShort = Get-ControlTypeShort $ct
        if ($name.Length -eq 0 -and $autoId.Length -eq 0 -and $ct -ne [System.Windows.Automation.ControlType]::Edit -and $ct -ne [System.Windows.Automation.ControlType]::Document) { continue }

        if ($query -ne '') {
          $haystack = Remove-Diacritics("$name $autoId $help $typeShort")
          if (-not $haystack.Contains($query)) { continue }
        }

        $cx = [int]($rect.Left + ($rect.Width / 2))
        $cy = [int]($rect.Top + ($rect.Height / 2))
        $shortName = if ($name.Length -gt 80) { $name.Substring(0, 80) } else { $name }
        $idTag = if ($autoId.Length -gt 0) { " id=$autoId" } else { "" }
        $count++
        [void]$lines.Add("[$count] $typeShort '$shortName'$idTag @($cx,$cy) $([int]$rect.Width)x$([int]$rect.Height)")
      } catch {}
    }
  } catch {}
}

$nl = [Environment]::NewLine
$output = ($winHeaders -join $nl) + $nl + "--- Elements ($count) ---" + $nl + ($lines -join $nl)
Write-Output $output
`;

  const raw = await runPowerShell(script, 22_000, params.signal);
  return raw || "No matching UI elements found.";
}

/**
 * Resolves a UI element live by name/query across all matching windows (including WebView2)
 * and clicks its fresh center coordinates immediately.
 */
export async function clickElement(params: {
  windowTitle?: string;
  query: string;
  controlType?: string;
  button?: "left" | "right" | "double";
  index?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const titleFilter = params.windowTitle ? psSingleQuote(params.windowTitle) : "''";
  const queryFilter = psSingleQuote(params.query.trim());
  const ctFilter = params.controlType ? psSingleQuote(params.controlType.trim().toLowerCase()) : "''";
  const button = params.button ?? "left";
  const targetIndex = Math.max(0, params.index ?? 0);

  const clickCalls =
    button === "right"
      ? `[Win32Desktop]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30; [Win32Desktop]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)`
      : button === "double"
        ? `[Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)`
        : `[Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30; [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)`;

  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}

$targets = Get-MatchingWindowHandles ${titleFilter}
if ($targets.Count -eq 0) {
  throw "No matching visible window found for windowTitle='${(params.windowTitle ?? "").replace(/'/g, "''")}' (GLaDOS Console is excluded). Call desktop_focus_window first if the app is minimized/hidden."
}
$query = Remove-Diacritics(${queryFilter})
$ctWanted = ${ctFilter}
$wantedIdx = ${targetIndex}
$matches = New-Object System.Collections.ArrayList

foreach ($t in $targets) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($t.Hwnd)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $all) {
      try {
        $cur = $el.Current
        if ($cur.IsOffscreen) { continue }
        $rect = $cur.BoundingRectangle
        if ([double]::IsInfinity($rect.Width) -or $rect.Width -lt 4 -or $rect.Height -lt 4) { continue }
        $typeShort = (Get-ControlTypeShort $cur.ControlType).ToLowerInvariant()
        if ($ctWanted -ne '' -and $typeShort -ne $ctWanted) { continue }
        $name = Clean-Whitespace($cur.Name)
        $autoId = Clean-Whitespace($cur.AutomationId)
        $help = Clean-Whitespace($cur.HelpText)
        $hay = Remove-Diacritics("$name $autoId $help")
        if (-not $hay.Contains($query)) { continue }
        $normName = Remove-Diacritics($name)
        $score = 1
        if ($typeShort -in @('button','edit','listitem','dataitem','hyperlink','menuitem','tabitem','document')) { $score += 1 }
        if ($normName -eq $query) { $score += 4 }
        elseif ($normName.StartsWith($query)) { $score += 2 }
        [void]$matches.Add([PSCustomObject]@{ El = $el; Hwnd = $t.Hwnd; WinTitle = $t.Title; Name = $name; NameLen = $name.Length; Type = $typeShort; Rect = $rect; Score = $score })
      } catch {}
    }
  } catch {}
}

if ($matches.Count -eq 0) {
  throw "No visible UI element matched query '${params.query.replace(/'/g, "''")}'"
}

$sorted = @($matches | Sort-Object -Property @{Expression='Score';Descending=$true}, @{Expression='NameLen';Ascending=$true})
$chosen = if ($wantedIdx -lt $sorted.Count) { $sorted[$wantedIdx] } else { $sorted[0] }

Focus-Handle $chosen.Hwnd
$r = $chosen.El.Current.BoundingRectangle
$cx = [int]($r.Left + ($r.Width / 2))
$cy = [int]($r.Top + ($r.Height / 2))
[void][Win32Desktop]::SetCursorPos($cx, $cy)
Start-Sleep -Milliseconds 50
${clickCalls}
$others = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt [Math]::Min($sorted.Count, 5); $i++) {
  if ($i -eq $wantedIdx) { continue }
  $m = $sorted[$i]
  $mr = $m.Rect
  [void]$others.Add("[$i] $($m.Type) '$($m.Name)' @($([int]($mr.Left + $mr.Width/2)),$([int]($mr.Top + $mr.Height/2)))")
}
$extra = if ($others.Count -gt 0) { " | Other matches: " + ($others -join "; ") } else { "" }
Write-Output ("Clicked " + $chosen.Type + " '" + $chosen.Name + "' in '" + $chosen.WinTitle + "' at (" + $cx + ", " + $cy + ")" + $extra)
`;

  return runPowerShell(script, 22_000, params.signal);
}

/**
 * Finds an editable UI element live by name/query (across main + WebView2 windows),
 * clicks its real center coordinates to transfer genuine keyboard focus,
 * optionally clears it (Win32 Ctrl+A + Backspace), types UTF-8 text via native Win32
 * SendInput (KEYEVENTF_UNICODE — works reliably in WebView2/Lexical/WhatsApp),
 * optionally presses Enter, and reads back the verified value including WebView2 child Text nodes.
 */
export async function typeIntoElement(params: {
  windowTitle?: string;
  query: string;
  text: string;
  clear?: boolean;
  pressEnter?: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const titleFilter = params.windowTitle ? psSingleQuote(params.windowTitle) : "''";
  const queryFilter = psSingleQuote(params.query.trim());
  const b64 = Buffer.from(params.text, "utf8").toString("base64");
  const clearLine = params.clear
    ? `[Win32Desktop]::TapCtrlKey(0x41); Start-Sleep -Milliseconds 60; [Win32Desktop]::TapVk(0x08); Start-Sleep -Milliseconds 60`
    : "";
  const enterLine = params.pressEnter
    ? `Start-Sleep -Milliseconds 80; [Win32Desktop]::TapVk(0x0D)`
    : "";

  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}

$targets = Get-MatchingWindowHandles ${titleFilter}
if ($targets.Count -eq 0) {
  throw "No matching visible window found for windowTitle='${(params.windowTitle ?? "").replace(/'/g, "''")}' (GLaDOS Console is excluded). Call desktop_focus_window first if the app is minimized/hidden."
}
$query = Remove-Diacritics(${queryFilter})
$matches = New-Object System.Collections.ArrayList

foreach ($t in $targets) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($t.Hwnd)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $all) {
      try {
        $cur = $el.Current
        if ($cur.IsOffscreen) { continue }
        $rect = $cur.BoundingRectangle
        if ([double]::IsInfinity($rect.Width) -or $rect.Width -lt 8 -or $rect.Height -lt 8) { continue }
        $typeShort = (Get-ControlTypeShort $cur.ControlType).ToLowerInvariant()
        $name = Clean-Whitespace($cur.Name)
        $autoId = Clean-Whitespace($cur.AutomationId)
        $help = Clean-Whitespace($cur.HelpText)
        $hay = Remove-Diacritics("$name $autoId $help")
        if (-not $hay.Contains($query)) { continue }
        $score = 1
        if ($typeShort -in @('edit','document','combobox')) { $score += 4 }
        if ((Remove-Diacritics($name)) -eq $query) { $score += 2 }
        [void]$matches.Add([PSCustomObject]@{ El = $el; Hwnd = $t.Hwnd; WinTitle = $t.Title; Name = $name; Type = $typeShort; Score = $score })
      } catch {}
    }
  } catch {}
}

if ($matches.Count -eq 0) {
  throw "No editable UI element matched query '${params.query.replace(/'/g, "''")}'"
}

$chosen = @($matches | Sort-Object -Property @{Expression='Score';Descending=$true})[0]
Focus-Handle $chosen.Hwnd

# Real hardware mouse click at center (avoids UIA SetFocus blurring WebView2 Lexical editors)
$r = $chosen.El.Current.BoundingRectangle
$cx = [int]($r.Left + ($r.Width / 2))
$cy = [int]($r.Top + ($r.Height / 2))
[void][Win32Desktop]::SetCursorPos($cx, $cy)
Start-Sleep -Milliseconds 60
[Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 35
[Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 140

$hasFocus = $false
try { $hasFocus = [bool]$chosen.El.Current.HasKeyboardFocus } catch {}
if (-not $hasFocus) {
  # Second click slightly inset from left edge (avoids hitting overlay buttons near right/center)
  $ix = [int]($r.Left + [Math]::Min(40, $r.Width / 4))
  [void][Win32Desktop]::SetCursorPos($ix, $cy)
  Start-Sleep -Milliseconds 40
  [Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120
  try { $hasFocus = [bool]$chosen.El.Current.HasKeyboardFocus } catch {}
}

${clearLine}

$bytes = [Convert]::FromBase64String('${b64}')
$text = [System.Text.Encoding]::UTF8.GetString($bytes)
[Win32Desktop]::SendUnicodeString($text)
${enterLine}
Start-Sleep -Milliseconds 160

$readBack = Get-ElementTextValue $chosen.El
$verifySource = if ([string]::IsNullOrEmpty($readBack)) { "visual_recommended" } else { "uia" }
[PSCustomObject]@{
  ok = $true
  window = $chosen.WinTitle
  element = $chosen.Name
  type = $chosen.Type
  clickedAt = @($cx, $cy)
  hasKeyboardFocus = $hasFocus
  typedChars = $text.Length
  pressedEnter = ${params.pressEnter ? "$true" : "$false"}
  verifiedValue = $readBack
  verifySource = $verifySource
} | ConvertTo-Json -Compress
`;

  return runPowerShell(script, 22_000, params.signal);
}

/**
 * Reads the current live value / text content of a UI element matching `query`
 * (including descendant Text nodes inside WebView2 contenteditable boxes).
 */
export async function readElement(params: {
  windowTitle?: string;
  query: string;
  signal?: AbortSignal;
}): Promise<string> {
  const titleFilter = params.windowTitle ? psSingleQuote(params.windowTitle) : "''";
  const queryFilter = psSingleQuote(params.query.trim());

  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}

$targets = Get-MatchingWindowHandles ${titleFilter}
if ($targets.Count -eq 0) {
  throw "No matching visible window found for windowTitle='${(params.windowTitle ?? "").replace(/'/g, "''")}' (GLaDOS Console is excluded). Call desktop_focus_window first if the app is minimized/hidden."
}
$query = Remove-Diacritics(${queryFilter})
$results = New-Object System.Collections.ArrayList

foreach ($t in $targets) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($t.Hwnd)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $all) {
      if ($results.Count -ge 5) { break }
      try {
        $cur = $el.Current
        if ($cur.IsOffscreen) { continue }
        $typeShort = (Get-ControlTypeShort $cur.ControlType).ToLowerInvariant()
        $name = Clean-Whitespace($cur.Name)
        $autoId = Clean-Whitespace($cur.AutomationId)
        $help = Clean-Whitespace($cur.HelpText)
        $hay = Remove-Diacritics("$name $autoId $help")
        if (-not $hay.Contains($query)) { continue }
        $val = Get-ElementTextValue $el
        $source = if ([string]::IsNullOrEmpty($val)) { "visual_recommended" } else { "uia" }
        [void]$results.Add([PSCustomObject]@{
          window = $t.Title
          process = $t.Process
          type = $typeShort
          name = $name
          automationId = $autoId
          value = $val
          source = $source
        })
      } catch {}
    }
  } catch {}
}

if ($results.Count -eq 0) {
  throw "No UI element matched query '${params.query.replace(/'/g, "''")}'"
}

$results | ConvertTo-Json -Depth 3 -Compress
`;

  return runPowerShell(script, 20_000, params.signal);
}

/**
 * Moves and optionally resizes a desktop window — ideal for rescuing windows stuck
 * off-screen or on a secondary monitor back onto the primary display.
 */
export async function moveWindow(params: {
  titleSubstring: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  toPrimaryMonitor?: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const script = `
${WIN32_ENUM_PREAMBLE}
Add-Type -AssemblyName System.Windows.Forms
$needle = ${psSingleQuote(params.titleSubstring)}.ToLowerInvariant()
$match = $null
foreach ($w in [Win32Desktop]::GetVisibleWindows()) {
  $procName = ""
  try { $procName = (Get-Process -Id $w.Pid -ErrorAction SilentlyContinue).ProcessName } catch {}
  if ($w.Title.ToLowerInvariant().Contains($needle) -or $procName.ToLowerInvariant().Contains($needle)) {
    $match = $w
    break
  }
}
if (-not $match) {
  throw "No visible window found matching '${params.titleSubstring.replace(/'/g, "''")}'"
}

$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$targetW = ${params.width !== undefined ? Math.round(params.width) : "$match.Width"}
$targetH = ${params.height !== undefined ? Math.round(params.height) : "$match.Height"}
if ($targetW -lt 300) { $targetW = [Math]::Min(1280, $screen.Width - 80) }
if ($targetH -lt 200) { $targetH = [Math]::Min(840, $screen.Height - 80) }

$targetX = ${
    params.x !== undefined
      ? Math.round(params.x)
      : params.toPrimaryMonitor !== false
        ? "[int]($screen.Left + (($screen.Width - $targetW) / 2))"
        : "$match.X"
  }
$targetY = ${
    params.y !== undefined
      ? Math.round(params.y)
      : params.toPrimaryMonitor !== false
        ? "[int]($screen.Top + (($screen.Height - $targetH) / 2))"
        : "$match.Y"
  }

[Win32Desktop]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[Win32Desktop]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[void][Win32Desktop]::ShowWindowAsync($match.Hwnd, 9)
Start-Sleep -Milliseconds 60
[void][Win32Desktop]::MoveWindow($match.Hwnd, $targetX, $targetY, $targetW, $targetH, $true)
[void][Win32Desktop]::SetForegroundWindow($match.Hwnd)
Write-Output ("Moved '" + $match.Title + "' to (" + $targetX + ", " + $targetY + ") " + $targetW + "x" + $targetH)
`;

  return runPowerShell(script, 10_000, params.signal);
}

export async function takeScreenshot(params: {
  outputDir: string;
  windowTitle?: string;
  monitor?: number;
  allMonitors?: boolean;
  annotate?: boolean;
  signal?: AbortSignal;
}): Promise<{
  filePath: string;
  width: number;
  height: number;
  originX: number;
  originY: number;
  region: string;
  annotations?: string;
}> {
  fs.mkdirSync(params.outputDir, { recursive: true });
  const filePath = path.join(params.outputDir, `screen-${Date.now()}.png`);
  const winFilter = params.windowTitle ? psSingleQuote(params.windowTitle) : "''";
  const monitorIdx = params.monitor !== undefined ? params.monitor : -1;
  const allMon = params.allMonitors ? "$true" : "$false";
  const annotateFlag = params.annotate ? "$true" : "$false";

  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$winFilter = ${winFilter}
$monitorIdx = ${monitorIdx}
$allMon = ${allMon}
$annotate = ${annotateFlag}

$x = 0; $y = 0; $w = 0; $h = 0; $region = "primary"
$matchedTargets = $null

if ($winFilter -ne '') {
  $matchedTargets = Get-MatchingWindowHandles $winFilter
  if ($matchedTargets.Count -gt 0) {
    $best = $matchedTargets[0]
    foreach ($mt in $matchedTargets) {
      if ($mt.Win -and ($mt.Win.Width * $mt.Win.Height) -gt ($best.Win.Width * $best.Win.Height)) {
        $best = $mt
      }
    }
    if ($best.Win -and -not $best.Win.Minimized -and $best.Win.Width -gt 40) {
      $x = $best.Win.X; $y = $best.Win.Y; $w = $best.Win.Width; $h = $best.Win.Height
      $region = "window:" + $best.Title
    }
  }
}

if ($w -le 0) {
  if ($allMon) {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $x = $vs.Left; $y = $vs.Top; $w = $vs.Width; $h = $vs.Height
    $region = "virtual-all-monitors"
  } elseif ($monitorIdx -ge 0) {
    $screens = [System.Windows.Forms.Screen]::AllScreens
    $idx = [Math]::Min($monitorIdx, $screens.Length - 1)
    $b = $screens[$idx].Bounds
    $x = $b.Left; $y = $b.Top; $w = $b.Width; $h = $b.Height
    $region = "monitor:" + $idx
  } else {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $x = $b.Left; $y = $b.Top; $w = $b.Width; $h = $b.Height
    $region = "primary"
  }
}

# Brief settle so any recent UI edit/focus finishes repainting before capturing
Start-Sleep -Milliseconds 180
$bitmap = New-Object System.Drawing.Bitmap $w, $h
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))

$legend = New-Object System.Collections.ArrayList
if ($annotate -and $matchedTargets -and $matchedTargets.Count -gt 0) {
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(230, 255, 140, 26), 2)
  $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(220, 20, 24, 34))
  $txtBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 176, 60))
  $font = New-Object System.Drawing.Font("Consolas", 9, [System.Drawing.FontStyle]::Bold)

  $conds = @(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::DataItem)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Hyperlink))
  )
  $orCond = New-Object System.Windows.Automation.OrCondition($conds)
  $idx = 0
  foreach ($mt in $matchedTargets) {
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($mt.Hwnd)
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
      foreach ($el in $all) {
        if ($idx -ge 40) { break }
        try {
          $cur = $el.Current
          if ($cur.IsOffscreen) { continue }
          $r = $cur.BoundingRectangle
          if ([double]::IsInfinity($r.Width) -or $r.Width -lt 10 -or $r.Height -lt 10) { continue }
          $lx = [int]($r.Left - $x)
          $ly = [int]($r.Top - $y)
          if ($lx -lt 0 -or $ly -lt 0 -or $lx -ge $w -or $ly -ge $h) { continue }
          $name = Clean-Whitespace($cur.Name)
          $ct = Get-ControlTypeShort $cur.ControlType
          if ($name.Length -eq 0 -and $ct -ne "Edit") { continue }
          $idx++
          $rw = [Math]::Min([int]$r.Width, $w - $lx - 1)
          $rh = [Math]::Min([int]$r.Height, $h - $ly - 1)
          $graphics.DrawRectangle($pen, $lx, $ly, $rw, $rh)
          $tag = "$idx"
          $graphics.FillRectangle($bgBrush, $lx, $ly, 22, 15)
          $graphics.DrawString($tag, $font, $txtBrush, $lx + 1, $ly)
          $cx = [int]($r.Left + ($r.Width / 2))
          $cy = [int]($r.Top + ($r.Height / 2))
          $shortN = if ($name.Length -gt 55) { $name.Substring(0, 55) } else { $name }
          [void]$legend.Add("[$idx] $ct '$shortN' @($cx,$cy)")
        } catch {}
      }
    } catch {}
  }
  $pen.Dispose(); $bgBrush.Dispose(); $txtBrush.Dispose(); $font.Dispose()
}

# Resize down if wider than 1280px to keep multimodal tokens fast and compact
$finalBmp = $bitmap
if ($w -gt 1280) {
  $scale = 1280.0 / $w
  $nw = 1280
  $nh = [int]($h * $scale)
  $resized = New-Object System.Drawing.Bitmap $nw, $nh
  $rg = [System.Drawing.Graphics]::FromImage($resized)
  $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $rg.DrawImage($bitmap, 0, 0, $nw, $nh)
  $rg.Dispose()
  $finalBmp = $resized
}

$finalBmp.Save(${psSingleQuote(filePath)}, [System.Drawing.Imaging.ImageFormat]::Png)
if ($finalBmp -ne $bitmap) { $finalBmp.Dispose() }
$graphics.Dispose()
$bitmap.Dispose()

[PSCustomObject]@{
  width = $w
  height = $h
  originX = $x
  originY = $y
  region = $region
  filePath = ${psSingleQuote(filePath)}
  annotations = ($legend -join "; ")
} | ConvertTo-Json -Compress
`;
  const raw = await runPowerShell(script, 18_000, params.signal);
  return JSON.parse(raw) as {
    filePath: string;
    width: number;
    height: number;
    originX: number;
    originY: number;
    region: string;
    annotations?: string;
  };
}

export async function openApp(target: string, signal?: AbortSignal): Promise<string> {
  const stem = target.replace(/:.*$/, "").replace(/\.exe$/i, "").trim();
  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}
Start-Process ${psSingleQuote(target)}
Start-Sleep -Milliseconds 1200
$stem = Remove-Diacritics(${psSingleQuote(stem)})
if ($stem.Length -ge 3) {
  $proc = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and
    ((Remove-Diacritics($_.MainWindowTitle)).Contains($stem) -or (Remove-Diacritics($_.ProcessName)).Contains($stem))
  } | Select-Object -First 1
  if ($proc) {
    [Win32Desktop]::ForceRestoreAndFocus($proc.MainWindowHandle)
    Start-Sleep -Milliseconds 150
    Write-Output ("Launched and restored: '" + $proc.MainWindowTitle + "' (" + $proc.ProcessName + ")")
    exit 0
  }
}
Write-Output ("Launched: " + ${psSingleQuote(target)})
`;
  return runPowerShell(script, 14_000, signal);
}

export async function focusWindow(titleSubstring: string, signal?: AbortSignal): Promise<string> {
  const script = `
${WIN32_ENUM_PREAMBLE}
${PS_UIA_HELPERS}
$needle = Remove-Diacritics(${psSingleQuote(titleSubstring)})
$wantsGlados = $needle.Contains("glados")
$targetHwnd = [IntPtr]::Zero
$targetTitle = ""
$targetProc = ""

# Pass 1: visible & minimized windows via EnumWindows (excluding GLaDOS console unless requested)
foreach ($w in [Win32Desktop]::GetVisibleWindows()) {
  if (-not $wantsGlados -and (Is-GladosConsoleTitle $w.Title)) { continue }
  $procName = ""
  try { $procName = (Get-Process -Id $w.Pid -ErrorAction SilentlyContinue).ProcessName } catch {}
  if ((Remove-Diacritics($w.Title)).Contains($needle) -or (Remove-Diacritics($procName)).Contains($needle)) {
    $targetHwnd = $w.Hwnd
    $targetTitle = $w.Title
    $targetProc = $procName
    break
  }
}

# Pass 2: hidden/tray processes (e.g. WhatsApp.Root minimized to system tray)
if ($targetHwnd -eq [IntPtr]::Zero) {
  $proc = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and
    (-not (-not $wantsGlados -and (Is-GladosConsoleTitle $_.MainWindowTitle))) -and
    ((Remove-Diacritics($_.MainWindowTitle)).Contains($needle) -or (Remove-Diacritics($_.ProcessName)).Contains($needle))
  } | Select-Object -First 1
  if ($proc) {
    $targetHwnd = $proc.MainWindowHandle
    $targetTitle = $proc.MainWindowTitle
    $targetProc = $proc.ProcessName
  }
}

if ($targetHwnd -eq [IntPtr]::Zero) {
  throw "No window or tray process found matching '${titleSubstring.replace(/'/g, "''")}'"
}

[Win32Desktop]::ForceRestoreAndFocus($targetHwnd)
Start-Sleep -Milliseconds 220
$stillMinimized = [Win32Desktop]::IsIconic($targetHwnd)
$statusNote = if ($stillMinimized) { " (WARNING: window still reports minimized; try desktop_open_app if it is a UWP/Store app)" } else { "" }
Write-Output ("Focused window: '" + $targetTitle + "' (" + $targetProc + ")" + $statusNote)
`;
  return runPowerShell(script, 10_000, signal);
}

export async function clickAt(params: {
  x: number;
  y: number;
  button?: "left" | "right" | "double";
  signal?: AbortSignal;
}): Promise<string> {
  const x = Math.round(params.x);
  const y = Math.round(params.y);
  const button = params.button ?? "left";

  const clickCalls =
    button === "right"
      ? `[Win32Desktop]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30; [Win32Desktop]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)`
      : button === "double"
        ? `[Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)`
        : `[Win32Desktop]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30; [Win32Desktop]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)`;

  const script = `
${WIN32_ENUM_PREAMBLE}
[void][Win32Desktop]::SetCursorPos(${x}, ${y})
Start-Sleep -Milliseconds 50
${clickCalls}
Write-Output "Clicked (${button}) at (${x}, ${y})"
`;
  return runPowerShell(script, 10_000, params.signal);
}

export async function typeText(params: {
  text: string;
  pressEnter?: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const b64 = Buffer.from(params.text, "utf8").toString("base64");
  const enterLine = params.pressEnter
    ? `Start-Sleep -Milliseconds 80; [Win32Desktop]::TapVk(0x0D)`
    : "";

  const script = `
${WIN32_ENUM_PREAMBLE}
$bytes = [Convert]::FromBase64String('${b64}')
$text = [System.Text.Encoding]::UTF8.GetString($bytes)
[Win32Desktop]::SendUnicodeString($text)
${enterLine}
Write-Output ("Typed " + $text.Length + " characters" + ${params.pressEnter ? "' + ENTER'" : "''"})
`;
  return runPowerShell(script, 10_000, params.signal);
}

const HOTKEY_MAP: Record<string, string> = {
  ctrl: "^",
  control: "^",
  alt: "%",
  shift: "+",
  enter: "{ENTER}",
  return: "{ENTER}",
  tab: "{TAB}",
  esc: "{ESC}",
  escape: "{ESC}",
  backspace: "{BACKSPACE}",
  delete: "{DELETE}",
  up: "{UP}",
  down: "{DOWN}",
  left: "{LEFT}",
  right: "{RIGHT}",
  home: "{HOME}",
  end: "{END}",
  pgup: "{PGUP}",
  pgdn: "{PGDN}",
  space: " ",
};

export function translateHotkeyToSendKeys(shortcut: string): string {
  const parts = shortcut
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);

  let prefix = "";
  let key = "";
  for (const part of parts) {
    if (part === "ctrl" || part === "control" || part === "alt" || part === "shift") {
      prefix += HOTKEY_MAP[part];
    } else if (HOTKEY_MAP[part]) {
      key = HOTKEY_MAP[part]!;
    } else if (/^f([1-9]|1[0-2])$/.test(part)) {
      key = `{${part.toUpperCase()}}`;
    } else {
      key = part;
    }
  }
  return `${prefix}${key}`;
}

export async function sendHotkey(shortcut: string, signal?: AbortSignal): Promise<string> {
  const translated = translateHotkeyToSendKeys(shortcut);
  const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait(${psSingleQuote(translated)})
Write-Output ("Sent hotkey: " + ${psSingleQuote(shortcut)})
`;
  return runPowerShell(script, 10_000, signal);
}

const MEDIA_VK_MAP: Record<string, number> = {
  play_pause: 0xb3,
  next: 0xb0,
  previous: 0xb1,
  stop: 0xb2,
  volume_up: 0xaf,
  volume_down: 0xae,
  mute: 0xad,
};

export async function sendMediaKey(
  action: "play_pause" | "next" | "previous" | "stop" | "volume_up" | "volume_down" | "mute",
  signal?: AbortSignal
): Promise<string> {
  const vk = MEDIA_VK_MAP[action];
  const script = `
${WIN32_ENUM_PREAMBLE}
[Win32Desktop]::keybd_event(${vk}, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 30
[Win32Desktop]::keybd_event(${vk}, 0, 2, [UIntPtr]::Zero)
Write-Output "Sent media key: ${action}"
`;
  return runPowerShell(script, 8_000, signal);
}

export async function scrollWheel(params: {
  delta: number;
  x?: number;
  y?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const amount = Math.round(params.delta * 120);
  const moveLine =
    params.x !== undefined && params.y !== undefined
      ? `[void][Win32Desktop]::SetCursorPos(${Math.round(params.x)}, ${Math.round(params.y)}); Start-Sleep -Milliseconds 30;`
      : "";

  const script = `
${WIN32_ENUM_PREAMBLE}
${moveLine}
[Win32Desktop]::mouse_event(0x0800, 0, 0, ${amount}, [UIntPtr]::Zero)
Write-Output "Scrolled delta=${params.delta}"
`;
  return runPowerShell(script, 10_000, params.signal);
}
