import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { errorResult, formatError, okResult } from '../common.js';

export type OutlookAction = 'mailbox_info' | 'list_folders' | 'search_emails' | 'get_email';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalIso(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Normalizes flexible date/time inputs ("14:00", "2026-12-04", "2026-12-04 14:00",
 * "2026-12-04T14:00:00") into local "yyyy-MM-ddTHH:mm:ss" format for Outlook COM comparison.
 */
export function parseLocalDateInput(raw?: string, now: Date = new Date()): string | null {
  const input = (raw ?? '').trim();
  if (!input) return null;

  const timeOnly = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(input);
  if (timeOnly) {
    const h = Number(timeOnly[1]);
    const m = Number(timeOnly[2]);
    const s = Number(timeOnly[3] ?? '0');
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59) {
      return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}T${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    }
    return null;
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (dateOnly) {
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00`;
  }

  const dateTimeLocal = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(input);
  if (dateTimeLocal) {
    return `${dateTimeLocal[1]}-${dateTimeLocal[2]}-${dateTimeLocal[3]}T${pad2(Number(dateTimeLocal[4]))}:${dateTimeLocal[5]}:${dateTimeLocal[6] ?? '00'}`;
  }

  const parsed = new Date(input);
  if (!Number.isNaN(parsed.getTime())) {
    return formatLocalIso(parsed);
  }
  return null;
}

const SHARED_PS_PREAMBLE = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$paramsJson = '{}'
if ($env:BY_OUTLOOK_PARAMS_B64) {
  $bytes = [System.Convert]::FromBase64String($env:BY_OUTLOOK_PARAMS_B64)
  $paramsJson = [System.Text.Encoding]::UTF8.GetString($bytes)
}
$p = $paramsJson | ConvertFrom-Json

$ol = New-Object -ComObject Outlook.Application
$ns = $ol.GetNamespace("MAPI")

function Get-CurrentUserIdentity {
  param($ns, $envEmail)
  $tokens = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)
  $name = ''
  $smtp = ''
  try {
    $cu = $ns.CurrentUser
    if ($cu) {
      if ($cu.Name) { $name = [string]$cu.Name; [void]$tokens.Add($name.Trim()) }
      if ($cu.Address) { [void]$tokens.Add(([string]$cu.Address).Trim()) }
      try {
        $ae = $cu.AddressEntry
        if ($ae) {
          if ($ae.Address) { [void]$tokens.Add(([string]$ae.Address).Trim()) }
          if ($ae.Type -eq 'EX') {
            $exu = $ae.GetExchangeUser()
            if ($exu -and $exu.PrimarySmtpAddress) {
              $smtp = ([string]$exu.PrimarySmtpAddress).Trim()
              [void]$tokens.Add($smtp)
            }
          } elseif ($ae.Address -and $ae.Address.Contains('@')) {
            $smtp = ([string]$ae.Address).Trim()
          }
        }
      } catch {}
    }
  } catch {}
  if ($envEmail) {
    $e = ([string]$envEmail).Trim()
    if ($e) {
      [void]$tokens.Add($e)
      if (-not $smtp) { $smtp = $e }
    }
  }
  return @{ Name = $name; Smtp = $smtp; Tokens = $tokens }
}

function Resolve-MailFolder {
  param($ns, [string]$folderName)
  $key = if ($folderName) { $folderName.Trim() } else { 'inbox' }
  $lower = $key.ToLowerInvariant()
  switch ($lower) {
    'inbox' { return $ns.GetDefaultFolder(6) }
    'sent' { return $ns.GetDefaultFolder(5) }
    'sentitems' { return $ns.GetDefaultFolder(5) }
    'drafts' { return $ns.GetDefaultFolder(16) }
    'deleted' { return $ns.GetDefaultFolder(3) }
    'junk' { return $ns.GetDefaultFolder(23) }
  }
  $parts = $key -split '[/\\\\]' | Where-Object { $_ -and $_.Trim() }
  if ($parts.Count -gt 0) {
    $firstLower = $parts[0].ToLowerInvariant()
    $cur = $null
    if ($firstLower -eq 'inbox' -or $firstLower -eq 'gelen kutusu') {
      $cur = $ns.GetDefaultFolder(6)
      $idx = 1
    } else {
      $cur = $ns.DefaultStore.GetRootFolder()
      $idx = 0
    }
    for ($i = $idx; $i -lt $parts.Count; $i++) {
      $seg = $parts[$i].Trim()
      $found = $null
      foreach ($sub in $cur.Folders) {
        if ($sub.Name -ieq $seg) { $found = $sub; break }
      }
      if (-not $found -and $i -eq 0) {
        $inbox = $ns.GetDefaultFolder(6)
        foreach ($sub in $inbox.Folders) {
          if ($sub.Name -ieq $seg) { $found = $sub; break }
        }
      }
      if (-not $found) { throw "Outlook klasoru bulunamadi: $folderName" }
      $cur = $found
    }
    return $cur
  }
  return $ns.GetDefaultFolder(6)
}

function Get-SenderSmtp {
  param($item)
  try {
    if ($item.SenderEmailType -eq 'EX' -and $item.Sender) {
      $ex = $item.Sender.GetExchangeUser()
      if ($ex -and $ex.PrimarySmtpAddress) { return [string]$ex.PrimarySmtpAddress }
    }
  } catch {}
  try {
    if ($item.SenderEmailAddress) { return [string]$item.SenderEmailAddress }
  } catch {}
  return ''
}

function Test-DirectToUser {
  param($item, $userIdentity)
  $tokens = $userIdentity.Tokens
  if ($tokens.Count -eq 0) { return $false }
  try {
    foreach ($r in $item.Recipients) {
      if ($r.Type -ne 1) { continue }
      $rName = if ($r.Name) { ([string]$r.Name).Trim() } else { '' }
      $rAddr = if ($r.Address) { ([string]$r.Address).Trim() } else { '' }
      if ($rName -and $tokens.Contains($rName)) { return $true }
      if ($rAddr -and $tokens.Contains($rAddr)) { return $true }
      try {
        $ae = $r.AddressEntry
        if ($ae -and $ae.Type -eq 'EX') {
          $ex = $ae.GetExchangeUser()
          if ($ex -and $ex.PrimarySmtpAddress -and $tokens.Contains(([string]$ex.PrimarySmtpAddress).Trim())) {
            return $true
          }
        }
      } catch {}
    }
  } catch {}
  $toStr = if ($item.To) { [string]$item.To } else { '' }
  foreach ($tok in $tokens) {
    if ($tok.Length -ge 3 -and $toStr.IndexOf($tok, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $true
    }
  }
  return $false
}

function Parse-InvariantDateTime {
  param([string]$iso)
  if (-not $iso) { return $null }
  return [datetime]::ParseExact($iso, "yyyy-MM-dd'T'HH:mm:ss", [System.Globalization.CultureInfo]::InvariantCulture)
}
`;

export function buildOutlookPowerShellScript(action: OutlookAction): string {
  if (action === 'mailbox_info') {
    return `${SHARED_PS_PREAMBLE}
$identity = Get-CurrentUserIdentity -ns $ns -envEmail $p.userEmail
$inbox = $ns.GetDefaultFolder(6)
$storeName = ''
try { $storeName = [string]$ns.DefaultStore.DisplayName } catch {}
$out = @{
  userName = $identity.Name
  userEmail = $identity.Smtp
  storeName = $storeName
  inboxTotalCount = [int]$inbox.Items.Count
  inboxUnreadCount = [int]$inbox.UnReadItemCount
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
  }

  if (action === 'list_folders') {
    return `${SHARED_PS_PREAMBLE}
$maxDepth = if ($p.maxDepth) { [int]$p.maxDepth } else { 3 }
$list = New-Object System.Collections.ArrayList

function Walk-Folders {
  param($folder, [string]$prefix, [int]$depth)
  if ($depth -gt $maxDepth) { return }
  $curPath = if ($prefix) { "$prefix/$($folder.Name)" } else { [string]$folder.Name }
  $itemCount = 0
  $unreadCount = 0
  try { $itemCount = [int]$folder.Items.Count } catch {}
  try { $unreadCount = [int]$folder.UnReadItemCount } catch {}
  [void]$list.Add([pscustomobject]@{
    name = [string]$folder.Name
    path = $curPath
    itemCount = $itemCount
    unreadCount = $unreadCount
  })
  if ($depth -lt $maxDepth) {
    foreach ($sub in $folder.Folders) {
      Walk-Folders -folder $sub -prefix $curPath -depth ($depth + 1)
    }
  }
}

$root = $ns.DefaultStore.GetRootFolder()
foreach ($top in $root.Folders) {
  Walk-Folders -folder $top -prefix '' -depth 1
}
$result = @{ count = $list.Count; folders = $list }
$result | ConvertTo-Json -Depth 4 -Compress
`;
  }

  if (action === 'get_email') {
    return `${SHARED_PS_PREAMBLE}
$entryId = [string]$p.entryId
if (-not $entryId) { throw "entry_id parametresi zorunludur." }
$item = $ns.GetItemFromID($entryId)
if (-not $item) { throw "Mail bulunamadi." }
if ($item.Class -ne 43) { throw "Secilen oge bir e-posta degil (Class=$($item.Class))." }

$identity = Get-CurrentUserIdentity -ns $ns -envEmail $p.userEmail
$bodyText = if ($item.Body) { [string]$item.Body } else { '' }
$truncated = $false
if ($bodyText.Length -gt 24000) {
  $bodyText = $bodyText.Substring(0, 24000) + "\`n\`n... [Icerik 24000 karakter sinirinda kirpildi]"
  $truncated = $true
}
$atts = New-Object System.Collections.ArrayList
try {
  foreach ($att in $item.Attachments) {
    [void]$atts.Add([pscustomobject]@{
      fileName = [string]$att.FileName
      sizeBytes = [int]$att.Size
    })
  }
} catch {}

$out = @{
  entryId = [string]$item.EntryID
  subject = [string]$item.Subject
  senderName = [string]$item.SenderName
  senderEmail = (Get-SenderSmtp -item $item)
  receivedTime = ([datetime]$item.ReceivedTime).ToString("yyyy-MM-dd'T'HH:mm:ss")
  to = [string]$item.To
  cc = [string]$item.CC
  isDirectTo = (Test-DirectToUser -item $item -userIdentity $identity)
  unread = [bool]$item.UnRead
  importance = [int]$item.Importance
  attachmentCount = $atts.Count
  attachments = $atts
  bodyTruncated = $truncated
  body = $bodyText
}
$out | ConvertTo-Json -Depth 5 -Compress
`;
  }

  // search_emails
  return `${SHARED_PS_PREAMBLE}
$identity = Get-CurrentUserIdentity -ns $ns -envEmail $p.userEmail
$folder = Resolve-MailFolder -ns $ns -folderName $p.folder
$items = $folder.Items
$items.Sort("[ReceivedTime]", $true)

$afterDt = Parse-InvariantDateTime -iso $p.receivedAfter
$beforeDt = Parse-InvariantDateTime -iso $p.receivedBefore
$limit = if ($p.limit) { [int]$p.limit } else { 25 }
$scanLimit = if ($p.scanLimit) { [int]$p.scanLimit } else { 500 }

$query = if ($p.query) { ([string]$p.query).Trim() } else { '' }
$subjectContains = if ($p.subjectContains) { ([string]$p.subjectContains).Trim() } else { '' }
$senderFilter = if ($p.sender) { ([string]$p.sender).Trim() } else { '' }
$onlyDirectTo = [bool]$p.onlyDirectTo
$unreadOnly = [bool]$p.unreadOnly
$hasAttachments = $p.hasAttachments

$matches = New-Object System.Collections.ArrayList
$scanned = 0

foreach ($item in $items) {
  if ($scanned -ge $scanLimit -or $matches.Count -ge $limit) { break }
  $scanned++
  if ($item.Class -ne 43) { continue }

  $recv = [datetime]$item.ReceivedTime
  if ($afterDt -and $recv -lt $afterDt) {
    break
  }
  if ($beforeDt -and $recv -gt $beforeDt) {
    continue
  }
  if ($unreadOnly -and (-not [bool]$item.UnRead)) {
    continue
  }

  $attCount = 0
  try { $attCount = [int]$item.Attachments.Count } catch {}
  if ($null -ne $hasAttachments) {
    if ([bool]$hasAttachments -and $attCount -eq 0) { continue }
    if ((-not [bool]$hasAttachments) -and $attCount -gt 0) { continue }
  }

  $subj = if ($item.Subject) { [string]$item.Subject } else { '' }
  if ($subjectContains -and $subj.IndexOf($subjectContains, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    continue
  }

  $sName = if ($item.SenderName) { [string]$item.SenderName } else { '' }
  $sEmail = Get-SenderSmtp -item $item
  if ($senderFilter) {
    $senderHit = ($sName.IndexOf($senderFilter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($sEmail.IndexOf($senderFilter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
    if (-not $senderHit) { continue }
  }

  $isDirect = Test-DirectToUser -item $item -userIdentity $identity
  if ($onlyDirectTo -and (-not $isDirect)) {
    continue
  }

  $toStr = if ($item.To) { [string]$item.To } else { '' }
  $ccStr = if ($item.CC) { [string]$item.CC } else { '' }
  $bodyStr = if ($item.Body) { [string]$item.Body } else { '' }

  if ($query) {
    $hit = ($subj.IndexOf($query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
           ($bodyStr.IndexOf($query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
           ($sName.IndexOf($query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
           ($sEmail.IndexOf($query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
           ($toStr.IndexOf($query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
           ($ccStr.IndexOf($query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
    if (-not $hit) { continue }
  }

  $cleanPreview = ($bodyStr -replace '[\\r\\n\\t]+', ' ' -replace '\\s{2,}', ' ').Trim()
  if ($cleanPreview.Length -gt 240) { $cleanPreview = $cleanPreview.Substring(0, 240) + '...' }

  [void]$matches.Add([pscustomobject]@{
    entryId = [string]$item.EntryID
    subject = $subj
    senderName = $sName
    senderEmail = $sEmail
    receivedTime = $recv.ToString("yyyy-MM-dd'T'HH:mm:ss")
    to = $toStr
    cc = $ccStr
    isDirectTo = $isDirect
    unread = [bool]$item.UnRead
    hasAttachments = ($attCount -gt 0)
    attachmentCount = $attCount
    importance = [int]$item.Importance
    preview = $cleanPreview
  })
}

$out = @{
  folder = [string]$folder.Name
  userEmail = $identity.Smtp
  scannedCount = $scanned
  returnedCount = $matches.Count
  emails = $matches
}
$out | ConvertTo-Json -Depth 5 -Compress
`;
}

async function runOutlookPowerShell<T>(
  action: OutlookAction,
  params: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<T> {
  if (process.env.OUTLOOK_ENABLED === 'false') {
    throw new Error('Outlook aracı .env içinde OUTLOOK_ENABLED=false olarak devre dışı bırakılmış.');
  }
  if (process.platform !== 'win32') {
    throw new Error(
      `Lokal Outlook COM entegrasyonu yalnızca Windows üzerindeki Classic Outlook ile çalışır (mevcut platform: ${process.platform}).`,
    );
  }

  const script = buildOutlookPowerShellScript(action);
  const payloadWithEmail = {
    ...params,
    userEmail: (process.env.OUTLOOK_USER_EMAIL ?? '').trim() || undefined,
  };
  const b64 = Buffer.from(JSON.stringify(payloadWithEmail), 'utf8').toString('base64');

  return new Promise<T>((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: { ...process.env, BY_OUTLOOK_PARAMS_B64: b64 },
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
        reject(new Error('Outlook COM sorgusu zaman aşımına uğradı.'));
        return;
      }
      if (code !== 0) {
        const errDetail = stderr.trim() || stdout.trim() || `PowerShell çıkış kodu: ${code}`;
        const hint = /Outlook|COM|80040154|80080005|0x800/i.test(errDetail)
          ? ' (İpucu: Classic Outlook uygulamasının açık olduğundan emin olun.)'
          : '';
        reject(new Error(`${errDetail}${hint}`));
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
        reject(new Error(`Outlook çıktısı JSON olarak ayrıştırılamadı: ${trimmed.slice(0, 300)}`));
      }
    });
  });
}

export function createOutlookServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-outlook',
    version: '0.1.0',
  });

  server.tool(
    'get_mailbox_info',
    'Açık olan Windows Classic Outlook profilinin kullanıcı bilgisini ve Gelen Kutusu toplam/okunmamış sayısını döner (read).',
    {},
    async () => {
      try {
        const data = await runOutlookPowerShell('mailbox_info', {});
        return okResult(data);
      } catch (err) {
        return errorResult(`Outlook get_mailbox_info hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_folders',
    'Outlook posta kutusundaki klasörleri ve okunmamış mail sayılarını listeler (read).',
    {
      max_depth: z.number().int().min(1).max(5).default(3).describe('Maksimum klasör derinliği (1-5)'),
    },
    async ({ max_depth }) => {
      try {
        const data = await runOutlookPowerShell('list_folders', { maxDepth: max_depth });
        return okResult(data);
      } catch (err) {
        return errorResult(`Outlook list_folders hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'search_emails',
    'Outlook maillerini tarih/saat aralığı, doğrudan To alanı, konu, gönderen veya anahtar kelimeye göre salt okunur arar ve listeler (read).',
    {
      query: z
        .string()
        .optional()
        .describe('Konu, gövde, gönderen veya To/CC içinde geçecek anahtar kelime (örn: API Gateway)'),
      subject_contains: z.string().optional().describe('Yalnızca konu başlığında geçecek ifade'),
      sender: z.string().optional().describe('Gönderen adı veya e-posta adresi parçası'),
      received_after: z
        .string()
        .optional()
        .describe('Bu yerel tarih/saatten sonra gelen mailler (örn: 2026-12-04T14:00:00, 2026-12-04 14:00 veya 14:00)'),
      received_before: z
        .string()
        .optional()
        .describe('Bu yerel tarih/saatten önce gelen mailler (örn: 2026-12-04T18:00:00)'),
      only_direct_to: z
        .boolean()
        .default(false)
        .describe('true ise yalnızca doğrudan To alanında kullanıcının bulunduğu mailleri getirir (CC olanları eler)'),
      unread_only: z.boolean().default(false).describe('true ise yalnızca okunmamış mailleri getirir'),
      has_attachments: z.boolean().optional().describe('Ek dosya durumuna göre filtrele'),
      folder: z
        .string()
        .default('inbox')
        .describe('Aranacak klasör (inbox, sent, drafts, deleted, junk veya Inbox/AltKlasor)'),
      limit: z.number().int().min(1).max(100).default(25).describe('Maksimum döndürülecek mail sayısı'),
      scan_limit: z
        .number()
        .int()
        .min(50)
        .max(2000)
        .default(500)
        .describe('En yeni maillerden itibaren taranacak maksimum öğe sayısı'),
    },
    async ({
      query,
      subject_contains,
      sender,
      received_after,
      received_before,
      only_direct_to,
      unread_only,
      has_attachments,
      folder,
      limit,
      scan_limit,
    }) => {
      try {
        const afterIso = parseLocalDateInput(received_after);
        if (received_after?.trim() && !afterIso) {
          return errorResult(`Geçersiz received_after tarih/saat formatı: "${received_after}"`);
        }
        const beforeIso = parseLocalDateInput(received_before);
        if (received_before?.trim() && !beforeIso) {
          return errorResult(`Geçersiz received_before tarih/saat formatı: "${received_before}"`);
        }

        const data = await runOutlookPowerShell('search_emails', {
          query,
          subjectContains: subject_contains,
          sender,
          receivedAfter: afterIso,
          receivedBefore: beforeIso,
          onlyDirectTo: only_direct_to,
          unreadOnly: unread_only,
          hasAttachments: has_attachments,
          folder,
          limit,
          scanLimit: scan_limit,
        });
        return okResult(data);
      } catch (err) {
        return errorResult(`Outlook search_emails hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_email',
    'entry_id si verilen Outlook mailinin tam gövdesini, To/CC listesini ve ek dosya bilgilerini okur (read).',
    {
      entry_id: z.string().describe('search_emails çıktısından alınan mail entryId değeri'),
    },
    async ({ entry_id }) => {
      try {
        const data = await runOutlookPowerShell('get_email', { entryId: entry_id.trim() });
        return okResult(data);
      } catch (err) {
        return errorResult(`Outlook get_email hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createOutlookServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
