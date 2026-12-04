import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { errorResult, formatError, okResult } from '../common.js';
import { expandHome } from '../filesystem/index.js';

export type DesktopAction =
  | 'list_windows'
  | 'inspect_window'
  | 'focus_window'
  | 'click_element'
  | 'type_text'
  | 'send_keys'
  | 'capture_screenshot';

const SHARED_DESKTOP_PREAMBLE = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class ByWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool BringWindowToTop(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);

  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;

  public class WinInfo {
    public long Hwnd;
    public int Pid;
    public string ProcessName;
    public string Title;
    public bool IsForeground;
    public bool IsMinimized;
    public int Left;
    public int Top;
    public int Width;
    public int Height;
  }

  public static List<WinInfo> GetTopWindows() {
    var list = new List<WinInfo>();
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;

      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      string procName = "";
      try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}

      RECT r;
      GetWindowRect(hWnd, out r);
      int w = Math.Max(0, r.Right - r.Left);
      int h = Math.Max(0, r.Bottom - r.Top);
      if (w <= 0 || h <= 0) return true;

      list.Add(new WinInfo {
        Hwnd = hWnd.ToInt64(),
        Pid = (int)pid,
        ProcessName = procName,
        Title = title,
        IsForeground = (hWnd == fg),
        IsMinimized = IsIconic(hWnd),
        Left = r.Left,
        Top = r.Top,
        Width = w,
        Height = h
      });
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static void LeftClick(int x, int y, bool doubleClick) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(40);
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    if (doubleClick) {
      System.Threading.Thread.Sleep(60);
      mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
      mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    }
  }
}
"@

$paramsJson = '{}'
if ($env:BY_DESKTOP_PARAMS_B64) {
  $bytes = [System.Convert]::FromBase64String($env:BY_DESKTOP_PARAMS_B64)
  $paramsJson = [System.Text.Encoding]::UTF8.GetString($bytes)
}
$p = $paramsJson | ConvertFrom-Json

function Resolve-TargetWindow {
  param($p)
  $windows = [ByWin32]::GetTopWindows()
  if ($p.hwnd) {
    $targetHwnd = [int64]$p.hwnd
    $hit = $windows | Where-Object { $_.Hwnd -eq $targetHwnd } | Select-Object -First 1
    if (-not $hit) { throw "Belirtilen hwnd penceresi bulunamadi: $targetHwnd" }
    return $hit
  }
  $titleFilter = if ($p.titleContains) { ([string]$p.titleContains).Trim() } else { '' }
  $procFilter = if ($p.processName) { ([string]$p.processName).Trim() } else { '' }

  $filtered = $windows
  if ($procFilter) {
    $filtered = $filtered | Where-Object { $_.ProcessName -and $_.ProcessName.IndexOf($procFilter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }
  }
  if ($titleFilter) {
    $filtered = $filtered | Where-Object { $_.Title -and $_.Title.IndexOf($titleFilter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }
  }
  $hit = $filtered | Select-Object -First 1
  if (-not $hit) {
    throw "Eslesen acik pencere bulunamadi (title='$titleFilter', process='$procFilter'). Once list_windows ile acik pencereleri kontrol edin."
  }
  return $hit
}

function Focus-TargetWindow {
  param($win)
  $hWnd = [IntPtr]::new([int64]$win.Hwnd)
  if ([ByWin32]::IsIconic($hWnd)) {
    [void][ByWin32]::ShowWindow($hWnd, 9)
    Start-Sleep -Milliseconds 120
  } else {
    [void][ByWin32]::ShowWindow($hWnd, 5)
  }
  [void][ByWin32]::BringWindowToTop($hWnd)
  [void][ByWin32]::SetForegroundWindow($hWnd)
  Start-Sleep -Milliseconds 150
}

function Find-UiElements {
  param($rootEl, [int]$maxDepth, [int]$maxElements)
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $interactiveTypes = @(
    'Button', 'Edit', 'Document', 'CheckBox', 'RadioButton',
    'ComboBox', 'ListItem', 'MenuItem', 'TabItem', 'Hyperlink', 'TreeItem'
  )
  $elements = New-Object System.Collections.ArrayList
  $textSnippets = New-Object System.Collections.ArrayList
  $seenText = New-Object System.Collections.Generic.HashSet[string]

  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@{ El = $rootEl; Depth = 0 })

  while ($queue.Count -gt 0 -and ($elements.Count -lt $maxElements -or $textSnippets.Count -lt 200)) {
    $node = $queue.Dequeue()
    $el = $node.El
    $depth = [int]$node.Depth
    if ($depth -gt $maxDepth) { continue }

    $ctName = ''
    $elName = ''
    $autoId = ''
    $clsName = ''
    $isEnabled = $false
    $isOffscreen = $false
    $cx = 0
    $cy = 0
    $hasRect = $false

    try {
      $cur = $el.Current
      $ct = $cur.ControlType
      if ($ct -and $ct.ProgrammaticName) {
        $ctName = ([string]$ct.ProgrammaticName) -replace '^ControlType\\.', ''
      }
      $elName = if ($cur.Name) { ([string]$cur.Name).Trim() } else { '' }
      $autoId = if ($cur.AutomationId) { ([string]$cur.AutomationId).Trim() } else { '' }
      $clsName = if ($cur.ClassName) { ([string]$cur.ClassName).Trim() } else { '' }
      $isEnabled = [bool]$cur.IsEnabled
      $isOffscreen = [bool]$cur.IsOffscreen
      $rect = $cur.BoundingRectangle
      if ($rect -and -not [double]::IsInfinity($rect.Left) -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
        $cx = [int][Math]::Round($rect.Left + ($rect.Width / 2))
        $cy = [int][Math]::Round($rect.Top + ($rect.Height / 2))
        $hasRect = $true
      }
    } catch {}

    $valText = ''
    if ($ctName -eq 'Edit' -or $ctName -eq 'Document' -or $ctName -eq 'Text') {
      try {
        $vp = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
          $v = [string]$vp.Current.Value
          if ($v) { $valText = $v.Trim() }
        }
      } catch {}
      if (-not $valText -and $ctName -eq 'Document') {
        try {
          $tp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
            $t = [string]$tp.DocumentRange.GetText(4000)
            if ($t) { $valText = $t.Trim() }
          }
        } catch {}
      }
    }

    if (-not $isOffscreen) {
      if ($elName -and $elName.Length -le 500 -and $textSnippets.Count -lt 200) {
        if ($seenText.Add($elName)) { [void]$textSnippets.Add($elName) }
      }
      if ($valText -and $valText.Length -le 2000 -and $textSnippets.Count -lt 200) {
        if ($seenText.Add($valText)) { [void]$textSnippets.Add($valText) }
      }

      if ($elements.Count -lt $maxElements -and $hasRect -and ($interactiveTypes -contains $ctName -or $autoId)) {
        [void]$elements.Add([pscustomobject]@{
          controlType = $ctName
          name = $elName
          automationId = $autoId
          className = $clsName
          isEnabled = $isEnabled
          centerX = $cx
          centerY = $cy
          valuePreview = if ($valText.Length -gt 200) { $valText.Substring(0, 200) + '...' } else { $valText }
        })
      }
    }

    if ($depth -lt $maxDepth) {
      try {
        $child = $walker.GetFirstChild($el)
        $childCount = 0
        while ($null -ne $child -and $childCount -lt 80) {
          $queue.Enqueue(@{ El = $child; Depth = ($depth + 1) })
          $child = $walker.GetNextSibling($child)
          $childCount++
        }
      } catch {}
    }
  }

  return @{ Elements = $elements; TextSnippets = $textSnippets }
}

function Find-MatchingElement {
  param($rootEl, [string]$automationId, [string]$nameContains, [string]$controlType, [int]$maxDepth)
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@{ El = $rootEl; Depth = 0 })

  while ($queue.Count -gt 0) {
    $node = $queue.Dequeue()
    $el = $node.El
    $depth = [int]$node.Depth
    if ($depth -gt $maxDepth) { continue }

    try {
      $cur = $el.Current
      $ct = if ($cur.ControlType -and $cur.ControlType.ProgrammaticName) { ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\\.', '' } else { '' }
      $nm = if ($cur.Name) { ([string]$cur.Name).Trim() } else { '' }
      $aid = if ($cur.AutomationId) { ([string]$cur.AutomationId).Trim() } else { '' }
      $off = [bool]$cur.IsOffscreen

      if (-not $off -and $depth -gt 0) {
        $ctOk = (-not $controlType) -or ($ct -ieq $controlType)
        $aidOk = (-not $automationId) -or ($aid -ieq $automationId)
        $nameOk = (-not $nameContains) -or ($nm -and $nm.IndexOf($nameContains, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
        if ($ctOk -and $aidOk -and $nameOk -and ($automationId -or $nameContains -or $controlType)) {
          return $el
        }
      }
    } catch {}

    if ($depth -lt $maxDepth) {
      try {
        $child = $walker.GetFirstChild($el)
        $c = 0
        while ($null -ne $child -and $c -lt 80) {
          $queue.Enqueue(@{ El = $child; Depth = ($depth + 1) })
          $child = $walker.GetNextSibling($child)
          $c++
        }
      } catch {}
    }
  }
  return $null
}
`;

export function buildDesktopPowerShellScript(action: DesktopAction): string {
  if (action === 'list_windows') {
    return `${SHARED_DESKTOP_PREAMBLE}
$windows = [ByWin32]::GetTopWindows()
$out = @{
  count = $windows.Count
  windows = @($windows | ForEach-Object {
    [pscustomobject]@{
      hwnd = $_.Hwnd
      pid = $_.Pid
      processName = $_.ProcessName
      title = $_.Title
      isForeground = $_.IsForeground
      isMinimized = $_.IsMinimized
      bounds = @{ left = $_.Left; top = $_.Top; width = $_.Width; height = $_.Height }
    }
  })
}
$out | ConvertTo-Json -Depth 5 -Compress
`;
  }

  if (action === 'inspect_window') {
    return `${SHARED_DESKTOP_PREAMBLE}
$win = Resolve-TargetWindow -p $p
$maxDepth = if ($p.maxDepth) { [int]$p.maxDepth } else { 8 }
$maxElements = if ($p.maxElements) { [int]$p.maxElements } else { 150 }
$rootEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([int64]$win.Hwnd))
$scan = Find-UiElements -rootEl $rootEl -maxDepth $maxDepth -maxElements $maxElements
$out = @{
  window = @{
    hwnd = $win.Hwnd
    processName = $win.ProcessName
    title = $win.Title
    isForeground = $win.IsForeground
    isMinimized = $win.IsMinimized
  }
  elementCount = $scan.Elements.Count
  interactiveElements = $scan.Elements
  textSnippets = $scan.TextSnippets
}
$out | ConvertTo-Json -Depth 5 -Compress
`;
  }

  if (action === 'focus_window') {
    return `${SHARED_DESKTOP_PREAMBLE}
$win = Resolve-TargetWindow -p $p
Focus-TargetWindow -win $win
$out = @{
  ok = $true
  hwnd = $win.Hwnd
  processName = $win.ProcessName
  title = $win.Title
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
  }

  if (action === 'click_element') {
    return `${SHARED_DESKTOP_PREAMBLE}
$win = Resolve-TargetWindow -p $p
Focus-TargetWindow -win $win
$doubleClick = [bool]$p.doubleClick
$forceMouse = [bool]$p.forceMouse

if ($null -ne $p.x -and $null -ne $p.y) {
  $cx = [int]$p.x
  $cy = [int]$p.y
  [ByWin32]::LeftClick($cx, $cy, $doubleClick)
  $out = @{ ok = $true; method = 'coordinates'; x = $cx; y = $cy; windowTitle = $win.Title }
  $out | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

$rootEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([int64]$win.Hwnd))
$el = Find-MatchingElement -rootEl $rootEl -automationId ([string]$p.automationId) -nameContains ([string]$p.nameContains) -controlType ([string]$p.controlType) -maxDepth 10
if (-not $el) {
  throw "Hedef UI elemani bulunamadi (automationId='$($p.automationId)', nameContains='$($p.nameContains)')."
}

$method = 'mouse_click'
if (-not $forceMouse -and -not $doubleClick) {
  $inv = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
    $inv.Invoke()
    $method = 'invoke_pattern'
  }
}

$cx = 0
$cy = 0
if ($method -eq 'mouse_click') {
  $rect = $el.Current.BoundingRectangle
  if ([double]::IsInfinity($rect.Left) -or $rect.Width -le 0 -or $rect.Height -le 0) {
    throw "Elemanin ekran koordinatlari alinamadi."
  }
  $cx = [int][Math]::Round($rect.Left + ($rect.Width / 2))
  $cy = [int][Math]::Round($rect.Top + ($rect.Height / 2))
  [ByWin32]::LeftClick($cx, $cy, $doubleClick)
}

$out = @{
  ok = $true
  method = $method
  windowTitle = $win.Title
  elementName = [string]$el.Current.Name
  x = $cx
  y = $cy
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
  }

  if (action === 'type_text') {
    return `${SHARED_DESKTOP_PREAMBLE}
$win = Resolve-TargetWindow -p $p
Focus-TargetWindow -win $win

if ($p.automationId -or $p.nameContains -or $p.controlType) {
  $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([int64]$win.Hwnd))
  $el = Find-MatchingElement -rootEl $rootEl -automationId ([string]$p.automationId) -nameContains ([string]$p.nameContains) -controlType ([string]$p.controlType) -maxDepth 10
  if ($el) {
    try { $el.SetFocus() } catch {}
    try {
      $rect = $el.Current.BoundingRectangle
      if (-not [double]::IsInfinity($rect.Left) -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
        [ByWin32]::LeftClick([int][Math]::Round($rect.Left + ($rect.Width / 2)), [int][Math]::Round($rect.Top + ($rect.Height / 2)), $false)
        Start-Sleep -Milliseconds 80
      }
    } catch {}
  }
}

$textToType = [string]$p.text
if (-not $textToType) { throw "text parametresi bos olamaz." }

$prevClip = $null
$hadClipText = $false
try {
  if ([System.Windows.Forms.Clipboard]::ContainsText()) {
    $prevClip = [System.Windows.Forms.Clipboard]::GetText()
    $hadClipText = $true
  }
} catch {}

[System.Windows.Forms.Clipboard]::SetText($textToType)
Start-Sleep -Milliseconds 60
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 100

if ([bool]$p.pressEnter) {
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Milliseconds 80
}

if ($hadClipText -and $null -ne $prevClip) {
  try { [System.Windows.Forms.Clipboard]::SetText($prevClip) } catch {}
}

$out = @{
  ok = $true
  windowTitle = $win.Title
  typedLength = $textToType.Length
  pressedEnter = [bool]$p.pressEnter
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
  }

  if (action === 'send_keys') {
    return `${SHARED_DESKTOP_PREAMBLE}
$winTitle = ''
if ($p.hwnd -or $p.titleContains -or $p.processName) {
  $win = Resolve-TargetWindow -p $p
  Focus-TargetWindow -win $win
  $winTitle = $win.Title
}
$keys = [string]$p.keys
if (-not $keys) { throw "keys parametresi bos olamaz." }
[System.Windows.Forms.SendKeys]::SendWait($keys)
$out = @{
  ok = $true
  windowTitle = $winTitle
  keys = $keys
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
  }

  // capture_screenshot
  return `${SHARED_DESKTOP_PREAMBLE}
$savePath = [string]$p.savePath
if (-not $savePath) { throw "savePath parametresi zorunludur." }
$dir = Split-Path -Parent $savePath
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

$left = 0; $top = 0; $width = 0; $height = 0; $winTitle = 'PrimaryScreen'
if ($p.hwnd -or $p.titleContains -or $p.processName) {
  $win = Resolve-TargetWindow -p $p
  if ([bool]$p.focusFirst) { Focus-TargetWindow -win $win }
  $hWnd = [IntPtr]::new([int64]$win.Hwnd)
  $rect = New-Object ByWin32+RECT
  [void][ByWin32]::GetWindowRect($hWnd, [ref]$rect)
  $left = $rect.Left
  $top = $rect.Top
  $width = [Math]::Max(1, $rect.Right - $rect.Left)
  $height = [Math]::Max(1, $rect.Bottom - $rect.Top)
  $winTitle = $win.Title
} else {
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $left = $bounds.Left
  $top = $bounds.Top
  $width = $bounds.Width
  $height = $bounds.Height
}

$bmp = New-Object System.Drawing.Bitmap($width, $height)
$gfx = [System.Drawing.Graphics]::FromImage($bmp)
try {
  $gfx.CopyFromScreen($left, $top, 0, 0, $bmp.Size)
  $bmp.Save($savePath, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $gfx.Dispose()
  $bmp.Dispose()
}

$out = @{
  ok = $true
  path = $savePath
  windowTitle = $winTitle
  width = $width
  height = $height
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
}

async function runDesktopPowerShell<T>(
  action: DesktopAction,
  params: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<T> {
  if (process.env.DESKTOP_ENABLED === 'false') {
    throw new Error(
      'Masaüstü pencere otomasyonu .env içinde DESKTOP_ENABLED=false olarak devre dışı bırakılmış.',
    );
  }
  if (process.platform !== 'win32') {
    throw new Error(
      `Windows masaüstü pencere otomasyonu yalnızca Windows üzerinde çalışır (mevcut platform: ${process.platform}).`,
    );
  }

  const script = buildDesktopPowerShellScript(action);
  const b64 = Buffer.from(JSON.stringify(params), 'utf8').toString('base64');

  return new Promise<T>((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-STA', '-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: { ...process.env, BY_DESKTOP_PARAMS_B64: b64 },
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error('Windows UI Automation komutu zaman aşımına uğradı.'));
        return;
      }
      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim() || `PowerShell çıkış kodu: ${code}`;
        reject(new Error(detail));
        return;
      }
      const trimmed = stdout.trim();
      if (!trimmed) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(trimmed) as T);
      } catch {
        reject(new Error(`Masaüstü çıktısı JSON olarak ayrıştırılamadı: ${trimmed.slice(0, 300)}`));
      }
    });
  });
}

export function createDesktopServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-desktop',
    version: '0.1.0',
  });

  server.tool(
    'list_windows',
    'Windows üzerinde açık tüm görünür masaüstü pencerelerini (hwnd, processName, title, aktiflik) listeler (read).',
    {},
    async () => {
      try {
        return okResult(await runDesktopPowerShell('list_windows', {}));
      } catch (err) {
        return errorResult(`Desktop list_windows hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'inspect_window',
    'Belirtilen masaüstü penceresinin (Skype, Teams, Postman vb.) içindeki metinleri ve buton/input elemanlarını UI Automation ile okur (read).',
    {
      hwnd: z.number().int().optional().describe('list_windows çıktısındaki pencere hwnd numarası'),
      title_contains: z.string().optional().describe('Pencere başlığında geçecek ifade (örn: Skype)'),
      process_name: z.string().optional().describe('Uygulama process adı (örn: lync, Teams, Code)'),
      max_depth: z.number().int().min(1).max(16).default(8),
      max_elements: z.number().int().min(10).max(300).default(150),
    },
    async ({ hwnd, title_contains, process_name, max_depth, max_elements }) => {
      try {
        return okResult(
          await runDesktopPowerShell('inspect_window', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            maxDepth: max_depth,
            maxElements: max_elements,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop inspect_window hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'capture_screenshot',
    'Belirtilen pencerenin veya ana ekranın ekran görüntüsünü PNG dosyası olarak kaydeder (read).',
    {
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      focus_first: z.boolean().default(true).describe('Görüntü almadan önce pencereyi öne getir'),
      save_path: z.string().optional().describe('PNG kayıt yolu (boşsa geçici dizine kaydeder)'),
    },
    async ({ hwnd, title_contains, process_name, focus_first, save_path }) => {
      try {
        const targetPath = save_path?.trim()
          ? path.resolve(expandHome(save_path.trim()))
          : path.join(os.tmpdir(), 'by-assistant-screenshots', `desktop-${Date.now()}.png`);
        return okResult(
          await runDesktopPowerShell('capture_screenshot', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            focusFirst: focus_first,
            savePath: targetPath,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop capture_screenshot hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'focus_window',
    'Belirtilen masaüstü penceresini (minimize ise açarak) öne getirip aktif pencere yapar (write - onay gerektirir).',
    {
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
    },
    async ({ hwnd, title_contains, process_name }) => {
      try {
        return okResult(
          await runDesktopPowerShell('focus_window', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop focus_window hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'click_element',
    'Hedef penceredeki bir butona/elemana (automationId, nameContains veya ekran x,y koordinatı ile) tıklar (write - onay gerektirir).',
    {
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      automation_id: z.string().optional().describe('inspect_window ile alınan automationId'),
      name_contains: z.string().optional().describe('Eleman adında geçecek metin (örn: Gönder, Send)'),
      control_type: z.string().optional().describe('Örn: Button, Edit, TabItem, ListItem'),
      x: z.number().int().optional().describe('Doğrudan ekran X koordinatı'),
      y: z.number().int().optional().describe('Doğrudan ekran Y koordinatı'),
      double_click: z.boolean().default(false),
      force_mouse: z.boolean().default(false).describe('InvokePattern yerine gerçek fare tıklaması kullan'),
    },
    async ({
      hwnd,
      title_contains,
      process_name,
      automation_id,
      name_contains,
      control_type,
      x,
      y,
      double_click,
      force_mouse,
    }) => {
      try {
        return okResult(
          await runDesktopPowerShell('click_element', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            automationId: automation_id,
            nameContains: name_contains,
            controlType: control_type,
            x,
            y,
            doubleClick: double_click,
            forceMouse: force_mouse,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop click_element hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'type_text',
    'Hedef pencereye (ve opsiyonel giriş kutusuna) Türkçe karakter uyumlu metin yazar; istenirse Enter ile gönderir (write - onay gerektirir).',
    {
      text: z.string().describe('Yazılacak metin'),
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      automation_id: z.string().optional().describe('Yazmadan önce odaklanılacak giriş kutusu automationId'),
      name_contains: z.string().optional().describe('Yazmadan önce odaklanılacak giriş kutusu adı'),
      control_type: z.string().optional().describe('Örn: Edit veya Document'),
      press_enter: z.boolean().default(false).describe('Yazdıktan sonra Enter tuşuna bas'),
    },
    async ({
      text,
      hwnd,
      title_contains,
      process_name,
      automation_id,
      name_contains,
      control_type,
      press_enter,
    }) => {
      try {
        return okResult(
          await runDesktopPowerShell('type_text', {
            text,
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            automationId: automation_id,
            nameContains: name_contains,
            controlType: control_type,
            pressEnter: press_enter,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop type_text hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'send_keys',
    'Hedef pencereye SendKeys formatında tuş veya kısayol gönderir (örn: {ENTER}, ^a, %{TAB}) (write - onay gerektirir).',
    {
      keys: z.string().describe('SendKeys tuş dizisi (örn: {ENTER}, ^c, ^v, {ESC})'),
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
    },
    async ({ keys, hwnd, title_contains, process_name }) => {
      try {
        return okResult(
          await runDesktopPowerShell('send_keys', {
            keys,
            hwnd,
            titleContains: title_contains,
            processName: process_name,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop send_keys hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createDesktopServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
