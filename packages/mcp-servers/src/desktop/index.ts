import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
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
  | 'capture_screenshot'
  | 'launch_app'
  | 'wait_for_window'
  | 'scroll'
  | 'batch_actions';

export const DESKTOP_PROTOCOL_PREFIX = '__BY_DESK__';

const STARTUP_TIMEOUT_MS = 20_000;

const SHARED_DESKTOP_ENGINE = `
$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8Line([string]$text) {
  $bytes = $utf8NoBom.GetBytes($text + "\`n")
  $stdout = [Console]::OpenStandardOutput()
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Write-Frame($obj) {
  $json = $obj | ConvertTo-Json -Depth 7 -Compress
  Write-Utf8Line ('${DESKTOP_PROTOCOL_PREFIX}' + $json)
}

Add-Type -ReferencedAssemblies @(
  'UIAutomationClient',
  'UIAutomationTypes',
  'System.Windows.Forms',
  'System.Drawing',
  'WindowsBase'
) -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;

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

  [DllImport("kernel32.dll")]
  public static extern uint GetCurrentThreadId();

  [DllImport("user32.dll")]
  public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

  [DllImport("user32.dll")]
  public static extern bool AllowSetForegroundWindow(uint dwProcessId);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern IntPtr SetActiveWindow(IntPtr hWnd);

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

  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;

  private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const uint ASFW_ANY = 0xFFFFFFFF;

  public static void EnableDpiAwareness() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
      return;
    } catch {}
    try {
      SetProcessDPIAware();
    } catch {}
  }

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

      WinInfo info = new WinInfo();
      info.Hwnd = hWnd.ToInt64();
      info.Pid = (int)pid;
      info.ProcessName = procName;
      info.Title = title;
      info.IsForeground = (hWnd == fg);
      info.IsMinimized = IsIconic(hWnd);
      info.Left = r.Left;
      info.Top = r.Top;
      info.Width = w;
      info.Height = h;
      list.Add(info);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static bool ForceFocusWindow(IntPtr hWnd) {
    if (IsIconic(hWnd)) {
      ShowWindow(hWnd, 9);
      Thread.Sleep(80);
    } else {
      ShowWindow(hWnd, 5);
    }

    if (GetForegroundWindow() == hWnd) {
      return true;
    }

    uint curTid = GetCurrentThreadId();
    IntPtr fgWnd = GetForegroundWindow();
    uint dummyPid = 0;
    uint fgTid = fgWnd != IntPtr.Zero ? GetWindowThreadProcessId(fgWnd, out dummyPid) : 0;
    uint targetTid = GetWindowThreadProcessId(hWnd, out dummyPid);

    bool attachedFg = false;
    bool attachedTarget = false;
    try {
      AllowSetForegroundWindow(ASFW_ANY);
      if (fgTid != 0 && fgTid != curTid) {
        attachedFg = AttachThreadInput(curTid, fgTid, true);
      }
      if (targetTid != 0 && targetTid != curTid && targetTid != fgTid) {
        attachedTarget = AttachThreadInput(curTid, targetTid, true);
      }

      // Synthetic Alt tap bypasses Windows Foreground Lock Timeout
      keybd_event(0x12, 0x45, KEYEVENTF_EXTENDEDKEY, UIntPtr.Zero);
      keybd_event(0x12, 0x45, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, UIntPtr.Zero);

      BringWindowToTop(hWnd);
      SetForegroundWindow(hWnd);
      SetActiveWindow(hWnd);
    } finally {
      if (attachedTarget) {
        AttachThreadInput(curTid, targetTid, false);
      }
      if (attachedFg) {
        AttachThreadInput(curTid, fgTid, false);
      }
    }

    for (int i = 0; i < 5; i++) {
      if (GetForegroundWindow() == hWnd) return true;
      Thread.Sleep(30);
    }
    return GetForegroundWindow() == hWnd;
  }

  public static void ClickMouse(int x, int y, string button, bool doubleClick) {
    uint downFlag = MOUSEEVENTF_LEFTDOWN;
    uint upFlag = MOUSEEVENTF_LEFTUP;
    string b = (button ?? "left").ToLowerInvariant();
    if (b == "right") {
      downFlag = MOUSEEVENTF_RIGHTDOWN;
      upFlag = MOUSEEVENTF_RIGHTUP;
    } else if (b == "middle") {
      downFlag = MOUSEEVENTF_MIDDLEDOWN;
      upFlag = MOUSEEVENTF_MIDDLEUP;
    }

    SetCursorPos(x, y);
    Thread.Sleep(25);
    mouse_event(downFlag, 0, 0, 0, UIntPtr.Zero);
    mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
    if (doubleClick) {
      Thread.Sleep(55);
      mouse_event(downFlag, 0, 0, 0, UIntPtr.Zero);
      mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
    }
  }

  public static void ScrollWheel(int x, int y, int delta) {
    SetCursorPos(x, y);
    Thread.Sleep(20);
    mouse_event(MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)delta), UIntPtr.Zero);
  }

  private static bool TryMapKey(string rawToken, out byte vk, out bool extended) {
    vk = 0;
    extended = false;
    string t = rawToken.Trim().ToUpperInvariant();
    if (t.Length == 0) return false;

    if (t == "CTRL" || t == "CONTROL") { vk = 0x11; return true; }
    if (t == "SHIFT") { vk = 0x10; return true; }
    if (t == "ALT" || t == "MENU") { vk = 0x12; return true; }
    if (t == "WIN" || t == "LWIN" || t == "META" || t == "SUPER") { vk = 0x5B; extended = true; return true; }
    if (t == "ENTER" || t == "RETURN") { vk = 0x0D; return true; }
    if (t == "ESC" || t == "ESCAPE") { vk = 0x1B; return true; }
    if (t == "TAB") { vk = 0x09; return true; }
    if (t == "BACKSPACE" || t == "BACK") { vk = 0x08; return true; }
    if (t == "DELETE" || t == "DEL") { vk = 0x2E; extended = true; return true; }
    if (t == "INSERT" || t == "INS") { vk = 0x2D; extended = true; return true; }
    if (t == "SPACE") { vk = 0x20; return true; }
    if (t == "UP") { vk = 0x26; extended = true; return true; }
    if (t == "DOWN") { vk = 0x28; extended = true; return true; }
    if (t == "LEFT") { vk = 0x25; extended = true; return true; }
    if (t == "RIGHT") { vk = 0x27; extended = true; return true; }
    if (t == "HOME") { vk = 0x24; extended = true; return true; }
    if (t == "END") { vk = 0x23; extended = true; return true; }
    if (t == "PAGEUP" || t == "PGUP") { vk = 0x21; extended = true; return true; }
    if (t == "PAGEDOWN" || t == "PGDN") { vk = 0x22; extended = true; return true; }

    if (t.StartsWith("F") && t.Length >= 2 && t.Length <= 3) {
      int fNum = 0;
      if (int.TryParse(t.Substring(1), out fNum) && fNum >= 1 && fNum <= 12) {
        vk = (byte)(0x70 + fNum - 1);
        return true;
      }
    }

    if (t.Length == 1) {
      char ch = t[0];
      if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) {
        vk = (byte)ch;
        return true;
      }
    }
    return false;
  }

  public static bool SendKeyCombo(string combo) {
    if (string.IsNullOrEmpty(combo)) return false;
    string trimmed = combo.Trim();
    if (trimmed.IndexOf('{') >= 0 || trimmed.IndexOf('}') >= 0 || trimmed.IndexOf('^') >= 0 || trimmed.IndexOf('%') >= 0 || trimmed.IndexOf('~') >= 0) {
      return false;
    }

    string[] parts = trimmed.Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
    if (parts.Length == 0) return false;

    List<byte> vks = new List<byte>();
    List<bool> exts = new List<bool>();
    for (int i = 0; i < parts.Length; i++) {
      byte vk = 0;
      bool ext = false;
      if (!TryMapKey(parts[i], out vk, out ext)) {
        return false;
      }
      vks.Add(vk);
      exts.Add(ext);
    }

    for (int i = 0; i < vks.Count; i++) {
      uint flags = exts[i] ? KEYEVENTF_EXTENDEDKEY : 0;
      keybd_event(vks[i], 0, flags, UIntPtr.Zero);
      Thread.Sleep(10);
    }
    for (int i = vks.Count - 1; i >= 0; i--) {
      uint flags = (exts[i] ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP;
      keybd_event(vks[i], 0, flags, UIntPtr.Zero);
      Thread.Sleep(10);
    }
    return true;
  }
}

public static class ByUia {
  public class ElementInfo {
    public string controlType;
    public string name;
    public string automationId;
    public string className;
    public bool isEnabled;
    public bool isFocused;
    public bool isKeyboardFocusable;
    public int centerX;
    public int centerY;
    public Dictionary<string, int> bounds;
    public string valuePreview;
  }

  public class InspectResult {
    public List<ElementInfo> Elements;
    public List<string> TextSnippets;
    public int VisitedNodes;
    public bool Truncated;
    public ElementInfo FocusedElement;
  }

  private static readonly HashSet<string> InteractiveTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "Button", "Edit", "Document", "CheckBox", "RadioButton",
    "ComboBox", "ListItem", "MenuItem", "TabItem", "Hyperlink",
    "TreeItem", "SplitButton", "DataItem", "Slider", "Spinner"
  };

  private static readonly Dictionary<string, ControlType> ControlTypeMap = new Dictionary<string, ControlType>(StringComparer.OrdinalIgnoreCase) {
    { "Button", ControlType.Button },
    { "Edit", ControlType.Edit },
    { "Document", ControlType.Document },
    { "CheckBox", ControlType.CheckBox },
    { "RadioButton", ControlType.RadioButton },
    { "ComboBox", ControlType.ComboBox },
    { "ListItem", ControlType.ListItem },
    { "MenuItem", ControlType.MenuItem },
    { "TabItem", ControlType.TabItem },
    { "Hyperlink", ControlType.Hyperlink },
    { "TreeItem", ControlType.TreeItem },
    { "Text", ControlType.Text },
    { "Window", ControlType.Window },
    { "Pane", ControlType.Pane },
    { "Group", ControlType.Group },
    { "ToolBar", ControlType.ToolBar },
    { "DataItem", ControlType.DataItem },
    { "List", ControlType.List },
    { "Tree", ControlType.Tree },
    { "Menu", ControlType.Menu },
    { "Tab", ControlType.Tab },
    { "Image", ControlType.Image },
    { "Custom", ControlType.Custom },
    { "SplitButton", ControlType.SplitButton },
    { "ScrollBar", ControlType.ScrollBar },
    { "Slider", ControlType.Slider },
    { "Spinner", ControlType.Spinner },
    { "StatusBar", ControlType.StatusBar },
    { "TitleBar", ControlType.TitleBar }
  };

  private static CacheRequest CreateCacheRequest(bool includeChildren) {
    CacheRequest cr = new CacheRequest();
    cr.TreeScope = includeChildren ? (TreeScope.Element | TreeScope.Children) : TreeScope.Element;
    cr.TreeFilter = Automation.ControlViewCondition;
    cr.Add(AutomationElement.NameProperty);
    cr.Add(AutomationElement.AutomationIdProperty);
    cr.Add(AutomationElement.ClassNameProperty);
    cr.Add(AutomationElement.ControlTypeProperty);
    cr.Add(AutomationElement.IsEnabledProperty);
    cr.Add(AutomationElement.IsOffscreenProperty);
    cr.Add(AutomationElement.BoundingRectangleProperty);
    cr.Add(AutomationElement.IsKeyboardFocusableProperty);
    cr.Add(AutomationElement.HasKeyboardFocusProperty);
    cr.Add(ValuePattern.ValueProperty);
    return cr;
  }

  private static string GetCachedString(AutomationElement el, AutomationProperty prop) {
    try {
      object val = el.GetCachedPropertyValue(prop, true);
      if (val != null && val != AutomationElement.NotSupported) {
        return val.ToString().Trim();
      }
    } catch {}
    return "";
  }

  private static bool GetCachedBool(AutomationElement el, AutomationProperty prop) {
    try {
      object val = el.GetCachedPropertyValue(prop, true);
      if (val != null && val != AutomationElement.NotSupported && val is bool) {
        return (bool)val;
      }
    } catch {}
    return false;
  }

  private static string GetCachedControlTypeName(AutomationElement el) {
    try {
      object val = el.GetCachedPropertyValue(AutomationElement.ControlTypeProperty, true);
      ControlType ct = val as ControlType;
      if (ct != null && ct.ProgrammaticName != null) {
        return ct.ProgrammaticName.Replace("ControlType.", "");
      }
    } catch {}
    return "";
  }

  private static Rect GetCachedRect(AutomationElement el) {
    try {
      object val = el.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty, true);
      if (val != null && val != AutomationElement.NotSupported && val is Rect) {
        return (Rect)val;
      }
    } catch {}
    return Rect.Empty;
  }

  private static ElementInfo BuildElementInfo(AutomationElement el, string ctName, string elName, string autoId, string clsName, bool isEnabled, bool isFocused, bool isFocusable, Rect rect, string valText) {
    ElementInfo info = new ElementInfo();
    info.controlType = ctName;
    info.name = elName;
    info.automationId = autoId;
    info.className = clsName;
    info.isEnabled = isEnabled;
    info.isFocused = isFocused;
    info.isKeyboardFocusable = isFocusable;
    info.centerX = (int)Math.Round(rect.Left + (rect.Width / 2.0));
    info.centerY = (int)Math.Round(rect.Top + (rect.Height / 2.0));
    Dictionary<string, int> b = new Dictionary<string, int>();
    b["left"] = (int)Math.Round(rect.Left);
    b["top"] = (int)Math.Round(rect.Top);
    b["width"] = (int)Math.Round(rect.Width);
    b["height"] = (int)Math.Round(rect.Height);
    info.bounds = b;
    info.valuePreview = valText.Length > 200 ? valText.Substring(0, 200) + "..." : valText;
    return info;
  }

  private static bool MatchesFilter(string filter, string ctName, string elName, string autoId, string clsName, string valText) {
    if (string.IsNullOrEmpty(filter)) return true;
    StringComparison cmp = StringComparison.OrdinalIgnoreCase;
    return (elName.IndexOf(filter, cmp) >= 0) ||
           (autoId.IndexOf(filter, cmp) >= 0) ||
           (clsName.IndexOf(filter, cmp) >= 0) ||
           (ctName.IndexOf(filter, cmp) >= 0) ||
           (valText.IndexOf(filter, cmp) >= 0);
  }

  private class QueueItem {
    public AutomationElement El;
    public int Depth;
    public QueueItem(AutomationElement el, int depth) {
      this.El = el;
      this.Depth = depth;
    }
  }

  public static InspectResult InspectWindow(long hwnd, int maxDepth, int maxElements, int maxVisited, string filterText) {
    InspectResult res = new InspectResult();
    res.Elements = new List<ElementInfo>();
    res.TextSnippets = new List<string>();
    res.VisitedNodes = 0;
    res.Truncated = false;
    res.FocusedElement = null;

    string filter = (filterText ?? "").Trim();
    HashSet<string> seenText = new HashSet<string>();
    CacheRequest cr = CreateCacheRequest(true);
    AutomationElement root = AutomationElement.FromHandle(new IntPtr(hwnd)).GetUpdatedCache(cr);

    int targetPid = 0;
    try {
      uint p = 0;
      ByWin32.GetWindowThreadProcessId(new IntPtr(hwnd), out p);
      targetPid = (int)p;
    } catch {}

    try {
      AutomationElement focused = AutomationElement.FocusedElement;
      if (focused != null && targetPid > 0) {
        AutomationElement fCached = focused.GetUpdatedCache(CreateCacheRequest(false));
        if (fCached.Current.ProcessId == targetPid) {
          Rect fRect = GetCachedRect(fCached);
          if (!fRect.IsEmpty && fRect.Width > 0 && fRect.Height > 0) {
            res.FocusedElement = BuildElementInfo(
              fCached,
              GetCachedControlTypeName(fCached),
              GetCachedString(fCached, AutomationElement.NameProperty),
              GetCachedString(fCached, AutomationElement.AutomationIdProperty),
              GetCachedString(fCached, AutomationElement.ClassNameProperty),
              GetCachedBool(fCached, AutomationElement.IsEnabledProperty),
              true,
              GetCachedBool(fCached, AutomationElement.IsKeyboardFocusableProperty),
              fRect,
              GetCachedString(fCached, ValuePattern.ValueProperty)
            );
          }
        }
      }
    } catch {}

    Queue<QueueItem> queue = new Queue<QueueItem>();
    queue.Enqueue(new QueueItem(root, 0));

    while (queue.Count > 0) {
      if (res.Elements.Count >= maxElements || res.VisitedNodes >= maxVisited) {
        res.Truncated = true;
        break;
      }

      QueueItem item = queue.Dequeue();
      AutomationElement el = item.El;
      int depth = item.Depth;
      res.VisitedNodes++;

      string ctName = GetCachedControlTypeName(el);
      string elName = GetCachedString(el, AutomationElement.NameProperty);
      string autoId = GetCachedString(el, AutomationElement.AutomationIdProperty);
      string clsName = GetCachedString(el, AutomationElement.ClassNameProperty);
      bool isEnabled = GetCachedBool(el, AutomationElement.IsEnabledProperty);
      bool isOffscreen = GetCachedBool(el, AutomationElement.IsOffscreenProperty);
      bool isFocused = GetCachedBool(el, AutomationElement.HasKeyboardFocusProperty);
      bool isFocusable = GetCachedBool(el, AutomationElement.IsKeyboardFocusableProperty);
      Rect rect = GetCachedRect(el);
      bool hasRect = !rect.IsEmpty && !double.IsInfinity(rect.Left) && rect.Width > 0 && rect.Height > 0;
      string valText = GetCachedString(el, ValuePattern.ValueProperty);

      if (!isOffscreen) {
        if (elName.Length > 0 && elName.Length <= 400 && res.TextSnippets.Count < 120) {
          if (seenText.Add(elName)) res.TextSnippets.Add(elName);
        }
        if (valText.Length > 0 && valText.Length <= 1000 && res.TextSnippets.Count < 120) {
          if (seenText.Add(valText)) res.TextSnippets.Add(valText);
        }

        bool isCandidate = hasRect && (InteractiveTypes.Contains(ctName) || autoId.Length > 0 || isFocusable);
        if (isCandidate && depth > 0 && MatchesFilter(filter, ctName, elName, autoId, clsName, valText)) {
          res.Elements.Add(BuildElementInfo(el, ctName, elName, autoId, clsName, isEnabled, isFocused, isFocusable, rect, valText));
        }
      }

      if (depth < maxDepth && res.VisitedNodes < maxVisited && res.Elements.Count < maxElements) {
        try {
          AutomationElementCollection children = el.CachedChildren;
          int childCap = Math.Min(children.Count, 120);
          for (int i = 0; i < childCap; i++) {
            try {
              AutomationElement ch = children[i].GetUpdatedCache(cr);
              queue.Enqueue(new QueueItem(ch, depth + 1));
            } catch {}
          }
        } catch {}
      }
    }

    return res;
  }

  public static AutomationElement FindElement(long hwnd, string automationId, string nameContains, string controlType, int maxDepth, int maxVisited, int matchIndex) {
    string aidFilter = (automationId ?? "").Trim();
    string nameFilter = (nameContains ?? "").Trim();
    string ctFilter = (controlType ?? "").Trim();
    if (aidFilter.Length == 0 && nameFilter.Length == 0 && ctFilter.Length == 0) {
      return null;
    }

    AutomationElement root = AutomationElement.FromHandle(new IntPtr(hwnd));

    // Fast path: native UIA FindFirst for exact automationId lookups
    if (aidFilter.Length > 0 && nameFilter.Length == 0 && matchIndex == 0) {
      try {
        Condition cond = new PropertyCondition(AutomationElement.AutomationIdProperty, aidFilter);
        ControlType mappedCt = null;
        if (ctFilter.Length > 0 && ControlTypeMap.TryGetValue(ctFilter, out mappedCt)) {
          cond = new AndCondition(cond, new PropertyCondition(AutomationElement.ControlTypeProperty, mappedCt));
        }
        AutomationElement fastHit = root.FindFirst(TreeScope.Descendants, cond);
        if (fastHit != null) return fastHit;
      } catch {}
    }

    CacheRequest cr = CreateCacheRequest(true);
    Queue<QueueItem> queue = new Queue<QueueItem>();
    try {
      queue.Enqueue(new QueueItem(root.GetUpdatedCache(cr), 0));
    } catch {
      return null;
    }

    int visited = 0;
    int seenMatches = 0;
    while (queue.Count > 0 && visited < maxVisited) {
      QueueItem item = queue.Dequeue();
      AutomationElement el = item.El;
      int depth = item.Depth;
      visited++;

      bool isOffscreen = GetCachedBool(el, AutomationElement.IsOffscreenProperty);
      if (!isOffscreen && depth > 0) {
        string ct = GetCachedControlTypeName(el);
        string nm = GetCachedString(el, AutomationElement.NameProperty);
        string aid = GetCachedString(el, AutomationElement.AutomationIdProperty);

        bool ctOk = ctFilter.Length == 0 || string.Equals(ct, ctFilter, StringComparison.OrdinalIgnoreCase);
        bool aidOk = aidFilter.Length == 0 || string.Equals(aid, aidFilter, StringComparison.OrdinalIgnoreCase);
        bool nameOk = nameFilter.Length == 0 || nm.IndexOf(nameFilter, StringComparison.OrdinalIgnoreCase) >= 0;

        if (ctOk && aidOk && nameOk) {
          if (seenMatches == matchIndex) return el;
          seenMatches++;
        }
      }

      if (depth < maxDepth && visited < maxVisited) {
        try {
          AutomationElementCollection children = el.CachedChildren;
          int childCap = Math.Min(children.Count, 120);
          for (int i = 0; i < childCap; i++) {
            try {
              queue.Enqueue(new QueueItem(children[i].GetUpdatedCache(cr), depth + 1));
            } catch {}
          }
        } catch {}
      }
    }

    return null;
  }

  public static bool TrySetValue(AutomationElement el, string value) {
    try {
      object patternObj = null;
      if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patternObj)) {
        ValuePattern vp = patternObj as ValuePattern;
        if (vp != null && !vp.Current.IsReadOnly) {
          vp.SetValue(value);
          return true;
        }
      }
    } catch {}
    return false;
  }
}
"@

[ByWin32]::EnableDpiAwareness()

function Find-MatchingWindow {
  param($p)
  $windows = [ByWin32]::GetTopWindows()
  if ($p.hwnd) {
    $targetHwnd = [int64]$p.hwnd
    return $windows | Where-Object { $_.Hwnd -eq $targetHwnd } | Select-Object -First 1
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
  return $filtered | Select-Object -First 1
}

function Resolve-TargetWindow {
  param($p)
  $hit = Find-MatchingWindow -p $p
  if (-not $hit) {
    $titleFilter = if ($p.titleContains) { ([string]$p.titleContains).Trim() } else { '' }
    $procFilter = if ($p.processName) { ([string]$p.processName).Trim() } else { '' }
    throw "Eslesen acik pencere bulunamadi (hwnd='$($p.hwnd)', title='$titleFilter', process='$procFilter'). Once list_windows ile acik pencereleri kontrol edin."
  }
  return $hit
}

function Format-WindowObj($w) {
  return [pscustomobject]@{
    hwnd = $w.Hwnd
    pid = $w.Pid
    processName = $w.ProcessName
    title = $w.Title
    isForeground = $w.IsForeground
    isMinimized = $w.IsMinimized
    bounds = @{ left = $w.Left; top = $w.Top; width = $w.Width; height = $w.Height }
  }
}

function Invoke-DesktopAction {
  param([string]$action, $p)

  if ($action -eq 'list_windows') {
    $windows = [ByWin32]::GetTopWindows()
    $titleFilter = if ($p.titleContains) { ([string]$p.titleContains).Trim() } else { '' }
    $procFilter = if ($p.processName) { ([string]$p.processName).Trim() } else { '' }
    if ($procFilter) {
      $windows = @($windows | Where-Object { $_.ProcessName -and $_.ProcessName.IndexOf($procFilter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })
    }
    if ($titleFilter) {
      $windows = @($windows | Where-Object { $_.Title -and $_.Title.IndexOf($titleFilter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })
    }
    return @{
      count = $windows.Count
      windows = @($windows | ForEach-Object { Format-WindowObj $_ })
    }
  }

  if ($action -eq 'wait_for_window') {
    $timeoutMs = if ($p.timeoutMs) { [int]$p.timeoutMs } else { 8000 }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
      $hit = Find-MatchingWindow -p $p
      if ($hit) {
        return @{ ok = $true; elapsedMs = [int]$sw.ElapsedMilliseconds; window = (Format-WindowObj $hit) }
      }
      Start-Sleep -Milliseconds 100
    }
    throw "Pencere zaman asimi (\${timeoutMs}ms): title='$($p.titleContains)', process='$($p.processName)'."
  }

  if ($action -eq 'launch_app') {
    $target = ([string]$p.target).Trim()
    if (-not $target) { throw "target parametresi bos olamaz." }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $target
    $psi.UseShellExecute = $true
    if ($p.args) { $psi.Arguments = [string]$p.args }
    if ($p.workingDir) { $psi.WorkingDirectory = [string]$p.workingDir }
    $proc = [System.Diagnostics.Process]::Start($psi)
    $pidOut = if ($proc) { $proc.Id } else { $null }

    $winObj = $null
    $waitTitle = if ($p.waitForTitle) { ([string]$p.waitForTitle).Trim() } else { '' }
    $waitProc = if ($p.waitForProcess) { ([string]$p.waitForProcess).Trim() } else { '' }
    $waitTimeoutMs = if ($null -ne $p.waitTimeoutMs) { [int]$p.waitTimeoutMs } else { 5000 }
    if ($waitTimeoutMs -gt 0 -and ($waitTitle -or $waitProc)) {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      while ($sw.ElapsedMilliseconds -lt $waitTimeoutMs) {
        $hit = Find-MatchingWindow -p ([pscustomobject]@{ titleContains = $waitTitle; processName = $waitProc })
        if ($hit) {
          $winObj = Format-WindowObj $hit
          break
        }
        Start-Sleep -Milliseconds 100
      }
    }
    return @{ ok = $true; target = $target; pid = $pidOut; window = $winObj }
  }

  if ($action -eq 'inspect_window') {
    $win = Resolve-TargetWindow -p $p
    $maxDepth = if ($p.maxDepth) { [int]$p.maxDepth } else { 14 }
    $maxElements = if ($p.maxElements) { [int]$p.maxElements } else { 120 }
    $maxVisited = if ($p.maxVisited) { [int]$p.maxVisited } else { 1500 }
    $filterText = if ($p.filterText) { [string]$p.filterText } else { '' }
    $scan = [ByUia]::InspectWindow([int64]$win.Hwnd, $maxDepth, $maxElements, $maxVisited, $filterText)
    return @{
      window = (Format-WindowObj $win)
      elementCount = $scan.Elements.Count
      visitedNodes = $scan.VisitedNodes
      truncated = $scan.Truncated
      focusedElement = $scan.FocusedElement
      interactiveElements = $scan.Elements
      textSnippets = $scan.TextSnippets
    }
  }

  if ($action -eq 'focus_window') {
    $win = Resolve-TargetWindow -p $p
    $verified = [ByWin32]::ForceFocusWindow([IntPtr]::new([int64]$win.Hwnd))
    return @{
      ok = $true
      verifiedForeground = $verified
      hwnd = $win.Hwnd
      processName = $win.ProcessName
      title = $win.Title
    }
  }

  if ($action -eq 'click_element') {
    $win = Resolve-TargetWindow -p $p
    [void][ByWin32]::ForceFocusWindow([IntPtr]::new([int64]$win.Hwnd))
    $doubleClick = [bool]$p.doubleClick
    $forceMouse = [bool]$p.forceMouse
    $button = if ($p.button) { [string]$p.button } else { 'left' }

    if ($null -ne $p.x -and $null -ne $p.y) {
      $cx = [int]$p.x
      $cy = [int]$p.y
      if ([bool]$p.relativeToWindow) {
        $cx = $cx + [int]$win.Left
        $cy = $cy + [int]$win.Top
      }
      [ByWin32]::ClickMouse($cx, $cy, $button, $doubleClick)
      return @{ ok = $true; method = 'coordinates'; button = $button; x = $cx; y = $cy; windowTitle = $win.Title }
    }

    $matchIdx = if ($p.matchIndex) { [int]$p.matchIndex } else { 0 }
    $el = [ByUia]::FindElement([int64]$win.Hwnd, [string]$p.automationId, [string]$p.nameContains, [string]$p.controlType, 16, 2500, $matchIdx)
    if (-not $el) {
      throw "Hedef UI elemani bulunamadi (automationId='$($p.automationId)', nameContains='$($p.nameContains)', controlType='$($p.controlType)')."
    }

    $method = 'mouse_click'
    if (-not $forceMouse -and -not $doubleClick -and $button -eq 'left') {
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
      if ($rect.IsEmpty -or [double]::IsInfinity($rect.Left) -or $rect.Width -le 0 -or $rect.Height -le 0) {
        throw "Elemanin ekran koordinatlari alinamadi."
      }
      $cx = [int][Math]::Round($rect.Left + ($rect.Width / 2))
      $cy = [int][Math]::Round($rect.Top + ($rect.Height / 2))
      [ByWin32]::ClickMouse($cx, $cy, $button, $doubleClick)
    }

    return @{
      ok = $true
      method = $method
      button = $button
      windowTitle = $win.Title
      elementName = [string]$el.Current.Name
      x = $cx
      y = $cy
    }
  }

  if ($action -eq 'type_text') {
    $win = Resolve-TargetWindow -p $p
    [void][ByWin32]::ForceFocusWindow([IntPtr]::new([int64]$win.Hwnd))

    $textToType = [string]$p.text
    if (-not $textToType) { throw "text parametresi bos olamaz." }
    $usedValuePattern = $false

    if ($null -ne $p.x -and $null -ne $p.y) {
      $cx = [int]$p.x
      $cy = [int]$p.y
      if ([bool]$p.relativeToWindow) {
        $cx = $cx + [int]$win.Left
        $cy = $cy + [int]$win.Top
      }
      [ByWin32]::ClickMouse($cx, $cy, 'left', $false)
      Start-Sleep -Milliseconds 60
    } elseif ($p.automationId -or $p.nameContains -or $p.controlType) {
      $el = [ByUia]::FindElement([int64]$win.Hwnd, [string]$p.automationId, [string]$p.nameContains, [string]$p.controlType, 16, 2500, 0)
      if ($el) {
        if ([bool]$p.useValuePattern -and [ByUia]::TrySetValue($el, $textToType)) {
          $usedValuePattern = $true
        } else {
          try { $el.SetFocus() } catch {}
          try {
            $rect = $el.Current.BoundingRectangle
            if (-not $rect.IsEmpty -and -not [double]::IsInfinity($rect.Left) -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
              [ByWin32]::ClickMouse([int][Math]::Round($rect.Left + ($rect.Width / 2)), [int][Math]::Round($rect.Top + ($rect.Height / 2)), 'left', $false)
              Start-Sleep -Milliseconds 60
            }
          } catch {}
        }
      }
    }

    if (-not $usedValuePattern) {
      if ([bool]$p.clearFirst) {
        [void][ByWin32]::SendKeyCombo('Ctrl+A')
        Start-Sleep -Milliseconds 30
        [void][ByWin32]::SendKeyCombo('Backspace')
        Start-Sleep -Milliseconds 30
      }

      $prevClip = $null
      $hadClipText = $false
      try {
        if ([System.Windows.Forms.Clipboard]::ContainsText()) {
          $prevClip = [System.Windows.Forms.Clipboard]::GetText()
          $hadClipText = $true
        }
      } catch {}

      [System.Windows.Forms.Clipboard]::SetText($textToType)
      Start-Sleep -Milliseconds 40
      if (-not [ByWin32]::SendKeyCombo('Ctrl+V')) {
        [System.Windows.Forms.SendKeys]::SendWait('^v')
      }
      Start-Sleep -Milliseconds 80

      if ($hadClipText -and $null -ne $prevClip) {
        try { [System.Windows.Forms.Clipboard]::SetText($prevClip) } catch {}
      }
    }

    if ([bool]$p.pressEnter) {
      if (-not [ByWin32]::SendKeyCombo('Enter')) {
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
      }
      Start-Sleep -Milliseconds 60
    }

    return @{
      ok = $true
      windowTitle = $win.Title
      typedLength = $textToType.Length
      usedValuePattern = $usedValuePattern
      pressedEnter = [bool]$p.pressEnter
    }
  }

  if ($action -eq 'send_keys') {
    $winTitle = ''
    if ($p.hwnd -or $p.titleContains -or $p.processName) {
      $win = Resolve-TargetWindow -p $p
      [void][ByWin32]::ForceFocusWindow([IntPtr]::new([int64]$win.Hwnd))
      $winTitle = $win.Title
    }
    $keys = [string]$p.keys
    if (-not $keys) { throw "keys parametresi bos olamaz." }
    $usedWin32 = [ByWin32]::SendKeyCombo($keys)
    if (-not $usedWin32) {
      [System.Windows.Forms.SendKeys]::SendWait($keys)
    }
    return @{
      ok = $true
      method = if ($usedWin32) { 'keybd_event' } else { 'sendkeys_fallback' }
      windowTitle = $winTitle
      keys = $keys
    }
  }

  if ($action -eq 'scroll') {
    $dir = if ($p.direction) { ([string]$p.direction).ToLowerInvariant() } else { 'down' }
    $clicks = if ($p.clicks) { [int]$p.clicks } else { 5 }
    $delta = if ($dir -eq 'up') { 120 * $clicks } else { -120 * $clicks }

    $cx = 0
    $cy = 0
    $winTitle = ''
    if ($p.hwnd -or $p.titleContains -or $p.processName) {
      $win = Resolve-TargetWindow -p $p
      [void][ByWin32]::ForceFocusWindow([IntPtr]::new([int64]$win.Hwnd))
      $winTitle = $win.Title
      if ($null -ne $p.x -and $null -ne $p.y) {
        $cx = [int]$p.x
        $cy = [int]$p.y
        if ([bool]$p.relativeToWindow) {
          $cx = $cx + [int]$win.Left
          $cy = $cy + [int]$win.Top
        }
      } else {
        $cx = [int]$win.Left + [int][Math]::Round($win.Width / 2)
        $cy = [int]$win.Top + [int][Math]::Round($win.Height / 2)
      }
    } elseif ($null -ne $p.x -and $null -ne $p.y) {
      $cx = [int]$p.x
      $cy = [int]$p.y
    } else {
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $cx = $bounds.Left + [int][Math]::Round($bounds.Width / 2)
      $cy = $bounds.Top + [int][Math]::Round($bounds.Height / 2)
    }

    [ByWin32]::ScrollWheel($cx, $cy, $delta)
    return @{ ok = $true; windowTitle = $winTitle; direction = $dir; clicks = $clicks; x = $cx; y = $cy }
  }

  if ($action -eq 'capture_screenshot') {
    $savePath = [string]$p.savePath
    if (-not $savePath) { throw "savePath parametresi zorunludur." }
    $dir = Split-Path -Parent $savePath
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

    $left = 0; $top = 0; $width = 0; $height = 0; $winTitle = 'PrimaryScreen'
    if ($p.hwnd -or $p.titleContains -or $p.processName) {
      $win = Resolve-TargetWindow -p $p
      if ([bool]$p.focusFirst) { [void][ByWin32]::ForceFocusWindow([IntPtr]::new([int64]$win.Hwnd)) }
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

    return @{
      ok = $true
      path = $savePath
      windowTitle = $winTitle
      width = $width
      height = $height
    }
  }

  if ($action -eq 'batch_actions') {
    $steps = @($p.actions)
    if ($steps.Count -eq 0) { throw "actions listesi bos olamaz." }
    $results = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $steps.Count; $i++) {
      $step = $steps[$i]
      $stepAction = [string]$step.action
      $stepParams = if ($step.params) { $step.params } else { [pscustomobject]@{} }
      try {
        if ($stepAction -eq 'sleep') {
          $ms = if ($stepParams.ms) { [int]$stepParams.ms } else { 200 }
          Start-Sleep -Milliseconds ([Math]::Min([Math]::Max($ms, 0), 10000))
          [void]$results.Add(@{ index = $i; action = 'sleep'; ok = $true; ms = $ms })
        } elseif ($stepAction -eq 'batch_actions') {
          throw "Ic ice batch_actions desteklenmiyor."
        } else {
          $res = Invoke-DesktopAction -action $stepAction -p $stepParams
          [void]$results.Add(@{ index = $i; action = $stepAction; ok = $true; result = $res })
        }
      } catch {
        throw "Adim $i ($stepAction) hatasi: $($_.Exception.Message)"
      }
    }
    return @{ ok = $true; completedCount = $results.Count; results = $results }
  }

  throw "Bilinmeyen masaustu aksiyonu: $action"
}
`;

export function buildDesktopWorkerScript(): string {
  return `${SHARED_DESKTOP_ENGINE}
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8NoBom)
Write-Frame @{ ready = $true; pid = $PID }

while ($true) {
  $line = $reader.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }

  $reqId = $null
  try {
    $req = $line | ConvertFrom-Json
    $reqId = $req.id
    $reqAction = [string]$req.action
    $reqParams = if ($req.params) { $req.params } else { [pscustomobject]@{} }
    $data = Invoke-DesktopAction -action $reqAction -p $reqParams
    Write-Frame @{ id = $reqId; ok = $true; data = $data }
  } catch {
    Write-Frame @{ id = $reqId; ok = $false; error = $_.Exception.Message }
  }
}
`;
}

export function buildDesktopPowerShellScript(action: DesktopAction): string {
  return `${SHARED_DESKTOP_ENGINE}
$paramsJson = '{}'
if ($env:BY_DESKTOP_PARAMS_B64) {
  $bytes = [System.Convert]::FromBase64String($env:BY_DESKTOP_PARAMS_B64)
  $paramsJson = [System.Text.Encoding]::UTF8.GetString($bytes)
}
$p = $paramsJson | ConvertFrom-Json
$out = Invoke-DesktopAction -action '${action}' -p $p
$out | ConvertTo-Json -Depth 7 -Compress
`;
}

interface WorkerResponseFrame {
  ready?: boolean;
  pid?: number;
  id?: string | null;
  ok?: boolean;
  data?: unknown;
  error?: string;
}

interface PendingRequest {
  id: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface DesktopWorkerOptions {
  spawnFactory?: () => Promise<{ child: ChildProcess; cleanup?: () => Promise<void> }>;
  startupTimeoutMs?: number;
}

export class DesktopWorkerClient {
  private child: ChildProcess | null = null;
  private cleanupFn: (() => Promise<void>) | null = null;
  private stdoutBuffer = '';
  private stderrBuffer = '';
  private readyPromise: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private pending: PendingRequest | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly spawnFactory: () => Promise<{ child: ChildProcess; cleanup?: () => Promise<void> }>;
  private readonly startupTimeoutMs: number;

  constructor(options?: DesktopWorkerOptions) {
    this.startupTimeoutMs = options?.startupTimeoutMs ?? STARTUP_TIMEOUT_MS;
    this.spawnFactory =
      options?.spawnFactory ??
      (async () => {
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

        const dir = path.join(os.tmpdir(), 'by-assistant-desktop');
        await fs.mkdir(dir, { recursive: true });
        const scriptPath = path.join(dir, `worker-${process.pid}-${crypto.randomUUID()}.ps1`);
        // UTF-8 BOM guarantees PowerShell 5.1 decodes Turkish literals reliably
        await fs.writeFile(scriptPath, `\uFEFF${buildDesktopWorkerScript()}`, {
          encoding: 'utf8',
          mode: 0o600,
        });

        const child = spawn(
          'powershell.exe',
          [
            '-STA',
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            scriptPath,
          ],
          {
            shell: false,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );

        return {
          child,
          cleanup: async () => {
            await fs.rm(scriptPath, { force: true }).catch(() => {});
          },
        };
      });
  }

  private handleStdoutChunk(chunk: Buffer): void {
    this.stdoutBuffer += chunk.toString('utf8');
    let nlIdx = this.stdoutBuffer.indexOf('\n');
    while (nlIdx !== -1) {
      const rawLine = this.stdoutBuffer.slice(0, nlIdx).replace(/\r$/, '');
      this.stdoutBuffer = this.stdoutBuffer.slice(nlIdx + 1);
      nlIdx = this.stdoutBuffer.indexOf('\n');

      if (!rawLine.startsWith(DESKTOP_PROTOCOL_PREFIX)) {
        continue;
      }

      const jsonText = rawLine.slice(DESKTOP_PROTOCOL_PREFIX.length);
      let frame: WorkerResponseFrame;
      try {
        frame = JSON.parse(jsonText) as WorkerResponseFrame;
      } catch {
        continue;
      }

      if (frame.ready) {
        this.readyResolve?.();
        this.readyResolve = null;
        this.readyReject = null;
        continue;
      }

      if (this.pending && frame.id === this.pending.id) {
        const req = this.pending;
        this.pending = null;
        clearTimeout(req.timer);
        if (frame.ok) {
          req.resolve(frame.data);
        } else {
          req.reject(new Error(frame.error || 'Masaüstü worker hatası.'));
        }
      }
    }
  }

  private async destroyWorker(reason: Error): Promise<void> {
    const child = this.child;
    const cleanup = this.cleanupFn;
    this.child = null;
    this.cleanupFn = null;
    this.readyPromise = null;
    this.stdoutBuffer = '';

    if (this.readyReject) {
      const rej = this.readyReject;
      this.readyResolve = null;
      this.readyReject = null;
      rej(reason);
    }

    if (this.pending) {
      const req = this.pending;
      this.pending = null;
      clearTimeout(req.timer);
      req.reject(reason);
    }

    if (child) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }

    if (cleanup) {
      await cleanup().catch(() => {});
    }
  }

  private async ensureWorker(): Promise<ChildProcess> {
    if (this.child && this.child.exitCode === null && !this.child.killed && this.readyPromise) {
      await this.readyPromise;
      return this.child;
    }

    const spawned = await this.spawnFactory();
    const child = spawned.child;
    this.child = child;
    this.cleanupFn = spawned.cleanup ?? null;
    this.stdoutBuffer = '';
    this.stderrBuffer = '';

    let startupTimer: NodeJS.Timeout | null = null;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = () => {
        if (startupTimer) clearTimeout(startupTimer);
        resolve();
      };
      this.readyReject = (err) => {
        if (startupTimer) clearTimeout(startupTimer);
        reject(err);
      };
      startupTimer = setTimeout(() => {
        void this.destroyWorker(new Error('Windows masaüstü worker başlatma zaman aşımına uğradı.'));
      }, this.startupTimeoutMs);
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      this.handleStdoutChunk(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (this.stderrBuffer.length < 8_000) {
        this.stderrBuffer += chunk.toString('utf8');
      }
    });

    child.stdin?.on('error', () => {
      // Ignore EPIPE when worker exits unexpectedly
    });

    child.on('error', (err) => {
      if (this.child === child) {
        void this.destroyWorker(err instanceof Error ? err : new Error(String(err)));
      }
    });

    child.on('close', (code) => {
      if (this.child === child) {
        const detail = this.stderrBuffer.trim();
        const msg = detail
          ? `Masaüstü worker kapandı (${code ?? 'null'}): ${detail.slice(0, 400)}`
          : `Masaüstü worker beklenmedik şekilde kapandı (kod: ${code ?? 'null'}).`;
        void this.destroyWorker(new Error(msg));
      }
    });

    await this.readyPromise;
    return child;
  }

  async call<T>(
    action: DesktopAction,
    params: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<T> {
    let runReject!: (err: Error) => void;
    let runResolve!: (val: T) => void;
    const resultPromise = new Promise<T>((resolve, reject) => {
      runResolve = resolve;
      runReject = reject;
    });

    this.queue = this.queue.then(async () => {
      try {
        const child = await this.ensureWorker();
        const id = crypto.randomUUID();
        const data = await new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => {
            void this.destroyWorker(
              new Error(`Windows masaüstü komutu (${action}) ${timeoutMs}ms içinde zaman aşımına uğradı.`),
            );
          }, timeoutMs);

          this.pending = { id, resolve, reject, timer };
          const payload = `${JSON.stringify({ id, action, params })}\n`;
          child.stdin?.write(payload, 'utf8');
        });
        runResolve(data as T);
      } catch (err) {
        runReject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return resultPromise;
  }

  async close(): Promise<void> {
    await this.destroyWorker(new Error('Masaüstü worker kapatıldı.'));
  }
}

const defaultWorker = new DesktopWorkerClient();

const BatchStepSchema = z.object({
  action: z.enum([
    'focus_window',
    'wait_for_window',
    'click_element',
    'type_text',
    'send_keys',
    'scroll',
    'sleep',
    'inspect_window',
  ]),
  params: z.record(z.unknown()).optional(),
});

export function createDesktopServer(worker = defaultWorker): McpServer {
  const server = new McpServer({
    name: 'by-assistant-desktop',
    version: '0.2.0',
  });

  server.tool(
    'list_windows',
    'Windows üzerinde açık görünür masaüstü pencerelerini (hwnd, processName, title, bounds) listeler (read).',
    {
      title_contains: z.string().optional().describe('Başlığa göre filtre (opsiyonel)'),
      process_name: z.string().optional().describe('Process adına göre filtre (opsiyonel)'),
    },
    async ({ title_contains, process_name }) => {
      try {
        return okResult(
          await worker.call('list_windows', {
            titleContains: title_contains,
            processName: process_name,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop list_windows hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'wait_for_window',
    'Belirtilen başlık veya process adına sahip pencere açılana kadar hızlıca bekler (read).',
    {
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      timeout_ms: z.number().int().min(500).max(30_000).default(8_000),
    },
    async ({ title_contains, process_name, timeout_ms }) => {
      try {
        return okResult(
          await worker.call(
            'wait_for_window',
            {
              titleContains: title_contains,
              processName: process_name,
              timeoutMs: timeout_ms,
            },
            timeout_ms + 5_000,
          ),
        );
      } catch (err) {
        return errorResult(`Desktop wait_for_window hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'inspect_window',
    'Belirtilen masaüstü penceresinin etkileşimli elemanlarını, odaklanan alanı ve metinlerini önbellekli UI Automation ile hızlıca okur (read).',
    {
      hwnd: z.number().int().optional().describe('list_windows çıktısındaki pencere hwnd numarası'),
      title_contains: z.string().optional().describe('Pencere başlığında geçecek ifade (örn: Skype)'),
      process_name: z.string().optional().describe('Uygulama process adı (örn: lync, Code, Postman)'),
      filter_text: z.string().optional().describe('Yalnızca bu metni içeren elemanları döndür'),
      max_depth: z.number().int().min(1).max(24).default(14),
      max_elements: z.number().int().min(10).max(300).default(120),
      max_visited: z.number().int().min(100).max(4000).default(1500),
    },
    async ({
      hwnd,
      title_contains,
      process_name,
      filter_text,
      max_depth,
      max_elements,
      max_visited,
    }) => {
      try {
        return okResult(
          await worker.call('inspect_window', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            filterText: filter_text,
            maxDepth: max_depth,
            maxElements: max_elements,
            maxVisited: max_visited,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop inspect_window hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'capture_screenshot',
    'Belirtilen pencerenin veya ana ekranın DPI uyumlu PNG ekran görüntüsünü kaydeder (read).',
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
          await worker.call('capture_screenshot', {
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
    'launch_app',
    'Masaüstü uygulaması, dosya veya URI (örn: notepad.exe, code, im:<sip:kisi@sirket.com>) başlatır ve isteğe bağlı penceresinin açılmasını bekler (write - onay gerektirir).',
    {
      target: z.string().describe('Program adı, tam yol, dosya veya URI'),
      args: z.string().optional().describe('Komut satırı argümanları'),
      working_dir: z.string().optional().describe('Çalışma dizini'),
      wait_for_title: z.string().optional().describe('Açılmasını beklenecek pencere başlığı'),
      wait_for_process: z.string().optional().describe('Açılmasını beklenecek process adı'),
      wait_timeout_ms: z.number().int().min(0).max(20_000).default(5_000),
    },
    async ({ target, args, working_dir, wait_for_title, wait_for_process, wait_timeout_ms }) => {
      try {
        return okResult(
          await worker.call(
            'launch_app',
            {
              target,
              args,
              workingDir: working_dir,
              waitForTitle: wait_for_title,
              waitForProcess: wait_for_process,
              waitTimeoutMs: wait_timeout_ms,
            },
            Math.max(15_000, wait_timeout_ms + 5_000),
          ),
        );
      } catch (err) {
        return errorResult(`Desktop launch_app hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'focus_window',
    'Belirtilen masaüstü penceresini Foreground Lock kilidini aşarak öne getirir ve aktifliğini doğrular (write - onay gerektirir).',
    {
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
    },
    async ({ hwnd, title_contains, process_name }) => {
      try {
        return okResult(
          await worker.call('focus_window', {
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
    'Hedef penceredeki bir butona/elemana (automationId, nameContains veya x,y koordinatı ile) tıklar; sağ/orta/çift tık ve pencere-göreceli koordinat destekler (write - onay gerektirir).',
    {
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      automation_id: z.string().optional().describe('inspect_window ile alınan automationId'),
      name_contains: z.string().optional().describe('Eleman adında geçecek metin (örn: Gönder, Send)'),
      control_type: z.string().optional().describe('Örn: Button, Edit, TabItem, ListItem'),
      match_index: z.number().int().min(0).default(0).describe('Birden fazla eşleşmede 0-tabanlı indeks'),
      x: z.number().int().optional().describe('Doğrudan X koordinatı'),
      y: z.number().int().optional().describe('Doğrudan Y koordinatı'),
      relative_to_window: z.boolean().default(false).describe('true ise x,y pencerenin sol-üst köşesine göredir'),
      button: z.enum(['left', 'right', 'middle']).default('left'),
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
      match_index,
      x,
      y,
      relative_to_window,
      button,
      double_click,
      force_mouse,
    }) => {
      try {
        return okResult(
          await worker.call('click_element', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            automationId: automation_id,
            nameContains: name_contains,
            controlType: control_type,
            matchIndex: match_index,
            x,
            y,
            relativeToWindow: relative_to_window,
            button,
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
    'Hedef pencereye (opsiyonel eleman veya x,y tıklayarak) Türkçe karakter uyumlu metin yazar; temizleme ve Enter gönderimi destekler (write - onay gerektirir).',
    {
      text: z.string().describe('Yazılacak metin'),
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      automation_id: z.string().optional().describe('Yazmadan önce odaklanılacak giriş kutusu automationId'),
      name_contains: z.string().optional().describe('Yazmadan önce odaklanılacak giriş kutusu adı'),
      control_type: z.string().optional().describe('Örn: Edit veya Document'),
      x: z.number().int().optional().describe('Yazmadan önce tıklanacak X koordinatı'),
      y: z.number().int().optional().describe('Yazmadan önce tıklanacak Y koordinatı'),
      relative_to_window: z.boolean().default(false),
      clear_first: z.boolean().default(false).describe('true ise yazmadan önce Ctrl+A ve Backspace yapar'),
      use_value_pattern: z.boolean().default(false).describe('Destekliyorsa pano yerine UIA ValuePattern.SetValue kullanır'),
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
      x,
      y,
      relative_to_window,
      clear_first,
      use_value_pattern,
      press_enter,
    }) => {
      try {
        return okResult(
          await worker.call('type_text', {
            text,
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            automationId: automation_id,
            nameContains: name_contains,
            controlType: control_type,
            x,
            y,
            relativeToWindow: relative_to_window,
            clearFirst: clear_first,
            useValuePattern: use_value_pattern,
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
    'Hedef pencereye okunabilir kısayol (Ctrl+S, Ctrl+Shift+P, Alt+F4, Enter, F5...) veya eski SendKeys dizisi ({ENTER}, ^a) gönderir (write - onay gerektirir).',
    {
      keys: z.string().describe('Kısayol veya SendKeys dizisi (örn: Ctrl+S, Ctrl+Shift+P, Enter, {ESC})'),
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
    },
    async ({ keys, hwnd, title_contains, process_name }) => {
      try {
        return okResult(
          await worker.call('send_keys', {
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

  server.tool(
    'scroll',
    'Hedef pencereyi veya ekran koordinatını yukarı/aşağı kaydırır (write - onay gerektirir).',
    {
      hwnd: z.number().int().optional(),
      title_contains: z.string().optional(),
      process_name: z.string().optional(),
      direction: z.enum(['up', 'down']).default('down'),
      clicks: z.number().int().min(1).max(30).default(5),
      x: z.number().int().optional(),
      y: z.number().int().optional(),
      relative_to_window: z.boolean().default(false),
    },
    async ({ hwnd, title_contains, process_name, direction, clicks, x, y, relative_to_window }) => {
      try {
        return okResult(
          await worker.call('scroll', {
            hwnd,
            titleContains: title_contains,
            processName: process_name,
            direction,
            clicks,
            x,
            y,
            relativeToWindow: relative_to_window,
          }),
        );
      } catch (err) {
        return errorResult(`Desktop scroll hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'batch_actions',
    'Birden fazla masaüstü aksiyonunu (focus_window, click_element, type_text, send_keys, scroll, sleep, wait_for_window, inspect_window) tek turda ardışık çalıştırır (write - onay gerektirir).',
    {
      actions: z.array(BatchStepSchema).min(1).max(15),
    },
    async ({ actions }) => {
      try {
        return okResult(await worker.call('batch_actions', { actions }, 60_000));
      } catch (err) {
        return errorResult(`Desktop batch_actions hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const worker = new DesktopWorkerClient();
  const server = createDesktopServer(worker);
  const transport = new StdioServerTransport();

  const cleanup = async () => {
    await worker.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.stdin.on('end', () => {
    void worker.close().catch(() => {});
  });

  await server.connect(transport);
}
