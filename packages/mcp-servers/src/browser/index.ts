import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from 'playwright-core';
import { z } from 'zod';
import { errorResult, formatError, okResult } from '../common.js';
import { expandHome } from '../filesystem/index.js';

const MAX_TEXT_CHARS = 24_000;
const MAX_CONSOLE_ERRORS = 50;

export interface BrowserConfig {
  enabled: boolean;
  cdpUrl: string;
  executablePath: string | null;
  userDataDir: string;
  headless: boolean;
  ignoreHTTPSErrors: boolean;
}

export function detectBrowserExecutable(params?: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSyncFn?: (p: string) => boolean;
}): string | null {
  const platform = params?.platform ?? process.platform;
  const env = params?.env ?? process.env;
  const existsSyncFn = params?.existsSyncFn ?? fsSync.existsSync;

  const custom = (env.BROWSER_EXECUTABLE_PATH ?? '').trim();
  if (custom) {
    return custom;
  }

  const candidates: string[] = [];
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = env.LOCALAPPDATA || '';
    candidates.push(
      path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    );
    if (localApp) {
      candidates.push(
        path.win32.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      );
    }
    candidates.push(
      path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }

  for (const candidate of candidates) {
    if (existsSyncFn(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveBrowserConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  existsSyncFn: (p: string) => boolean = fsSync.existsSync,
): BrowserConfig {
  const rawUserDir = (env.BROWSER_USER_DATA_DIR ?? '').trim();
  const userDataDir = rawUserDir
    ? path.resolve(expandHome(rawUserDir))
    : path.join(os.homedir(), '.by-assistant', 'chrome-profile');

  return {
    enabled: env.BROWSER_ENABLED !== 'false',
    cdpUrl: (env.BROWSER_CDP_URL ?? '').trim(),
    executablePath: detectBrowserExecutable({ platform, env, existsSyncFn }),
    userDataDir,
    headless: env.BROWSER_HEADLESS === 'true',
    ignoreHTTPSErrors: env.ALLOW_INSECURE_TLS === 'true',
  };
}

interface ConsoleErrorEntry {
  type: 'console' | 'pageerror';
  message: string;
  timestamp: string;
}

export class BrowserSessionManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private activePage: Page | null = null;
  private attachedViaCdp = false;
  private readonly errorsByPage = new WeakMap<Page, ConsoleErrorEntry[]>();

  private attachListeners(page: Page): void {
    if (this.errorsByPage.has(page)) return;
    const list: ConsoleErrorEntry[] = [];
    this.errorsByPage.set(page, list);

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        list.push({
          type: 'console',
          message: msg.text(),
          timestamp: new Date().toISOString(),
        });
        if (list.length > MAX_CONSOLE_ERRORS) list.shift();
      }
    });

    page.on('pageerror', (err) => {
      list.push({
        type: 'pageerror',
        message: err instanceof Error ? err.message : String(err),
        timestamp: new Date().toISOString(),
      });
      if (list.length > MAX_CONSOLE_ERRORS) list.shift();
    });

    page.on('close', () => {
      if (this.activePage === page) {
        this.activePage = null;
      }
    });
  }

  private async ensureContext(): Promise<BrowserContext> {
    const cfg = resolveBrowserConfig();
    if (!cfg.enabled) {
      throw new Error(
        'Tarayıcı aracı .env içinde BROWSER_ENABLED=false olarak devre dışı bırakılmış.',
      );
    }

    if (this.context) {
      try {
        // Probe if context is still alive
        this.context.pages();
        return this.context;
      } catch {
        this.context = null;
        this.browser = null;
        this.activePage = null;
      }
    }

    if (cfg.cdpUrl) {
      const browser = await chromium.connectOverCDP(cfg.cdpUrl);
      this.browser = browser;
      this.attachedViaCdp = true;
      const contexts = browser.contexts();
      const ctx = contexts[0] ?? (await browser.newContext({ ignoreHTTPSErrors: cfg.ignoreHTTPSErrors }));
      this.context = ctx;
      for (const p of ctx.pages()) {
        this.attachListeners(p);
      }
      ctx.on('page', (p) => this.attachListeners(p));
      return ctx;
    }

    if (!cfg.executablePath) {
      throw new Error(
        'Sistemde Chrome veya Edge bulunamadı. Lütfen .env içinde BROWSER_EXECUTABLE_PATH ile tarayıcı yolunu belirtin.',
      );
    }

    await fs.mkdir(cfg.userDataDir, { recursive: true });
    const ctx = await chromium.launchPersistentContext(cfg.userDataDir, {
      executablePath: cfg.executablePath,
      headless: cfg.headless,
      ignoreHTTPSErrors: cfg.ignoreHTTPSErrors,
      viewport: null,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    this.attachedViaCdp = false;
    this.context = ctx;
    for (const p of ctx.pages()) {
      this.attachListeners(p);
    }
    ctx.on('page', (p) => this.attachListeners(p));
    return ctx;
  }

  async getActivePage(): Promise<Page> {
    const ctx = await this.ensureContext();
    const pages = ctx.pages().filter((p) => !p.isClosed());
    if (this.activePage && !this.activePage.isClosed() && pages.includes(this.activePage)) {
      return this.activePage;
    }
    if (pages.length > 0) {
      this.activePage = pages[0];
      this.attachListeners(this.activePage);
      return this.activePage;
    }
    const newPage = await ctx.newPage();
    this.attachListeners(newPage);
    this.activePage = newPage;
    return newPage;
  }

  async listTabs(): Promise<Array<{ index: number; title: string; url: string; active: boolean }>> {
    const ctx = await this.ensureContext();
    const pages = ctx.pages().filter((p) => !p.isClosed());
    const active = await this.getActivePage();
    const out: Array<{ index: number; title: string; url: string; active: boolean }> = [];
    for (let i = 0; i < pages.length; i += 1) {
      const p = pages[i];
      const title = await p.title().catch(() => '');
      out.push({
        index: i,
        title,
        url: p.url(),
        active: p === active,
      });
    }
    return out;
  }

  async selectOrCreateTab(index?: number, newTab?: boolean): Promise<Page> {
    const ctx = await this.ensureContext();
    if (newTab) {
      const page = await ctx.newPage();
      this.attachListeners(page);
      this.activePage = page;
      await page.bringToFront().catch(() => {});
      return page;
    }
    const pages = ctx.pages().filter((p) => !p.isClosed());
    if (typeof index === 'number') {
      if (index < 0 || index >= pages.length) {
        throw new Error(`Geçersiz sekme indeksi: ${index} (toplam ${pages.length} sekme).`);
      }
      this.activePage = pages[index];
      await this.activePage.bringToFront().catch(() => {});
      return this.activePage;
    }
    return this.getActivePage();
  }

  getErrors(page: Page): ConsoleErrorEntry[] {
    return [...(this.errorsByPage.get(page) ?? [])];
  }

  async close(): Promise<{ detachedOnly: boolean }> {
    const wasCdp = this.attachedViaCdp;
    if (this.attachedViaCdp) {
      await this.browser?.close().catch(() => {});
    } else {
      await this.context?.close().catch(() => {});
    }
    this.browser = null;
    this.context = null;
    this.activePage = null;
    this.attachedViaCdp = false;
    return { detachedOnly: wasCdp };
  }
}

function resolveTargetLocator(
  page: Page,
  target: { ref?: string; selector?: string; text?: string },
): Locator {
  if (target.ref?.trim()) {
    return page.locator(`[data-by-ref="${target.ref.trim()}"]`).first();
  }
  if (target.selector?.trim()) {
    return page.locator(target.selector.trim()).first();
  }
  if (target.text?.trim()) {
    return page.getByText(target.text.trim(), { exact: false }).first();
  }
  throw new Error('Hedef eleman için ref, selector veya text parametresinden biri verilmelidir.');
}

function truncatePageText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_TEXT_CHARS) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, MAX_TEXT_CHARS)}\n\n... [Sayfa metni ${MAX_TEXT_CHARS} karakter sınırında kırpıldı]`,
    truncated: true,
  };
}

export function createBrowserServer(session = new BrowserSessionManager()): McpServer {
  const server = new McpServer({
    name: 'by-assistant-browser',
    version: '0.1.0',
  });

  server.tool(
    'list_tabs',
    'Açık tarayıcı sekmelerini başlık ve URL ile listeler (read).',
    {},
    async () => {
      try {
        const tabs = await session.listTabs();
        return okResult({ count: tabs.length, tabs });
      } catch (err) {
        return errorResult(`Tarayıcı list_tabs hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'select_tab',
    'Belirli bir sekmeye geçer veya yeni boş sekme açar (read).',
    {
      index: z.number().int().min(0).optional().describe('list_tabs çıktısındaki sekme indeksi'),
      new_tab: z.boolean().default(false).describe('Yeni sekme açmak için true'),
    },
    async ({ index, new_tab }) => {
      try {
        const page = await session.selectOrCreateTab(index, new_tab);
        return okResult({
          ok: true,
          url: page.url(),
          title: await page.title().catch(() => ''),
        });
      } catch (err) {
        return errorResult(`Tarayıcı select_tab hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'open_page',
    'Chrome/Edge üzerinde belirtilen URL yi açar ve sayfa başlığı ile kısa metin özetini döner (read).',
    {
      url: z.string().describe('Açılacak tam URL (örn: https://apigw-ui.company.local)'),
      new_tab: z.boolean().default(false).describe('Yeni sekmede açmak için true'),
      wait_until: z
        .enum(['domcontentloaded', 'load', 'networkidle'])
        .default('domcontentloaded'),
    },
    async ({ url, new_tab, wait_until }) => {
      try {
        const page = new_tab
          ? await session.selectOrCreateTab(undefined, true)
          : await session.getActivePage();
        const response = await page.goto(url.trim(), {
          waitUntil: wait_until,
          timeout: 45_000,
        });
        const title = await page.title().catch(() => '');
        const bodyPreview = await page
          .evaluate(() => {
            const doc = (globalThis as unknown as { document?: { body?: { innerText?: string } } })
              .document;
            return (doc?.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 1200);
          })
          .catch(() => '');

        return okResult({
          ok: true,
          url: page.url(),
          title,
          status: response?.status(),
          textPreview: bodyPreview,
        });
      } catch (err) {
        return errorResult(`Tarayıcı open_page hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_page_snapshot',
    'Aktif sayfadaki görünür etkileşimli elemanları (buton, link, input, select vb.) ref kimlikleriyle (e1, e2...) çıkarır (read).',
    {
      max_elements: z.number().int().min(10).max(200).default(100),
    },
    async ({ max_elements }) => {
      try {
        const page = await session.getActivePage();
        const title = await page.title().catch(() => '');
        const snapshot = await page.evaluate((limit: number) => {
          const g = globalThis as unknown as {
            document: {
              querySelectorAll: (sel: string) => unknown[];
              body?: { innerText?: string };
            };
            getComputedStyle: (el: unknown) => { visibility: string; display: string };
          };
          const doc = g.document;
          const selector =
            'a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="tab"], [contenteditable="true"]';
          const nodes = Array.from(doc.querySelectorAll(selector)) as Array<Record<string, any>>;
          const elements: Array<Record<string, unknown>> = [];
          let counter = 0;

          for (const el of nodes) {
            if (elements.length >= limit) break;
            const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
            if (!rect || rect.width === 0 || rect.height === 0) continue;
            const style = g.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') continue;

            counter += 1;
            const ref = `e${counter}`;
            el.setAttribute('data-by-ref', ref);

            const tag = String(el.tagName ?? '').toLowerCase();
            const type = el.getAttribute?.('type') ?? undefined;
            const role = el.getAttribute?.('role') ?? undefined;
            const ariaLabel = el.getAttribute?.('aria-label') ?? undefined;
            const placeholder = el.getAttribute?.('placeholder') ?? undefined;
            const name = el.getAttribute?.('name') ?? undefined;
            const href = tag === 'a' ? (el.getAttribute?.('href') ?? undefined) : undefined;
            const text = String(el.innerText ?? el.textContent ?? '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 120);
            const value =
              tag === 'input' || tag === 'textarea' || tag === 'select'
                ? type === 'password'
                  ? '***'
                  : String(el.value ?? '').slice(0, 120)
                : undefined;

            elements.push({
              ref,
              tag,
              type,
              role,
              text: text || undefined,
              ariaLabel: ariaLabel || undefined,
              placeholder: placeholder || undefined,
              name: name || undefined,
              value: value || undefined,
              href,
              disabled: Boolean(el.disabled),
            });
          }

          const textExcerpt = String(doc.body?.innerText ?? '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 2000);

          return { elements, textExcerpt };
        }, max_elements);

        return okResult({
          url: page.url(),
          title,
          elementCount: snapshot.elements.length,
          interactiveElements: snapshot.elements,
          textExcerpt: snapshot.textExcerpt,
        });
      } catch (err) {
        return errorResult(`Tarayıcı get_page_snapshot hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_page_text',
    'Aktif sayfanın veya belirtilen CSS seçicinin görünür metnini okur (read).',
    {
      selector: z.string().optional().describe('Opsiyonel CSS seçici (boşsa tüm sayfa gövdesi)'),
    },
    async ({ selector }) => {
      try {
        const page = await session.getActivePage();
        const rawText = selector?.trim()
          ? await page.locator(selector.trim()).first().innerText({ timeout: 10_000 })
          : await page.evaluate(() => {
              const doc = (globalThis as unknown as { document?: { body?: { innerText?: string } } })
                .document;
              return doc?.body?.innerText ?? '';
            });
        const bounded = truncatePageText(rawText.trim());
        return okResult({
          url: page.url(),
          title: await page.title().catch(() => ''),
          truncated: bounded.truncated,
          text: bounded.text,
        });
      } catch (err) {
        return errorResult(`Tarayıcı get_page_text hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'take_screenshot',
    'Aktif tarayıcı sekmesinin ekran görüntüsünü PNG dosyası olarak kaydeder (read).',
    {
      save_path: z.string().optional().describe('Kayıt yolu (boşsa geçici dizine kaydeder)'),
      full_page: z.boolean().default(false).describe('Tüm kaydırılabilir sayfayı çekmek için true'),
    },
    async ({ save_path, full_page }) => {
      try {
        const page = await session.getActivePage();
        const targetPath = save_path?.trim()
          ? path.resolve(expandHome(save_path.trim()))
          : path.join(os.tmpdir(), 'by-assistant-screenshots', `shot-${Date.now()}.png`);
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        await page.screenshot({ path: targetPath, fullPage: full_page });
        return okResult({
          ok: true,
          url: page.url(),
          path: targetPath,
          fullPage: full_page,
        });
      } catch (err) {
        return errorResult(`Tarayıcı take_screenshot hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_console_errors',
    'Aktif sekmede yakalanan tarayıcı konsol ve sayfa hatalarını döner (read).',
    {},
    async () => {
      try {
        const page = await session.getActivePage();
        const errors = session.getErrors(page);
        return okResult({
          url: page.url(),
          count: errors.length,
          errors,
        });
      } catch (err) {
        return errorResult(`Tarayıcı get_console_errors hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'click',
    'Sayfada belirtilen ref (e1), CSS selector veya görünür metne tıklar (write - onay gerektirir).',
    {
      ref: z.string().optional().describe('get_page_snapshot ile alınan eleman ref kodu (örn: e5)'),
      selector: z.string().optional().describe('CSS seçici'),
      text: z.string().optional().describe('Görünür metin eşleşmesi'),
      double_click: z.boolean().default(false),
      wait_ms: z.number().int().min(0).max(10_000).default(500).describe('Tıklama sonrası bekleme (ms)'),
    },
    async ({ ref, selector, text, double_click, wait_ms }) => {
      try {
        const page = await session.getActivePage();
        const locator = resolveTargetLocator(page, { ref, selector, text });
        if (double_click) {
          await locator.dblclick({ timeout: 10_000 });
        } else {
          await locator.click({ timeout: 10_000 });
        }
        if (wait_ms > 0) {
          await page.waitForTimeout(wait_ms);
        }
        return okResult({
          ok: true,
          url: page.url(),
          title: await page.title().catch(() => ''),
        });
      } catch (err) {
        return errorResult(`Tarayıcı click hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'fill',
    'Sayfadaki bir input veya textarea alanını verilen metinle doldurur (write - onay gerektirir).',
    {
      value: z.string().describe('Yazılacak değer'),
      ref: z.string().optional().describe('get_page_snapshot ile alınan eleman ref kodu'),
      selector: z.string().optional().describe('CSS seçici'),
      press_enter: z.boolean().default(false).describe('Yazdıktan sonra Enter tuşuna bas'),
    },
    async ({ value, ref, selector, press_enter }) => {
      try {
        const page = await session.getActivePage();
        const locator = resolveTargetLocator(page, { ref, selector });
        await locator.fill(value, { timeout: 10_000 });
        if (press_enter) {
          await locator.press('Enter');
        }
        return okResult({
          ok: true,
          url: page.url(),
          filledTarget: ref ?? selector,
        });
      } catch (err) {
        return errorResult(`Tarayıcı fill hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'select_option',
    'Bir <select> açılır menüsünden değer veya etiket ile seçim yapar (write - onay gerektirir).',
    {
      ref: z.string().optional(),
      selector: z.string().optional(),
      value: z.string().optional().describe('Seçilecek option value'),
      label: z.string().optional().describe('Seçilecek görünen metin (label)'),
    },
    async ({ ref, selector, value, label }) => {
      try {
        const page = await session.getActivePage();
        const locator = resolveTargetLocator(page, { ref, selector });
        const optionSpec = value !== undefined ? { value } : label !== undefined ? { label } : undefined;
        if (!optionSpec) {
          return errorResult('value veya label parametrelerinden biri verilmelidir.');
        }
        const selected = await locator.selectOption(optionSpec, { timeout: 10_000 });
        return okResult({ ok: true, selected });
      } catch (err) {
        return errorResult(`Tarayıcı select_option hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'press_key',
    'Aktif sayfada bir klavye tuşuna veya kısayola basar (örn: Enter, Escape, Tab, Control+A) (write).',
    {
      key: z.string().describe('Tuş adı (Playwright formatı: Enter, Escape, Tab, ArrowDown vb.)'),
    },
    async ({ key }) => {
      try {
        const page = await session.getActivePage();
        await page.keyboard.press(key.trim());
        return okResult({ ok: true, key: key.trim(), url: page.url() });
      } catch (err) {
        return errorResult(`Tarayıcı press_key hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'close_browser',
    'Asistan tarafından açılan tarayıcı oturumunu kapatır veya CDP bağlantısını ayırır (write).',
    {},
    async () => {
      try {
        const res = await session.close();
        return okResult({ ok: true, ...res });
      } catch (err) {
        return errorResult(`Tarayıcı close_browser hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const session = new BrowserSessionManager();
  const server = createBrowserServer(session);
  const transport = new StdioServerTransport();

  const cleanup = async () => {
    await session.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  await server.connect(transport);
}
