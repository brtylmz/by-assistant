import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { normalizeBaseUrl, onPremFetch, readJsonOrThrow, readTextOrThrow } from '@by-assistant/shared';
import { errorResult, formatError, okResult, requireEnvVars } from '../common.js';
import { expandHome, resolveSafePath } from '../filesystem/index.js';

const execFileAsync = promisify(execFile);

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'branch',
  'show',
  'remote',
  'rev-parse',
  'tag',
]);

const MUTATING_GIT_SUBCOMMANDS = new Set([
  'pull',
  'fetch',
  'checkout',
  'switch',
  'add',
  'commit',
  'push',
  'stash',
  'merge',
  'branch',
]);

function getGitLabConfig() {
  const missing = requireEnvVars(['GITLAB_BASE_URL', 'GITLAB_TOKEN'], 'On-Prem GitLab');
  if (missing) {
    throw new Error(missing);
  }
  const baseUrl = normalizeBaseUrl(process.env.GITLAB_BASE_URL ?? '');
  const token = (process.env.GITLAB_TOKEN ?? '').trim();
  return {
    baseUrl,
    token,
    headers: {
      'PRIVATE-TOKEN': token,
      Accept: 'application/json',
    },
  };
}

function buildGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (process.env.ALLOW_INSECURE_TLS === 'true') {
    env.GIT_SSL_NO_VERIFY = 'true';
  }
  const caPath = (process.env.CUSTOM_CA_CERT_PATH ?? '').trim();
  if (caPath) {
    env.GIT_SSL_CAINFO = caPath;
  }
  return env;
}

async function runGit(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync('git', args, {
    cwd,
    env: buildGitEnv(),
    maxBuffer: 10 * 1024 * 1024,
    timeout: 120_000,
  });
  return {
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

interface GitLabProjectRaw {
  id: number;
  name: string;
  path: string;
  path_with_namespace: string;
  description?: string | null;
  default_branch?: string;
  web_url: string;
  http_url_to_repo: string;
  ssh_url_to_repo: string;
  last_activity_at?: string;
}

export function createGitLabServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-gitlab',
    version: '0.1.0',
  });

  server.tool(
    'search_projects',
    'On-Prem GitLab üzerinde proje adına veya yoluna göre arama yapar (read).',
    {
      query: z.string().describe('Aranacak proje adı veya namespace parçası'),
      per_page: z.number().int().min(1).max(50).default(15),
    },
    async ({ query, per_page }) => {
      try {
        const { baseUrl, headers } = getGitLabConfig();
        const url = `${baseUrl}/api/v4/projects?search=${encodeURIComponent(query.trim())}&per_page=${per_page}&order_by=last_activity_at`;
        const res = await onPremFetch(url, { method: 'GET', headers });
        const projects = await readJsonOrThrow<GitLabProjectRaw[]>(res, 'GitLab Proje Arama');
        return okResult({
          count: projects.length,
          projects: projects.map((p) => ({
            id: p.id,
            name: p.name,
            path_with_namespace: p.path_with_namespace,
            default_branch: p.default_branch,
            description: p.description,
            web_url: p.web_url,
            http_url_to_repo: p.http_url_to_repo,
            ssh_url_to_repo: p.ssh_url_to_repo,
          })),
        });
      } catch (err) {
        return errorResult(`GitLab search_projects hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_project',
    'Bir GitLab projesinin detaylarını ID veya path_with_namespace (grup/proje) ile getirir (read).',
    {
      project_id_or_path: z.string().describe('Proje ID veya "grup/altgrup/proje" yolu'),
    },
    async ({ project_id_or_path }) => {
      try {
        const { baseUrl, headers } = getGitLabConfig();
        const encoded = encodeURIComponent(project_id_or_path.trim());
        const res = await onPremFetch(`${baseUrl}/api/v4/projects/${encoded}`, {
          method: 'GET',
          headers,
        });
        const p = await readJsonOrThrow<GitLabProjectRaw>(res, 'GitLab Proje Detay');
        return okResult({
          id: p.id,
          name: p.name,
          path_with_namespace: p.path_with_namespace,
          default_branch: p.default_branch,
          description: p.description,
          web_url: p.web_url,
          http_url_to_repo: p.http_url_to_repo,
          ssh_url_to_repo: p.ssh_url_to_repo,
          last_activity_at: p.last_activity_at,
        });
      } catch (err) {
        return errorResult(`GitLab get_project hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_branches',
    'Bir GitLab projesindeki branchleri listeler (read).',
    {
      project_id_or_path: z.string().describe('Proje ID veya "grup/proje"'),
      search: z.string().optional().describe('Branch adı filtresi'),
    },
    async ({ project_id_or_path, search }) => {
      try {
        const { baseUrl, headers } = getGitLabConfig();
        const encoded = encodeURIComponent(project_id_or_path.trim());
        const query = search?.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
        const res = await onPremFetch(
          `${baseUrl}/api/v4/projects/${encoded}/repository/branches${query}`,
          { method: 'GET', headers },
        );
        const branches = await readJsonOrThrow<
          Array<{ name: string; default: boolean; protected: boolean; web_url?: string }>
        >(res, 'GitLab Branchler');
        return okResult({
          count: branches.length,
          branches: branches.map((b) => ({
            name: b.name,
            default: b.default,
            protected: b.protected,
          })),
        });
      } catch (err) {
        return errorResult(`GitLab list_branches hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_repo_file',
    'Clone almadan GitLab reposundan tek bir dosyanın ham içeriğini okur (read).',
    {
      project_id_or_path: z.string().describe('Proje ID veya "grup/proje"'),
      file_path: z.string().describe('Repo içi dosya yolu (örn: src/routes.yaml)'),
      ref: z.string().default('main').describe('Branch, tag veya commit SHA'),
    },
    async ({ project_id_or_path, file_path, ref }) => {
      try {
        const { baseUrl, headers } = getGitLabConfig();
        const pid = encodeURIComponent(project_id_or_path.trim());
        const fpath = encodeURIComponent(file_path.trim().replace(/^\/+/, ''));
        const res = await onPremFetch(
          `${baseUrl}/api/v4/projects/${pid}/repository/files/${fpath}/raw?ref=${encodeURIComponent(ref)}`,
          { method: 'GET', headers },
        );
        const content = await readTextOrThrow(res, 'GitLab Dosya Okuma');
        return okResult({
          project: project_id_or_path,
          file_path,
          ref,
          content: content.length > 40_000 ? `${content.slice(0, 40_000)}\n\n... [40KB kırpıldı]` : content,
        });
      } catch (err) {
        return errorResult(`GitLab get_repo_file hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'git_inspect',
    'Lokal bir git deposunda salt okunur inceleme komutu çalıştırır: status, log, diff, branch, show, remote, rev-parse, tag (read).',
    {
      repo_path: z.string().describe('Lokal git deposunun dizin yolu'),
      subcommand: z
        .enum(['status', 'log', 'diff', 'branch', 'show', 'remote', 'rev-parse', 'tag'])
        .describe('Salt okunur git alt komutu'),
      args: z
        .array(z.string())
        .default([])
        .describe('Alt komut argümanları (örn: ["-n", "10", "--oneline"])'),
    },
    async ({ repo_path, subcommand, args }) => {
      try {
        if (!READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) {
          return errorResult(`İzin verilmeyen salt okunur git komutu: ${subcommand}`);
        }
        const safePath = resolveSafePath(repo_path);
        const result = await runGit([subcommand, ...args], safePath);
        return okResult({
          repo_path: safePath,
          command: `git ${subcommand} ${args.join(' ')}`.trim(),
          stdout: result.stdout,
          stderr: result.stderr,
        });
      } catch (err) {
        return errorResult(`git_inspect hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'clone_project',
    'GitLab projesini (isim, grup/proje yolu veya repo URL ile) lokal hedef dizine clone alır (write).',
    {
      project_or_url: z
        .string()
        .describe('GitLab proje adı, "grup/proje" yolu, ID veya tam http/ssh repo URL'),
      target_dir: z
        .string()
        .optional()
        .describe(
          'Hedef klasör yolu. Boş bırakılırsa GIT_DEFAULT_CLONE_DIR/<proje-adı> kullanılır.',
        ),
      branch: z.string().optional().describe('Belirli bir branch clone etmek için'),
    },
    async ({ project_or_url, target_dir, branch }) => {
      try {
        const input = project_or_url.trim();
        let repoUrl = '';
        let projectName = '';
        let useTokenHeader = false;
        let gitlabToken = '';

        const isDirectUrl = /^(https?:\/\/|ssh:\/\/|git@)/i.test(input);
        if (isDirectUrl) {
          repoUrl = input;
          projectName = path.basename(input.replace(/\.git$/i, ''));
          if (repoUrl.startsWith('http') && process.env.GITLAB_TOKEN) {
            useTokenHeader = true;
            gitlabToken = process.env.GITLAB_TOKEN.trim();
          }
        } else {
          const { baseUrl, headers, token } = getGitLabConfig();
          gitlabToken = token;
          let project: GitLabProjectRaw | undefined;

          if (/^\d+$/.test(input) || input.includes('/')) {
            const res = await onPremFetch(
              `${baseUrl}/api/v4/projects/${encodeURIComponent(input)}`,
              { method: 'GET', headers },
            ).catch(() => null);
            if (res && res.ok) {
              project = (await res.json()) as GitLabProjectRaw;
            }
          }

          if (!project) {
            const searchRes = await onPremFetch(
              `${baseUrl}/api/v4/projects?search=${encodeURIComponent(input)}&per_page=10`,
              { method: 'GET', headers },
            );
            const matches = await readJsonOrThrow<GitLabProjectRaw[]>(
              searchRes,
              'GitLab Clone Arama',
            );
            if (matches.length === 0) {
              return errorResult(`GitLab üzerinde "${input}" ile eşleşen proje bulunamadı.`);
            }
            const exact = matches.find(
              (m) =>
                m.path.toLowerCase() === input.toLowerCase() ||
                m.name.toLowerCase() === input.toLowerCase() ||
                m.path_with_namespace.toLowerCase() === input.toLowerCase(),
            );
            if (!exact && matches.length > 1) {
              return okResult({
                ambiguous: true,
                message:
                  'Birden fazla eşleşen GitLab projesi bulundu. Lütfen kullanıcıya hangisini istediğini sorun:',
                candidates: matches.map((m) => ({
                  id: m.id,
                  path_with_namespace: m.path_with_namespace,
                  web_url: m.web_url,
                })),
              });
            }
            project = exact ?? matches[0];
          }

          projectName = project.path;
          const protocol = (process.env.GITLAB_CLONE_PROTOCOL ?? 'https').trim().toLowerCase();
          if (protocol === 'ssh') {
            repoUrl = project.ssh_url_to_repo;
          } else {
            repoUrl = project.http_url_to_repo;
            useTokenHeader = true;
          }
        }

        const defaultBase = (process.env.GIT_DEFAULT_CLONE_DIR ?? '').trim();
        let resolvedTarget = '';
        if (target_dir?.trim()) {
          resolvedTarget = resolveSafePath(target_dir.trim());
        } else if (defaultBase) {
          resolvedTarget = resolveSafePath(path.join(expandHome(defaultBase), projectName));
        } else {
          return errorResult(
            'Hedef dizin belirtilmedi ve .env içinde GIT_DEFAULT_CLONE_DIR tanımlı değil. Lütfen target_dir verin veya kullanıcıya sorun.',
          );
        }

        await fs.mkdir(path.dirname(resolvedTarget), { recursive: true });

        const gitArgs: string[] = [];
        if (useTokenHeader && gitlabToken) {
          // Pass token transiently via header so it is NEVER written to .git/config
          gitArgs.push('-c', `http.extraHeader=PRIVATE-TOKEN: ${gitlabToken}`);
        }
        gitArgs.push('clone');
        if (branch?.trim()) {
          gitArgs.push('--branch', branch.trim());
        }
        gitArgs.push(repoUrl, resolvedTarget);

        const result = await runGit(gitArgs);
        return okResult({
          ok: true,
          repoUrl,
          clonedTo: resolvedTarget,
          branch: branch ?? 'default',
          stderr: result.stderr,
        });
      } catch (err) {
        return errorResult(`GitLab clone_project hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'git_exec',
    'Lokal bir git deposunda değişiklik yapan git komutu çalıştırır: pull, fetch, checkout, switch, add, commit, push, stash, merge, branch (write).',
    {
      repo_path: z.string().describe('Lokal git deposunun dizin yolu'),
      subcommand: z
        .enum([
          'pull',
          'fetch',
          'checkout',
          'switch',
          'add',
          'commit',
          'push',
          'stash',
          'merge',
          'branch',
        ])
        .describe('Git alt komutu'),
      args: z.array(z.string()).default([]).describe('Komut argümanları'),
    },
    async ({ repo_path, subcommand, args }) => {
      try {
        if (!MUTATING_GIT_SUBCOMMANDS.has(subcommand)) {
          return errorResult(`Desteklenmeyen git_exec alt komutu: ${subcommand}`);
        }
        const safePath = resolveSafePath(repo_path);
        const result = await runGit([subcommand, ...args], safePath);
        return okResult({
          ok: true,
          repo_path: safePath,
          command: `git ${subcommand} ${args.join(' ')}`.trim(),
          stdout: result.stdout,
          stderr: result.stderr,
        });
      } catch (err) {
        return errorResult(`git_exec hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createGitLabServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
