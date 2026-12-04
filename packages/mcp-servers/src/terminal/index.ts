import { spawn } from 'node:child_process';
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
): Promise<{
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
}> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (process.env.ALLOW_INSECURE_TLS === 'true') {
      env.GIT_SSL_NO_VERIFY = 'true';
    }
    const caPath = (process.env.CUSTOM_CA_CERT_PATH ?? '').trim();
    if (caPath) {
      env.GIT_SSL_CAINFO = caPath;
      env.NODE_EXTRA_CA_CERTS = caPath;
    }

    const child = spawn(command, {
      cwd,
      env,
      shell: true,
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
    'Lokal işletim sistemi, kabuk, çalışma dizini ve kurulu geliştirme araçları hakkında temel bilgi döner (read).',
    {},
    async () => {
      try {
        const probeCmd =
          process.platform === 'win32'
            ? 'where git node npm python java mvn docker kubectl curl go 2>nul'
            : 'for cmd in git node npm python3 java mvn gradle docker kubectl curl go; do if command -v $cmd >/dev/null 2>&1; then echo "$cmd:$(command -v $cmd)"; fi; done';
        const res = await runShellCommand(probeCmd, process.cwd(), 5_000).catch(() => null);
        const tools = (res?.stdout ?? '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        return okResult({
          platform: process.platform,
          arch: process.arch,
          shell: process.env.SHELL ?? process.env.ComSpec ?? 'default',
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
    'Lokal terminalde (shell) bir komut çalıştırır ve stdout/stderr/exitCode döner (write - onay gerektirir).',
    {
      command: z
        .string()
        .describe('Çalıştırılacak terminal komutu (örn: npm test, mvn test, kubectl get pods)'),
      cwd: z
        .string()
        .optional()
        .describe('Komutun çalıştırılacağı dizin (boşsa GIT_DEFAULT_CLONE_DIR veya mevcut dizin)'),
      timeout_seconds: z
        .number()
        .int()
        .min(1)
        .max(300)
        .optional()
        .describe('Maksimum çalışma süresi (saniye, 1-300; varsayılan 60)'),
    },
    async ({ command, cwd, timeout_seconds }) => {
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
        );

        const out = truncateText(execRes.stdout);
        const err = truncateText(execRes.stderr);

        const payload = {
          ok: !execRes.timedOut && execRes.exitCode === 0,
          command: command.trim(),
          cwd: safeCwd,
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
