import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { errorResult, formatError, okResult } from '../common.js';
import { expandHome, resolveSafePath } from '../filesystem/index.js';

const MAX_OUTPUT_CHARS = 24_000;

export type ShellPreference = 'auto' | 'git-bash' | 'bash' | 'powershell' | 'cmd';

export interface ResolvedShellExecution {
  shellKind: string;
  shellPath: string;
  executable: string;
  args: string[];
  useShellOption: boolean;
  extraPathDirs?: string[];
  isGitBash?: boolean;
}

const DANGEROUS_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$)/i, reason: 'Kök dizini silme (rm -rf /)' },
  { pattern: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(\s|$)/i, reason: 'Kök dizini silme (rm -fr /)' },
  { pattern: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'Disk biçimlendirme (mkfs)' },
  { pattern: /\bdd\s+if=.*of=\/dev\//i, reason: 'Ham disk yazma (dd of=/dev/...)' },
  { pattern: /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb tespit edildi' },
  { pattern: /\bshutdown\b|\breboot\b|\bhalt\b/i, reason: 'Sistem kapatma/yeniden başlatma komutu' },
];

export function checkCommandSafety(command: string): { ok: true } | { ok: false; reason: string } {
  const trimmed = command.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Komut boş olamaz.' };
  }
  for (const rule of DANGEROUS_COMMAND_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { ok: false, reason: `Güvenlik nedeniyle engellendi: ${rule.reason}` };
    }
  }
  return { ok: true };
}

export function detectGitBashPath(
  env: NodeJS.ProcessEnv = process.env,
  existsSyncFn: (p: string) => boolean = fsSync.existsSync,
): string | null {
  const custom = (env.TERMINAL_SHELL_PATH ?? '').trim();
  if (custom && existsSyncFn(custom)) {
    return custom;
  }

  const candidates: string[] = [];
  if (env.ProgramFiles) {
    candidates.push(path.win32.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'));
    candidates.push(path.win32.join(env.ProgramFiles, 'Git', 'usr', 'bin', 'bash.exe'));
  }
  if (env['ProgramFiles(x86)']) {
    candidates.push(path.win32.join(env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'));
  }
  if (env.LOCALAPPDATA) {
    candidates.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'));
  }
  candidates.push(
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  );

  for (const candidate of Array.from(new Set(candidates))) {
    if (existsSyncFn(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function deriveGitBashPathDirs(bashPath: string): string[] {
  const winStyle = bashPath.includes('\\') || /^[a-zA-Z]:/.test(bashPath);
  const p = winStyle ? path.win32 : path;
  const binDir = p.dirname(bashPath);
  // bash.exe may live in <GitRoot>\bin or <GitRoot>\usr\bin
  const parentDir = p.dirname(binDir);
  const gitRoot =
    p.basename(binDir).toLowerCase() === 'bin' && p.basename(parentDir).toLowerCase() === 'usr'
      ? p.dirname(parentDir)
      : parentDir;

  return Array.from(
    new Set([
      p.join(gitRoot, 'mingw64', 'bin'),
      p.join(gitRoot, 'usr', 'bin'),
      p.join(gitRoot, 'bin'),
      p.join(gitRoot, 'cmd'),
    ]),
  );
}

export function buildGitBashEnv(
  baseEnv: NodeJS.ProcessEnv,
  bashPath: string,
  extraPathDirs?: string[],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, CHERE_INVOKING: '1' };
  const dirs = extraPathDirs && extraPathDirs.length > 0 ? extraPathDirs : deriveGitBashPathDirs(bashPath);
  const isWin = bashPath.includes('\\') || /^[a-zA-Z]:/.test(bashPath) || process.platform === 'win32';
  const sep = isWin ? ';' : ':';
  const currentPath = env.PATH ?? env.Path ?? '';
  const merged = [...dirs, currentPath].filter(Boolean).join(sep);
  env.PATH = merged;
  if (isWin) {
    env.Path = merged;
  }
  return env;
}

function normalizeShellPreference(raw?: string): ShellPreference {
  const val = (raw ?? '').trim().toLowerCase();
  if (val === 'git-bash' || val === 'gitbash') return 'git-bash';
  if (val === 'bash') return 'bash';
  if (val === 'powershell' || val === 'pwsh') return 'powershell';
  if (val === 'cmd') return 'cmd';
  return 'auto';
}

export function resolveShellExecution(params: {
  command: string;
  shell?: ShellPreference;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSyncFn?: (p: string) => boolean;
}): ResolvedShellExecution {
  const platform = params.platform ?? process.platform;
  const env = params.env ?? process.env;
  const existsSyncFn = params.existsSyncFn ?? fsSync.existsSync;
  const pref = params.shell ?? normalizeShellPreference(env.TERMINAL_SHELL);
  const customPath = (env.TERMINAL_SHELL_PATH ?? '').trim();

  if (customPath && (pref === 'auto' || pref === 'git-bash' || pref === 'bash')) {
    const base = path.win32.basename(customPath).toLowerCase();
    if (base === 'bash.exe' || base === 'bash' || base === 'sh' || base === 'sh.exe') {
      const isGitBash = platform === 'win32' || /\\git\\/i.test(customPath) || /\/git\//i.test(customPath);
      return {
        shellKind: isGitBash ? 'git-bash' : 'bash',
        shellPath: customPath,
        executable: customPath,
        args: ['-c', params.command],
        useShellOption: false,
        extraPathDirs: isGitBash ? deriveGitBashPathDirs(customPath) : undefined,
        isGitBash,
      };
    }
  }

  if (platform === 'win32') {
    if (pref === 'powershell') {
      return {
        shellKind: 'powershell',
        shellPath: 'powershell.exe',
        executable: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', params.command],
        useShellOption: false,
      };
    }

    if (pref === 'cmd') {
      const comspec = (env.ComSpec ?? '').trim() || 'cmd.exe';
      return {
        shellKind: 'cmd',
        shellPath: comspec,
        executable: comspec,
        args: ['/d', '/s', '/c', params.command],
        useShellOption: false,
      };
    }

    const gitBash = detectGitBashPath(env, existsSyncFn);
    if (pref === 'git-bash' || pref === 'bash') {
      if (!gitBash) {
        throw new Error(
          'Git Bash (bash.exe) bulunamadı. Lütfen .env içinde TERMINAL_SHELL_PATH="C:\\Program Files\\Git\\bin\\bash.exe" tanımlayın.',
        );
      }
      return {
        shellKind: 'git-bash',
        shellPath: gitBash,
        executable: gitBash,
        args: ['-c', params.command],
        useShellOption: false,
        extraPathDirs: deriveGitBashPathDirs(gitBash),
        isGitBash: true,
      };
    }

    // auto on win32: prefer Git Bash if detected, otherwise fallback to cmd.exe
    if (gitBash) {
      return {
        shellKind: 'git-bash',
        shellPath: gitBash,
        executable: gitBash,
        args: ['-c', params.command],
        useShellOption: false,
        extraPathDirs: deriveGitBashPathDirs(gitBash),
        isGitBash: true,
      };
    }

    const comspec = (env.ComSpec ?? '').trim() || 'cmd.exe';
    return {
      shellKind: 'cmd',
      shellPath: comspec,
      executable: comspec,
      args: ['/d', '/s', '/c', params.command],
      useShellOption: false,
    };
  }

  // POSIX (macOS / Linux)
  if (pref === 'git-bash' || pref === 'bash') {
    return {
      shellKind: pref,
      shellPath: 'bash',
      executable: 'bash',
      args: ['-c', params.command],
      useShellOption: false,
    };
  }

  if (pref === 'powershell') {
    return {
      shellKind: 'powershell',
      shellPath: 'pwsh',
      executable: 'pwsh',
      args: ['-NoProfile', '-NonInteractive', '-Command', params.command],
      useShellOption: false,
    };
  }

  const defaultShell = (env.SHELL ?? '').trim() || '/bin/sh';
  return {
    shellKind: path.basename(defaultShell),
    shellPath: defaultShell,
    executable: params.command,
    args: [],
    useShellOption: true,
  };
}

function truncateText(text: string, maxChars = MAX_OUTPUT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, maxChars)}\n\n... [Çıktı ${maxChars} karakter sınırında kırpıldı]`,
    truncated: true,
  };
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  shellPref?: ShellPreference,
): Promise<{
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  shellKind: string;
  shellPath: string;
}> {
  const resolved = resolveShellExecution({ command, shell: shellPref });

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let env: NodeJS.ProcessEnv = { ...process.env };
    if (resolved.isGitBash) {
      env = buildGitBashEnv(env, resolved.shellPath, resolved.extraPathDirs);
    }
    if (process.env.ALLOW_INSECURE_TLS === 'true') {
      env.GIT_SSL_NO_VERIFY = 'true';
    }
    const caPath = (process.env.CUSTOM_CA_CERT_PATH ?? '').trim();
    if (caPath) {
      env.GIT_SSL_CAINFO = caPath;
      env.NODE_EXTRA_CA_CERTS = caPath;
    }

    const child = resolved.useShellOption
      ? spawn(resolved.executable, {
          cwd,
          env,
          shell: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(resolved.executable, resolved.args, {
          cwd,
          env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2000).unref();
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_CHARS * 2) {
        stdout += chunk.toString('utf8');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS * 2) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        timedOut,
        stdout: stdout.trimEnd(),
        stderr: stderr.trimEnd(),
        durationMs: Date.now() - startedAt,
        shellKind: resolved.shellKind,
        shellPath: resolved.shellPath,
      });
    });
  });
}

async function resolveWorkingDir(cwd?: string): Promise<string> {
  const defaultDir = (process.env.GIT_DEFAULT_CLONE_DIR ?? '').trim();
  const target = cwd?.trim()
    ? cwd.trim()
    : defaultDir
      ? expandHome(defaultDir)
      : process.cwd();

  const resolved = resolveSafePath(target);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Çalışma dizini bulunamadı veya bir klasör değil: ${resolved}`);
  }
  return resolved;
}

export function createTerminalServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-terminal',
    version: '0.1.0',
  });

  server.tool(
    'get_environment_info',
    'Lokal işletim sistemi, aktif shell (Git Bash/PowerShell/CMD/zsh/bash), çalışma dizini ve kurulu CLI araçlarını döner (read).',
    {},
    async () => {
      try {
        const defaultExec = resolveShellExecution({ command: 'echo ok' });
        const gitBashDetectedPath = detectGitBashPath();
        const probeCmd =
          defaultExec.shellKind === 'cmd'
            ? 'where git node npm python java mvn docker kubectl curl go 2>nul'
            : defaultExec.shellKind === 'powershell'
              ? 'foreach ($c in @("git","node","npm","python","java","mvn","gradle","docker","kubectl","curl","go")) { $p = Get-Command $c -ErrorAction SilentlyContinue; if ($p) { "$c`:$($p.Source)" } }'
              : 'for cmd in git node npm python3 java mvn gradle docker kubectl curl go; do if command -v $cmd >/dev/null 2>&1; then echo "$cmd:$(command -v $cmd)"; fi; done';

        const res = await runShellCommand(probeCmd, process.cwd(), 5_000).catch(() => null);
        const tools = (res?.stdout ?? '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        return okResult({
          platform: process.platform,
          arch: process.arch,
          configuredShell: normalizeShellPreference(process.env.TERMINAL_SHELL),
          resolvedShell: defaultExec.shellKind,
          resolvedShellPath: defaultExec.shellPath,
          gitBashDetectedPath: gitBashDetectedPath ?? undefined,
          homeDir: os.homedir(),
          cwd: process.cwd(),
          defaultCloneDir: (process.env.GIT_DEFAULT_CLONE_DIR ?? '').trim() || undefined,
          terminalEnabled: process.env.TERMINAL_ENABLED !== 'false',
          availableCliTools: tools,
        });
      } catch (err) {
        return errorResult(`Ortam bilgisi okuma hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'run_command',
    'Lokal terminalde (Git Bash, Bash, PowerShell, CMD veya varsayılan shell) bir komut çalıştırır ve stdout/stderr/exitCode döner (write - onay gerektirir).',
    {
      command: z
        .string()
        .describe('Çalıştırılacak terminal komutu (örn: npm test, mvn test, kubectl get pods)'),
      cwd: z
        .string()
        .optional()
        .describe('Komutun çalıştırılacağı dizin (boşsa GIT_DEFAULT_CLONE_DIR veya mevcut dizin)'),
      shell: z
        .enum(['auto', 'git-bash', 'bash', 'powershell', 'cmd'])
        .optional()
        .describe('Kullanılacak shell (boşsa .env TERMINAL_SHELL veya auto: Windows üzerinde Git Bash öncelikli)'),
      timeout_seconds: z
        .number()
        .int()
        .min(1)
        .max(300)
        .optional()
        .describe('Maksimum çalışma süresi (saniye, 1-300; varsayılan 60)'),
    },
    async ({ command, cwd, shell, timeout_seconds }) => {
      try {
        if (process.env.TERMINAL_ENABLED === 'false') {
          return errorResult(
            'Terminal aracı .env içinde TERMINAL_ENABLED=false olarak devre dışı bırakılmış.',
          );
        }

        const safety = checkCommandSafety(command);
        if (!safety.ok) {
          return errorResult(safety.reason);
        }

        const safeCwd = await resolveWorkingDir(cwd);
        const envDefaultTimeout = Number(process.env.TERMINAL_DEFAULT_TIMEOUT_SEC ?? '60');
        const effectiveTimeoutSec =
          timeout_seconds ??
          (Number.isFinite(envDefaultTimeout) && envDefaultTimeout > 0
            ? Math.min(300, Math.max(1, envDefaultTimeout))
            : 60);

        const execRes = await runShellCommand(
          command.trim(),
          safeCwd,
          effectiveTimeoutSec * 1000,
          shell,
        );

        const out = truncateText(execRes.stdout);
        const err = truncateText(execRes.stderr);

        const payload = {
          ok: !execRes.timedOut && execRes.exitCode === 0,
          command: command.trim(),
          cwd: safeCwd,
          shellKind: execRes.shellKind,
          shellPath: execRes.shellPath,
          exitCode: execRes.exitCode,
          signal: execRes.signal,
          timedOut: execRes.timedOut,
          durationMs: execRes.durationMs,
          stdout: out.text,
          stderr: err.text,
          truncated: out.truncated || err.truncated,
        };

        if (execRes.timedOut) {
          return errorResult(
            `Komut ${effectiveTimeoutSec}s zaman aşımına uğradı.\n${JSON.stringify(payload, null, 2)}`,
          );
        }

        return okResult(payload);
      } catch (err) {
        return errorResult(`Terminal komut hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createTerminalServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
