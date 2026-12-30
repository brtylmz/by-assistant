import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  CredentialBackendId,
  CredentialFieldStatus,
  CredentialGroupId,
  CredentialGroupInfo,
  CredentialsOverview,
  CredentialSource,
} from '@by-assistant/shared';
import { WORKSPACE_ROOT } from '../env.js';

export interface CredentialGroupMeta {
  id: CredentialGroupId;
  label: string;
  description: string;
  mcpServerId: string | null;
  urlEnvVars: string[];
  urlEnvHint?: string;
}

export interface CredentialFieldMeta {
  key: string;
  group: CredentialGroupId;
  label: string;
  description: string;
  sensitive: boolean;
  mcpServerId: string | null;
}

export const CREDENTIAL_GROUPS: readonly CredentialGroupMeta[] = [
  {
    id: 'litellm',
    label: 'LiteLLM (LLM Gateway)',
    description: 'Şirket LLM ağ geçidi API anahtarı. URL .env içinde kalır.',
    mcpServerId: null,
    urlEnvVars: ['LITELLM_BASE_URL'],
    urlEnvHint: 'LITELLM_BASE_URL',
  },
  {
    id: 'jira',
    label: 'On-Prem Jira',
    description: 'PAT token veya Basic Auth kullanıcı adı / şifresi.',
    mcpServerId: 'jira',
    urlEnvVars: ['JIRA_BASE_URL'],
    urlEnvHint: 'JIRA_BASE_URL',
  },
  {
    id: 'confluence',
    label: 'On-Prem Confluence',
    description: 'PAT token veya Basic Auth kullanıcı adı / şifresi.',
    mcpServerId: 'confluence',
    urlEnvVars: ['CONFLUENCE_BASE_URL'],
    urlEnvHint: 'CONFLUENCE_BASE_URL',
  },
  {
    id: 'gitlab',
    label: 'On-Prem GitLab & Git',
    description: 'GitLab Personal Access Token.',
    mcpServerId: 'gitlab',
    urlEnvVars: ['GITLAB_BASE_URL'],
    urlEnvHint: 'GITLAB_BASE_URL',
  },
  {
    id: 'concourse',
    label: 'On-Prem Concourse CI/CD',
    description: 'Bearer token veya kullanıcı adı / şifre (~/.flyrc kullanmıyorsanız).',
    mcpServerId: 'concourse',
    urlEnvVars: ['CONCOURSE_BASE_URL', 'CONCOURSE_INSTANCES'],
    urlEnvHint: 'CONCOURSE_BASE_URL / CONCOURSE_INSTANCES',
  },
  {
    id: 'opensearch',
    label: 'On-Prem OpenSearch',
    description: 'Basic Auth kullanıcı adı / şifre veya API Key.',
    mcpServerId: 'opensearch',
    urlEnvVars: ['OPENSEARCH_BASE_URL', 'OPENSEARCH_CLUSTERS'],
    urlEnvHint: 'OPENSEARCH_BASE_URL / OPENSEARCH_CLUSTERS',
  },
  {
    id: 'influxdb',
    label: 'On-Prem InfluxDB v1',
    description: 'Salt okunur InfluxDB kullanıcı adı ve şifresi.',
    mcpServerId: 'influxdb',
    urlEnvVars: ['INFLUXDB_BASE_URL', 'INFLUXDB_INSTANCES'],
    urlEnvHint: 'INFLUXDB_BASE_URL / INFLUXDB_INSTANCES',
  },
  {
    id: 'outlook',
    label: 'On-Prem Outlook',
    description: 'To filtresi için açık e-posta adresiniz (şifre gerekmez).',
    mcpServerId: 'outlook',
    urlEnvVars: [],
  },
];

export const CREDENTIAL_FIELDS: readonly CredentialFieldMeta[] = [
  {
    key: 'LITELLM_API_KEY',
    group: 'litellm',
    label: 'API Key',
    description: 'LiteLLM Bearer API anahtarı',
    sensitive: true,
    mcpServerId: null,
  },
  {
    key: 'JIRA_API_TOKEN',
    group: 'jira',
    label: 'PAT / API Token',
    description: 'Personal Access Token (önerilen)',
    sensitive: true,
    mcpServerId: 'jira',
  },
  {
    key: 'JIRA_USERNAME',
    group: 'jira',
    label: 'Kullanıcı Adı',
    description: 'Basic Auth kullanıyorsanız',
    sensitive: false,
    mcpServerId: 'jira',
  },
  {
    key: 'JIRA_PASSWORD',
    group: 'jira',
    label: 'Şifre',
    description: 'Basic Auth kullanıcı şifresi',
    sensitive: true,
    mcpServerId: 'jira',
  },
  {
    key: 'CONFLUENCE_API_TOKEN',
    group: 'confluence',
    label: 'PAT / API Token',
    description: 'Personal Access Token (önerilen)',
    sensitive: true,
    mcpServerId: 'confluence',
  },
  {
    key: 'CONFLUENCE_USERNAME',
    group: 'confluence',
    label: 'Kullanıcı Adı',
    description: 'Basic Auth kullanıyorsanız',
    sensitive: false,
    mcpServerId: 'confluence',
  },
  {
    key: 'CONFLUENCE_PASSWORD',
    group: 'confluence',
    label: 'Şifre',
    description: 'Basic Auth kullanıcı şifresi',
    sensitive: true,
    mcpServerId: 'confluence',
  },
  {
    key: 'GITLAB_TOKEN',
    group: 'gitlab',
    label: 'Personal Access Token',
    description: 'GitLab API ve HTTPS clone token',
    sensitive: true,
    mcpServerId: 'gitlab',
  },
  {
    key: 'CONCOURSE_TOKEN',
    group: 'concourse',
    label: 'Bearer Token',
    description: 'Doğrudan erişim tokenı',
    sensitive: true,
    mcpServerId: 'concourse',
  },
  {
    key: 'CONCOURSE_USERNAME',
    group: 'concourse',
    label: 'Kullanıcı Adı',
    description: 'Password grant kullanıcı adı',
    sensitive: false,
    mcpServerId: 'concourse',
  },
  {
    key: 'CONCOURSE_PASSWORD',
    group: 'concourse',
    label: 'Şifre',
    description: 'Password grant şifresi',
    sensitive: true,
    mcpServerId: 'concourse',
  },
  {
    key: 'OPENSEARCH_USERNAME',
    group: 'opensearch',
    label: 'Kullanıcı Adı',
    description: 'OpenSearch Basic Auth kullanıcı adı',
    sensitive: false,
    mcpServerId: 'opensearch',
  },
  {
    key: 'OPENSEARCH_PASSWORD',
    group: 'opensearch',
    label: 'Şifre',
    description: 'OpenSearch Basic Auth şifresi',
    sensitive: true,
    mcpServerId: 'opensearch',
  },
  {
    key: 'OPENSEARCH_API_KEY',
    group: 'opensearch',
    label: 'API Key',
    description: 'Opsiyonel OpenSearch API anahtarı',
    sensitive: true,
    mcpServerId: 'opensearch',
  },
  {
    key: 'INFLUXDB_USERNAME',
    group: 'influxdb',
    label: 'Kullanıcı Adı',
    description: 'InfluxDB v1 kullanıcı adı',
    sensitive: false,
    mcpServerId: 'influxdb',
  },
  {
    key: 'INFLUXDB_PASSWORD',
    group: 'influxdb',
    label: 'Şifre',
    description: 'InfluxDB v1 şifresi',
    sensitive: true,
    mcpServerId: 'influxdb',
  },
  {
    key: 'OUTLOOK_USER_EMAIL',
    group: 'outlook',
    label: 'E-posta Adresi',
    description: 'Doğrudan bana gelen mailleri (To) eşleştirmek için',
    sensitive: false,
    mcpServerId: 'outlook',
  },
];

export const CREDENTIAL_FIELD_BY_KEY: ReadonlyMap<string, CredentialFieldMeta> = new Map(
  CREDENTIAL_FIELDS.map((f) => [f.key, f]),
);

export const ALL_CREDENTIAL_KEYS: readonly string[] = CREDENTIAL_FIELDS.map((f) => f.key);

/**
 * Maps each managed credential env key to its owning MCP server ID (or null for server-only keys
 * like LITELLM_API_KEY), used to isolate credentials across MCP child processes and Copilot CLI.
 */
export const CREDENTIAL_SERVER_OWNER: ReadonlyMap<string, string | null> = new Map(
  CREDENTIAL_FIELDS.map((f) => [f.key, f.mcpServerId]),
);

const CREDENTIAL_TARGET_PREFIX = 'by-assistant:';
const MACOS_KEYCHAIN_SERVICE = 'by-assistant';
const WINDOWS_CRED_MAX_BYTES = 2_560;
const MASKED_PREVIEW = '••••••••';

export interface CredentialBackend {
  readonly backendId: CredentialBackendId;
  readonly backendLabel: string;
  readonly isNativeOsStore: boolean;
  loadAll(keys: readonly string[]): Promise<Record<string, string>>;
  setMany(entries: Record<string, string>): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<void>;
}

export type ProcessRunner = (
  command: string,
  args: string[],
  stdinText: string,
) => Promise<{ stdout: string; stderr: string; code: number }>;

function defaultProcessRunner(
  command: string,
  args: string[],
  stdinText: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_000) stderr += chunk.toString('utf8');
    });
    child.stdin?.on('error', () => {
      // Ignore EPIPE when child exits early
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ stdout, stderr, code: code ?? 1 });
    });
    child.stdin?.end(stdinText, 'utf8');
  });
}

/**
 * PowerShell 5.1+ compatible script invoking Win32 advapi32.dll Generic Credentials API
 * (CredWriteW / CredReadW / CredDeleteW / CredFree). All secret payloads arrive via UTF-8 stdin.
 */
export function buildWindowsCredentialScript(): string {
  return `
$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8([string]$text) {
  $bytes = $utf8NoBom.GetBytes($text)
  $stdout = [Console]::OpenStandardOutput()
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ByAssistantCredMan {
  private const uint CRED_TYPE_GENERIC = 1;
  private const uint CRED_PERSIST_LOCAL_MACHINE = 2;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWriteW([In] ref CREDENTIAL userCredential, [In] uint flags);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredReadW(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDeleteW(string target, uint type, uint flags);

  [DllImport("advapi32.dll", SetLastError = true)]
  private static extern void CredFree([In] IntPtr cred);

  public static void Write(string target, string userName, string secret) {
    byte[] blob = Encoding.Unicode.GetBytes(secret ?? "");
    if (blob.Length > 2560) {
      throw new InvalidOperationException("Windows Credential Manager 2560 byte sinirini asti: " + target);
    }
    IntPtr blobPtr = IntPtr.Zero;
    try {
      if (blob.Length > 0) {
        blobPtr = Marshal.AllocCoTaskMem(blob.Length);
        Marshal.Copy(blob, 0, blobPtr, blob.Length);
      }
      CREDENTIAL cred = new CREDENTIAL();
      cred.Type = CRED_TYPE_GENERIC;
      cred.TargetName = target;
      cred.CredentialBlobSize = (uint)blob.Length;
      cred.CredentialBlob = blobPtr;
      cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
      cred.UserName = userName;
      if (!CredWriteW(ref cred, 0)) {
        throw new InvalidOperationException("CredWriteW hatasi (" + Marshal.GetLastWin32Error() + "): " + target);
      }
    } finally {
      if (blobPtr != IntPtr.Zero) {
        Marshal.FreeCoTaskMem(blobPtr);
      }
    }
  }

  public static string Read(string target) {
    IntPtr credPtr = IntPtr.Zero;
    if (!CredReadW(target, CRED_TYPE_GENERIC, 0, out credPtr)) {
      return null;
    }
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) {
        return "";
      }
      byte[] blob = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);
      return Encoding.Unicode.GetString(blob);
    } finally {
      CredFree(credPtr);
    }
  }

  public static bool Delete(string target) {
    return CredDeleteW(target, CRED_TYPE_GENERIC, 0);
  }
}
"@

$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8NoBom)
$raw = $reader.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($raw)) {
  Write-Utf8 "{}"
  exit 0
}
$req = $raw | ConvertFrom-Json
$prefix = '${CREDENTIAL_TARGET_PREFIX}'

if ($req.op -eq 'getMany') {
  $result = @{}
  foreach ($k in $req.keys) {
    $val = [ByAssistantCredMan]::Read($prefix + $k)
    if ($null -ne $val -and $val.Length -gt 0) {
      $result[$k] = $val
    }
  }
  $json = ConvertTo-Json -InputObject $result -Compress
  Write-Utf8 $json
} elseif ($req.op -eq 'setMany') {
  $count = 0
  foreach ($prop in $req.entries.PSObject.Properties) {
    [ByAssistantCredMan]::Write($prefix + $prop.Name, $prop.Name, [string]$prop.Value)
    $count++
  }
  $json = ConvertTo-Json -InputObject @{ ok = $true; count = $count } -Compress
  Write-Utf8 $json
} elseif ($req.op -eq 'deleteMany') {
  $count = 0
  foreach ($k in $req.keys) {
    if ([ByAssistantCredMan]::Delete($prefix + $k)) {
      $count++
    }
  }
  $json = ConvertTo-Json -InputObject @{ ok = $true; count = $count } -Compress
  Write-Utf8 $json
} else {
  throw "Bilinmeyen islem: $($req.op)"
}
`.trim();
}

let cachedEncodedWinScript: string | null = null;
function getEncodedWindowsCredentialScript(): string {
  if (!cachedEncodedWinScript) {
    cachedEncodedWinScript = Buffer.from(buildWindowsCredentialScript(), 'utf16le').toString(
      'base64',
    );
  }
  return cachedEncodedWinScript;
}

export class WindowsCredentialManagerBackend implements CredentialBackend {
  readonly backendId: CredentialBackendId = 'windows_credential_manager';
  readonly backendLabel = 'Windows Credential Manager';
  readonly isNativeOsStore = true;
  private readonly runner: ProcessRunner;

  constructor(runner: ProcessRunner = defaultProcessRunner) {
    this.runner = runner;
  }

  private async runOp<T>(payload: Record<string, unknown>): Promise<T> {
    const res = await this.runner(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        getEncodedWindowsCredentialScript(),
      ],
      JSON.stringify(payload),
    );
    if (res.code !== 0) {
      const detail = res.stderr.trim() || res.stdout.trim() || `çıkış kodu ${res.code}`;
      throw new Error(`Windows Credential Manager hatası: ${detail}`);
    }
    const text = res.stdout.trim();
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  }

  async loadAll(keys: readonly string[]): Promise<Record<string, string>> {
    if (keys.length === 0) return {};
    const out = await this.runOp<Record<string, string>>({ op: 'getMany', keys });
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(out ?? {})) {
      if (typeof v === 'string' && v.length > 0) {
        cleaned[k] = v;
      }
    }
    return cleaned;
  }

  async setMany(entries: Record<string, string>): Promise<void> {
    const pairs = Object.entries(entries);
    if (pairs.length === 0) return;
    for (const [k, v] of pairs) {
      const utf16Bytes = Buffer.byteLength(v, 'utf16le');
      if (utf16Bytes > WINDOWS_CRED_MAX_BYTES) {
        throw new Error(
          `${k} değeri Windows Credential Manager 2560 byte sınırını aşıyor (${utf16Bytes} byte).`,
        );
      }
    }
    await this.runOp({ op: 'setMany', entries });
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.runOp({ op: 'deleteMany', keys });
  }
}

export class MacOsKeychainBackend implements CredentialBackend {
  readonly backendId: CredentialBackendId = 'macos_keychain';
  readonly backendLabel = 'macOS Keychain';
  readonly isNativeOsStore = true;
  private readonly runner: ProcessRunner;

  constructor(runner: ProcessRunner = defaultProcessRunner) {
    this.runner = runner;
  }

  async loadAll(keys: readonly string[]): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const key of keys) {
      const res = await this.runner(
        'security',
        ['find-generic-password', '-s', MACOS_KEYCHAIN_SERVICE, '-a', key, '-w'],
        '',
      );
      if (res.code === 0) {
        const val = res.stdout.replace(/\r?\n$/, '');
        if (val.length > 0) {
          result[key] = val;
        }
      }
    }
    return result;
  }

  async setMany(entries: Record<string, string>): Promise<void> {
    for (const [key, value] of Object.entries(entries)) {
      const res = await this.runner(
        'security',
        ['add-generic-password', '-U', '-s', MACOS_KEYCHAIN_SERVICE, '-a', key, '-w', value],
        '',
      );
      if (res.code !== 0) {
        throw new Error(
          `macOS Keychain yazma hatası (${key}): ${res.stderr.trim() || `çıkış kodu ${res.code}`}`,
        );
      }
    }
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      await this.runner(
        'security',
        ['delete-generic-password', '-s', MACOS_KEYCHAIN_SERVICE, '-a', key],
        '',
      );
    }
  }
}

interface EncryptedVaultFile {
  version: 1;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export class EncryptedFileCredentialBackend implements CredentialBackend {
  readonly backendId: CredentialBackendId = 'encrypted_file';
  readonly backendLabel = 'Şifreli Yerel Kasa (AES-256-GCM)';
  readonly isNativeOsStore = false;
  private readonly filePath: string;
  private readonly secretMaterial: string;

  constructor(dataDir = path.join(WORKSPACE_ROOT, 'data')) {
    this.filePath = path.join(dataDir, '.credentials.enc');
    const user = (() => {
      try {
        return os.userInfo().username;
      } catch {
        return process.env.USER ?? process.env.USERNAME ?? 'default';
      }
    })();
    this.secretMaterial = `by-assistant-v1\0${os.hostname()}\0${user}\0${path.resolve(dataDir)}`;
  }

  private deriveKey(salt: Buffer): Buffer {
    return crypto.scryptSync(this.secretMaterial, salt, 32);
  }

  async loadAll(keys: readonly string[]): Promise<Record<string, string>> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch {
      return {};
    }
    const parsed = JSON.parse(raw) as EncryptedVaultFile;
    if (parsed.version !== 1 || !parsed.salt || !parsed.iv || !parsed.tag || !parsed.ciphertext) {
      return {};
    }
    const salt = Buffer.from(parsed.salt, 'base64');
    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const ciphertext = Buffer.from(parsed.ciphertext, 'base64');
    const key = this.deriveKey(salt);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const map = JSON.parse(decrypted) as Record<string, string>;

    const keySet = new Set(keys);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(map)) {
      if (keySet.has(k) && typeof v === 'string' && v.length > 0) {
        out[k] = v;
      }
    }
    return out;
  }

  private async writeMap(map: Record<string, string>): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = this.deriveKey(salt);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(map), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    const payload: EncryptedVaultFile = {
      version: 1,
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
    const tmpPath = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmpPath, this.filePath);
  }

  async setMany(entries: Record<string, string>): Promise<void> {
    const existing: Record<string, string> = await this.loadAll(ALL_CREDENTIAL_KEYS).catch(
      () => ({}),
    );
    const next: Record<string, string> = { ...existing, ...entries };
    await this.writeMap(next);
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    const existing: Record<string, string> = await this.loadAll(ALL_CREDENTIAL_KEYS).catch(
      () => ({}),
    );
    let changed = false;
    for (const key of keys) {
      if (key in existing) {
        delete existing[key];
        changed = true;
      }
    }
    if (changed) {
      await this.writeMap(existing);
    }
  }
}

export function createDefaultCredentialBackend(dataDir?: string): CredentialBackend {
  if (process.platform === 'win32') {
    return new WindowsCredentialManagerBackend();
  }
  if (process.platform === 'darwin') {
    return new MacOsKeychainBackend();
  }
  return new EncryptedFileCredentialBackend(dataDir);
}

function unquoteEnvValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseEnvFileValues(envText: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of envText.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(rawLine);
    if (!match) continue;
    const key = match[1];
    const value = unquoteEnvValue(match[2]);
    if (value.length > 0) {
      values[key] = value;
    }
  }
  return values;
}

export function scrubKeysFromEnvContent(
  envText: string,
  keysToScrub: Set<string>,
): { content: string; scrubbedKeys: string[] } {
  const eol = envText.includes('\r\n') ? '\r\n' : '\n';
  const lines = envText.split(/\r?\n/);
  const scrubbedKeys: string[] = [];

  const updated = lines.map((line) => {
    const match = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=.*$/.exec(line);
    if (!match) return line;
    const prefix = match[1];
    const key = match[2];
    if (!keysToScrub.has(key)) return line;
    if (!scrubbedKeys.includes(key)) {
      scrubbedKeys.push(key);
    }
    return `${prefix}${key}=`;
  });

  return {
    content: updated.join(eol),
    scrubbedKeys,
  };
}

export class CredentialManager {
  private readonly backend: CredentialBackend;
  private readonly envFilePath: string;
  private readonly targetEnv: NodeJS.ProcessEnv;
  private readonly storedValues = new Map<string, string>();
  private readonly envFileValues = new Map<string, string>();
  private envFileExists = false;

  constructor(options?: {
    backend?: CredentialBackend;
    dataDir?: string;
    envFilePath?: string;
    targetEnv?: NodeJS.ProcessEnv;
  }) {
    const dataDir = options?.dataDir ?? path.join(WORKSPACE_ROOT, 'data');
    this.backend = options?.backend ?? createDefaultCredentialBackend(dataDir);
    this.envFilePath = options?.envFilePath ?? path.join(WORKSPACE_ROOT, '.env');
    this.targetEnv = options?.targetEnv ?? process.env;
  }

  getBackendInfo() {
    return {
      backendId: this.backend.backendId,
      backendLabel: this.backend.backendLabel,
      isNativeOsStore: this.backend.isNativeOsStore,
    };
  }

  private async readEnvFile(): Promise<{ exists: boolean; text: string; values: Record<string, string> }> {
    try {
      const text = await fs.readFile(this.envFilePath, 'utf8');
      return { exists: true, text, values: parseEnvFileValues(text) };
    } catch {
      return { exists: false, text: '', values: {} };
    }
  }

  private refreshEnvFileCache(exists: boolean, values: Record<string, string>): void {
    this.envFileExists = exists;
    this.envFileValues.clear();
    for (const key of ALL_CREDENTIAL_KEYS) {
      if (values[key]) {
        this.envFileValues.set(key, values[key]);
      }
    }
  }

  async init(): Promise<void> {
    const envInfo = await this.readEnvFile();
    this.refreshEnvFileCache(envInfo.exists, envInfo.values);

    this.storedValues.clear();
    try {
      const loaded = await this.backend.loadAll(ALL_CREDENTIAL_KEYS);
      for (const [k, v] of Object.entries(loaded)) {
        if (CREDENTIAL_FIELD_BY_KEY.has(k) && v.length > 0) {
          this.storedValues.set(k, v);
          this.targetEnv[k] = v;
        }
      }
    } catch (err) {
      console.error(
        `[credentials] ${this.backend.backendLabel} okuma hatası:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  getOverview(): CredentialsOverview {
    let storedCount = 0;
    let envPlaintextCount = 0;

    const groups: CredentialGroupInfo[] = CREDENTIAL_GROUPS.map((group) => {
      let configuredUrl: string | undefined;
      for (const urlVar of group.urlEnvVars) {
        const val = (this.targetEnv[urlVar] ?? '').trim();
        if (val) {
          configuredUrl = urlVar.endsWith('_INSTANCES') || urlVar.endsWith('_CLUSTERS')
            ? `${urlVar} tanımlı`
            : val;
          break;
        }
      }

      const fields: CredentialFieldStatus[] = CREDENTIAL_FIELDS.filter(
        (f) => f.group === group.id,
      ).map((meta) => {
        const inCredentialStore = this.storedValues.has(meta.key);
        const inEnvFile = this.envFileValues.has(meta.key);
        const envCurrentVal = this.targetEnv[meta.key] ?? '';
        const hasValue = inCredentialStore || envCurrentVal.length > 0;
        const source: CredentialSource = inCredentialStore
          ? 'credential_store'
          : envCurrentVal.length > 0
            ? 'env'
            : 'none';

        if (inCredentialStore) storedCount += 1;
        if (inEnvFile) envPlaintextCount += 1;

        return {
          key: meta.key,
          group: meta.group,
          label: meta.label,
          description: meta.description,
          sensitive: meta.sensitive,
          mcpServerId: meta.mcpServerId,
          source,
          hasValue,
          inCredentialStore,
          inEnvFile,
          ...(!meta.sensitive && hasValue
            ? { displayValue: this.storedValues.get(meta.key) ?? envCurrentVal }
            : {}),
          ...(meta.sensitive && hasValue ? { maskedPreview: MASKED_PREVIEW } : {}),
        };
      });

      return {
        id: group.id,
        label: group.label,
        description: group.description,
        mcpServerId: group.mcpServerId,
        configuredUrl,
        urlEnvHint: group.urlEnvHint,
        fields,
      };
    });

    return {
      backendId: this.backend.backendId,
      backendLabel: this.backend.backendLabel,
      isNativeOsStore: this.backend.isNativeOsStore,
      envFilePath: this.envFilePath,
      envFileExists: this.envFileExists,
      storedCount,
      envPlaintextCount,
      groups,
    };
  }

  async setCredentials(entries: Record<string, string>): Promise<{
    savedKeys: string[];
    affectedServerIds: string[];
    litellmChanged: boolean;
    overview: CredentialsOverview;
  }> {
    const validEntries: Record<string, string> = {};
    const affectedSet = new Set<string>();
    let litellmChanged = false;

    for (const [key, rawValue] of Object.entries(entries)) {
      const meta = CREDENTIAL_FIELD_BY_KEY.get(key);
      if (!meta) {
        throw new Error(`Desteklenmeyen kimlik bilgisi anahtarı: ${key}`);
      }
      const value = meta.sensitive ? rawValue : rawValue.trim();
      if (!value || value.length === 0) {
        throw new Error(`${meta.label} (${key}) değeri boş olamaz.`);
      }
      validEntries[key] = value;
      if (meta.mcpServerId) affectedSet.add(meta.mcpServerId);
      if (meta.group === 'litellm') litellmChanged = true;
    }

    const savedKeys = Object.keys(validEntries);
    if (savedKeys.length > 0) {
      await this.backend.setMany(validEntries);
      for (const [key, value] of Object.entries(validEntries)) {
        this.storedValues.set(key, value);
        this.targetEnv[key] = value;
      }
    }

    return {
      savedKeys,
      affectedServerIds: Array.from(affectedSet),
      litellmChanged,
      overview: this.getOverview(),
    };
  }

  async deleteCredential(key: string): Promise<{
    deleted: boolean;
    affectedServerIds: string[];
    litellmChanged: boolean;
    overview: CredentialsOverview;
  }> {
    const meta = CREDENTIAL_FIELD_BY_KEY.get(key);
    if (!meta) {
      throw new Error(`Desteklenmeyen kimlik bilgisi anahtarı: ${key}`);
    }

    const hadStored = this.storedValues.has(key);
    await this.backend.deleteMany([key]);
    this.storedValues.delete(key);

    const envFallback = this.envFileValues.get(key);
    if (envFallback) {
      this.targetEnv[key] = envFallback;
    } else {
      delete this.targetEnv[key];
    }

    return {
      deleted: hadStored,
      affectedServerIds: meta.mcpServerId ? [meta.mcpServerId] : [],
      litellmChanged: meta.group === 'litellm',
      overview: this.getOverview(),
    };
  }

  async importFromEnvFile(options?: { scrubEnvFile?: boolean }): Promise<{
    importedKeys: string[];
    scrubbedKeys: string[];
    affectedServerIds: string[];
    litellmChanged: boolean;
    overview: CredentialsOverview;
  }> {
    const envInfo = await this.readEnvFile();
    this.refreshEnvFileCache(envInfo.exists, envInfo.values);

    const toImport: Record<string, string> = {};
    const keysPresentInEnv: string[] = [];
    const affectedSet = new Set<string>();
    let litellmChanged = false;

    for (const meta of CREDENTIAL_FIELDS) {
      const val = envInfo.values[meta.key];
      if (!val) continue;
      keysPresentInEnv.push(meta.key);
      if (this.storedValues.has(meta.key)) continue;
      toImport[meta.key] = val;
      if (meta.mcpServerId) affectedSet.add(meta.mcpServerId);
      if (meta.group === 'litellm') litellmChanged = true;
    }

    const importedKeys = Object.keys(toImport);
    let scrubbedKeys: string[] = [];

    if (importedKeys.length > 0) {
      await this.backend.setMany(toImport);
      for (const [key, value] of Object.entries(toImport)) {
        this.storedValues.set(key, value);
        this.targetEnv[key] = value;
      }
    }

    if (options?.scrubEnvFile !== false && envInfo.exists && keysPresentInEnv.length > 0) {
      const scrubbed = scrubKeysFromEnvContent(envInfo.text, new Set(keysPresentInEnv));
      const tmpPath = `${this.envFilePath}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(tmpPath, scrubbed.content, 'utf8');
      await fs.rename(tmpPath, this.envFilePath);
      scrubbedKeys = scrubbed.scrubbedKeys;
      for (const k of scrubbedKeys) {
        this.envFileValues.delete(k);
      }
    }

    return {
      importedKeys,
      scrubbedKeys,
      affectedServerIds: Array.from(affectedSet),
      litellmChanged,
      overview: this.getOverview(),
    };
  }
}
