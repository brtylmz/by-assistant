import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { errorResult, formatError, okResult } from '../common.js';

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'coverage']);

export function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function getAllowedDirs(): string[] {
  const raw = (process.env.FS_ALLOWED_DIRS ?? '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(expandHome(entry)));
}

export function resolveSafePath(targetPath: string): string {
  const expanded = expandHome(targetPath.trim());
  const resolved = path.resolve(expanded);
  const allowedDirs = getAllowedDirs();

  if (allowedDirs.length > 0) {
    const isAllowed = allowedDirs.some(
      (dir) => resolved === dir || resolved.startsWith(dir + path.sep),
    );
    if (!isAllowed) {
      throw new Error(
        `Erişim reddedildi: "${resolved}" yolu FS_ALLOWED_DIRS (${allowedDirs.join(', ')}) dışında.`,
      );
    }
  }
  return resolved;
}

async function listDirRecursive(
  dirPath: string,
  depth: number,
  maxDepth: number,
  entries: Array<{ path: string; type: 'dir' | 'file'; size?: number }>,
  limit: number,
): Promise<void> {
  if (depth > maxDepth || entries.length >= limit) return;
  const dirents = await fs.readdir(dirPath, { withFileTypes: true });
  dirents.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const dirent of dirents) {
    if (entries.length >= limit) break;
    if (IGNORED_DIRS.has(dirent.name)) continue;

    const fullPath = path.join(dirPath, dirent.name);
    if (dirent.isDirectory()) {
      entries.push({ path: fullPath, type: 'dir' });
      if (depth < maxDepth) {
        await listDirRecursive(fullPath, depth + 1, maxDepth, entries, limit);
      }
    } else if (dirent.isFile()) {
      const stat = await fs.stat(fullPath).catch(() => null);
      entries.push({ path: fullPath, type: 'file', size: stat?.size });
    }
  }
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(escaped, 'i');
}

function isLikelyBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 1024);
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

export function createFilesystemServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-filesystem',
    version: '0.1.0',
  });

  server.tool(
    'list_directory',
    'Lokal bir dizindeki dosya ve klasörleri listeler (read).',
    {
      path: z.string().describe('Listelenecek dizin yolu (örn: /Users/... veya ~/works)'),
      max_depth: z.number().int().min(1).max(3).default(2).describe('Maksimum derinlik (1-3)'),
      limit: z.number().int().min(1).max(500).default(150).describe('Maksimum kayıt sayısı'),
    },
    async ({ path: dirPath, max_depth, limit }) => {
      try {
        const resolved = resolveSafePath(dirPath);
        const stat = await fs.stat(resolved);
        if (!stat.isDirectory()) {
          return errorResult(`"${resolved}" bir dizin değil.`);
        }
        const entries: Array<{ path: string; type: 'dir' | 'file'; size?: number }> = [];
        await listDirRecursive(resolved, 1, max_depth, entries, limit);
        return okResult({ directory: resolved, count: entries.length, entries });
      } catch (err) {
        return errorResult(`Dizin listeleme hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'read_file',
    'Lokal bir dosyanın içeriğini satır numaralarıyla okur (read).',
    {
      path: z.string().describe('Okunacak dosyanın yolu'),
      start_line: z.number().int().min(1).optional().describe('Başlangıç satırı (1-tabanlı)'),
      end_line: z.number().int().min(1).optional().describe('Bitiş satırı (1-tabanlı)'),
    },
    async ({ path: filePath, start_line, end_line }) => {
      try {
        const resolved = resolveSafePath(filePath);
        const raw = await fs.readFile(resolved);
        if (isLikelyBinary(raw)) {
          return errorResult(`"${resolved}" ikili (binary) bir dosya gibi görünüyor.`);
        }
        const lines = raw.toString('utf8').split(/\r?\n/);
        const totalLines = lines.length;
        const start = Math.max(1, start_line ?? 1);
        const end = Math.min(totalLines, end_line ?? Math.min(totalLines, start + 399));

        const slice = lines
          .slice(start - 1, end)
          .map((line, idx) => `${start + idx}: ${line}`)
          .join('\n');

        const truncated = slice.length > 40_000;
        const output = truncated
          ? `${slice.slice(0, 40_000)}\n\n... [40KB sınırında kırpıldı; start_line/end_line ile devam edebilirsiniz]`
          : slice;

        return okResult({
          path: resolved,
          totalLines,
          shownRange: `${start}-${end}`,
          content: output,
        });
      } catch (err) {
        return errorResult(`Dosya okuma hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'search_files',
    'Bir dizin altında dosya adına veya glob desenine göre arama yapar (read).',
    {
      directory: z.string().describe('Aranacak kök dizin'),
      pattern: z.string().describe('Dosya adı parçası veya glob (örn: *.yaml, gateway, pom.xml)'),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ directory, pattern, limit }) => {
      try {
        const root = resolveSafePath(directory);
        const regex = globToRegex(pattern);
        const matches: string[] = [];

        async function walk(current: string, depth: number): Promise<void> {
          if (depth > 8 || matches.length >= limit) return;
          const dirents = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
          for (const d of dirents) {
            if (matches.length >= limit) break;
            if (IGNORED_DIRS.has(d.name)) continue;
            const full = path.join(current, d.name);
            if (regex.test(d.name) || regex.test(full)) {
              matches.push(full);
            }
            if (d.isDirectory()) {
              await walk(full, depth + 1);
            }
          }
        }

        await walk(root, 0);
        return okResult({ root, pattern, count: matches.length, matches });
      } catch (err) {
        return errorResult(`Dosya arama hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'grep_content',
    'Bir dizindeki metin dosyalarının içinde metin veya regex arar (read).',
    {
      directory: z.string().describe('Aranacak kök dizin'),
      query: z.string().describe('Aranacak metin veya regex ifadesi'),
      is_regex: z.boolean().default(false).describe('query bir regex ise true'),
      case_sensitive: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(60),
    },
    async ({ directory, query, is_regex, case_sensitive, limit }) => {
      try {
        const root = resolveSafePath(directory);
        const flags = case_sensitive ? '' : 'i';
        const matcher = is_regex
          ? new RegExp(query, flags)
          : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);

        const hits: Array<{ file: string; line: number; text: string }> = [];

        async function walk(current: string, depth: number): Promise<void> {
          if (depth > 8 || hits.length >= limit) return;
          const dirents = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
          for (const d of dirents) {
            if (hits.length >= limit) break;
            if (IGNORED_DIRS.has(d.name)) continue;
            const full = path.join(current, d.name);
            if (d.isDirectory()) {
              await walk(full, depth + 1);
            } else if (d.isFile()) {
              const stat = await fs.stat(full).catch(() => null);
              if (!stat || stat.size > 1_000_000) continue;
              const buf = await fs.readFile(full).catch(() => null);
              if (!buf || isLikelyBinary(buf)) continue;
              const lines = buf.toString('utf8').split(/\r?\n/);
              for (let i = 0; i < lines.length; i += 1) {
                if (matcher.test(lines[i])) {
                  hits.push({ file: full, line: i + 1, text: lines[i].slice(0, 300) });
                  if (hits.length >= limit) break;
                }
              }
            }
          }
        }

        await walk(root, 0);
        return okResult({ root, query, count: hits.length, matches: hits });
      } catch (err) {
        return errorResult(`İçerik arama hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'write_file',
    'Yeni bir dosya oluşturur veya mevcut dosyanın içeriğini tamamen yazar (write).',
    {
      path: z.string().describe('Yazılacak dosyanın yolu'),
      content: z.string().describe('Dosya içeriği'),
    },
    async ({ path: filePath, content }) => {
      try {
        const resolved = resolveSafePath(filePath);
        await fs.mkdir(path.dirname(resolved), { recursive: true });
        await fs.writeFile(resolved, content, 'utf8');
        return okResult({
          ok: true,
          path: resolved,
          bytesWritten: Buffer.byteLength(content, 'utf8'),
        });
      } catch (err) {
        return errorResult(`Dosya yazma hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'edit_file',
    'Mevcut bir dosyada hedef metni yeni metinle değiştirir (write).',
    {
      path: z.string().describe('Düzenlenecek dosyanın yolu'),
      target_text: z.string().describe('Dosyada birebir aranacak mevcut metin bloğu'),
      replacement_text: z.string().describe('Yerine yazılacak yeni metin'),
      replace_all: z.boolean().default(false).describe('Tüm eşleşmeleri değiştirmek için true'),
    },
    async ({ path: filePath, target_text, replacement_text, replace_all }) => {
      try {
        const resolved = resolveSafePath(filePath);
        const current = await fs.readFile(resolved, 'utf8');
        if (!target_text) {
          return errorResult('target_text boş olamaz.');
        }

        const occurrences = current.split(target_text).length - 1;
        if (occurrences === 0) {
          return errorResult(
            `"${resolved}" dosyasında target_text bulunamadı. Önce read_file ile güncel içeriği kontrol edin.`,
          );
        }
        if (occurrences > 1 && !replace_all) {
          return errorResult(
            `target_text dosyada ${occurrences} kez geçiyor. Daha uzun/benzersiz bir blok verin veya replace_all=true kullanın.`,
          );
        }

        const updated = replace_all
          ? current.split(target_text).join(replacement_text)
          : current.replace(target_text, replacement_text);

        await fs.writeFile(resolved, updated, 'utf8');
        return okResult({
          ok: true,
          path: resolved,
          replacements: replace_all ? occurrences : 1,
        });
      } catch (err) {
        return errorResult(`Dosya düzenleme hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createFilesystemServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
