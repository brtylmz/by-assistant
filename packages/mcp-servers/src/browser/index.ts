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
const TAB_TITLE_TIMEOUT_MS = 1_500;

export const FAST_CHROMIUM_ARGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=Translate,OptimizationHints,MediaRouter',
];

export interface BrowserConfig {
  enabled: boolean;
  cdpUrl: string;
  executablePath: string | null;
  userDataDir: string;
  headless: boolean;
  ignoreHTTPSErrors: boolean;
}

export interface SnapshotElement {
  ref: string;
  tag: string;
  type?: string;
  role?: string;
  text?: string;
  ariaLabel?: string;
  placeholder?: string;
  name?: string;
  value?: string;
  href?: string;
  disabled: boolean;
  inViewport: boolean;
}

export interface PageSnapshotResult {
  url: string;
  title: string;
  elementCount: number;
  interactiveElements: SnapshotElement[];
  textExcerpt: string;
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

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

export class BrowserSessionManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private activePage: Page | null = null;
  private attachedViaCdp = false;
  private contextInitPromise: Promise<BrowserContext> | null = null;
  private readonly errorsByPage = new WeakMap<Page, ConsoleErrorEntry[]>();

  private resetState(): void {
    this.browser = null;
    this.context = null;
    this.activePage = null;
    this.attachedViaCdp = false;
  }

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

  private bindContextLifecycle(ctx: BrowserContext, browser?: Browser): void {
    ctx.on('close', () => {
      if (this.context === ctx) {
        this.resetState();
      }
    });
    if (browser) {
      browser.on('disconnected', () => {
        if (this.browser === browser) {
          this.resetState();
        }
      });
    }
    for (const p of ctx.pages()) {
      this.attachListeners(p);
    }
    ctx.on('page', (p) => this.attachListeners(p));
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
        if (this.attachedViaCdp && this.browser && !this.browser.isConnected()) {
          this.resetState();
        } else {
          // Probe if context is still alive
          this.context.pages();
          return this.context;
        }
      } catch {
        this.resetState();
      }
    }

    if (this.contextInitPromise) {
      return this.contextInitPromise;
    }

    const initPromise = (async () => {
      if (cfg.cdpUrl) {
        const browser = await chromium.connectOverCDP(cfg.cdpUrl);
        this.browser = browser;
        this.attachedViaCdp = true;
        const contexts = browser.contexts();
        const ctx =
          contexts[0] ?? (await browser.newContext({ ignoreHTTPSErrors: cfg.ignoreHTTPSErrors }));
        this.context = ctx;
        this.bindContextLifecycle(ctx, browser);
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
        args: FAST_CHROMIUM_ARGS,
      });
      this.attachedViaCdp = false;
      this.context = ctx;
      this.bindContextLifecycle(ctx);
      return ctx;
    })();

    this.contextInitPromise = initPromise;
    try {
      return await initPromise;
    } finally {
      if (this.contextInitPromise === initPromise) {
        this.contextInitPromise = null;
      }
    }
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
    return Promise.all(
      pages.map(async (p, index) => {
        const title = await withTimeout(
          p.title().catch(() => ''),
          TAB_TITLE_TIMEOUT_MS,
          '',
        );
        return {
          index,
          title,
          url: p.url(),
          active: p === active,
        };
      }),
    );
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
    const browser = this.browser;
    const context = this.context;
    this.resetState();
    this.contextInitPromise = null;
    if (wasCdp) {
      await browser?.close().catch(() => {});
    } else {
      await context?.close().catch(() => {});
    }
    return { detachedOnly: wasCdp };
  }
}

export async function capturePageSnapshot(
  page: Page,
  options?: {
    maxElements?: number;
    filterText?: string;
    viewportOnly?: boolean;
    maxTextChars?: number;
  },
): Promise<PageSnapshotResult> {
  const maxElements = options?.maxElements ?? 80;
  const filterText = (options?.filterText ?? '').trim();
  const viewportOnly = Boolean(options?.viewportOnly);
  const maxTextChars = options?.maxTextChars ?? 1_500;

  const title = await withTimeout(page.title().catch(() => ''), TAB_TITLE_TIMEOUT_MS, '');
  const snapshot = await page.evaluate(
    (opts: {
      limit: number;
      filter: string;
      onlyViewport: boolean;
      maxText: number;
    }) => {
      const g = globalThis as unknown as {
        document: any;
        innerHeight?: number;
        innerWidth?: number;
        getComputedStyle: (el: unknown) => {
          visibility: string;
          display: string;
          opacity: string;
        };
      };
      const selector =
        'a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [contenteditable="true"]';
      const vw = g.innerWidth ?? 1280;
      const vh = g.innerHeight ?? 720;
      const filterLower = opts.filter.toLocaleLowerCase();

      // Collect document + open Shadow DOM roots (read-only traversal)
      const roots: any[] = [g.document];
      const visitedRoots = new Set<any>([g.document]);
      const rawNodes: any[] = [];
      const seenNodes = new Set<any>();

      for (let rIdx = 0; rIdx < roots.length; rIdx += 1) {
        const root = roots[rIdx];
        if (!root || typeof root.querySelectorAll !== 'function') continue;

        const allInRoot = Array.from(root.querySelectorAll('*')) as any[];
        for (const candidate of allInRoot) {
          if (candidate?.shadowRoot && !visitedRoots.has(candidate.shadowRoot)) {
            visitedRoots.add(candidate.shadowRoot);
            roots.push(candidate.shadowRoot);
          }
        }

        const matched = Array.from(root.querySelectorAll(selector)) as any[];
        for (const el of matched) {
          if (!seenNodes.has(el)) {
            seenNodes.add(el);
            rawNodes.push(el);
          }
        }
      }

      // Pass 1: READ ONLY — no DOM mutations inside the loop to avoid layout thrashing
      interface CandidateItem {
        el: any;
        inViewport: boolean;
        meta: Omit<SnapshotElement, 'ref'>;
      }
      const inViewportItems: CandidateItem[] = [];
      const offViewportItems: CandidateItem[] = [];

      for (const el of rawNodes) {
        const rect =
          typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        if (!rect || rect.width === 0 || rect.height === 0) continue;

        const style = g.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          continue;
        }

        const inViewport =
          rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw;
        if (opts.onlyViewport && !inViewport) continue;

        const tag = String(el.tagName ?? '').toLowerCase();
        const type = el.getAttribute?.('type') ?? undefined;
        const role = el.getAttribute?.('role') ?? undefined;
        const ariaLabel = el.getAttribute?.('aria-label') ?? undefined;
        const placeholder = el.getAttribute?.('placeholder') ?? undefined;
        const name = el.getAttribute?.('name') ?? undefined;
        const href = tag === 'a' ? (el.getAttribute?.('href') ?? undefined) : undefined;
        // textContent never forces layout reflow (unlike innerText)
        const text = String(el.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        const value =
          tag === 'input' || tag === 'textarea' || tag === 'select'
            ? type === 'password'
              ? '***'
              : String(el.value ?? '').slice(0, 120)
            : undefined;

        if (filterLower) {
          const hay = `${tag} ${role ?? ''} ${text} ${ariaLabel ?? ''} ${placeholder ?? ''} ${name ?? ''} ${value ?? ''}`.toLocaleLowerCase();
          if (!hay.includes(filterLower)) continue;
        }

        const item: CandidateItem = {
          el,
          inViewport,
          meta: {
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
            inViewport,
          },
        };
        if (inViewport) {
          inViewportItems.push(item);
        } else {
          offViewportItems.push(item);
        }
      }

      const prioritized = [...inViewportItems, ...offViewportItems].slice(0, opts.limit);

      // Pass 2: WRITE ONLY — clear stale refs, then stamp selected refs
      for (const root of roots) {
        if (!root || typeof root.querySelectorAll !== 'function') continue;
        const stale = Array.from(root.querySelectorAll('[data-by-ref]')) as any[];
        for (const el of stale) {
          el.removeAttribute?.('data-by-ref');
        }
      }

      const elements: SnapshotElement[] = prioritized.map((item, idx) => {
        const ref = `e${idx + 1}`;
        item.el.setAttribute?.('data-by-ref', ref);
        return {
          ref,
          ...item.meta,
        };
      });

      const textExcerpt = String(g.document.body?.innerText ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, opts.maxText);

      return { elements, textExcerpt };
    },
    {
      limit: maxElements,
      filter: filterText,
      onlyViewport: viewportOnly,
      maxText: maxTextChars,
    },
  );

  return {
    url: page.url(),
    title,
    elementCount: snapshot.elements.length,
    interactiveElements: snapshot.elements,
    textExcerpt: snapshot.textExcerpt,
  };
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

async function performWaitFor(
  page: Page,
  params: { selector?: string; text?: string; url_contains?: string; timeout_ms: number },
): Promise<{ ok: boolean; matched: string; url: string }> {
  const timeout = params.timeout_ms;
  if (params.selector?.trim()) {
    const sel = params.selector.trim();
    await page.locator(sel).first().waitFor({ state: 'visible', timeout });
    return { ok: true, matched: `selector:${sel}`, url: page.url() };
  }
  if (params.text?.trim()) {
    const txt = params.text.trim();
    await page.getByText(txt, { exact: false }).first().waitFor({ state: 'visible', timeout });
    return { ok: true, matched: `text:${txt}`, url: page.url() };
  }
  if (params.url_contains?.trim()) {
    const needle = params.url_contains.trim();
    await page.waitForURL((u) => u.toString().includes(needle), { timeout });
    return { ok: true, matched: `url:${needle}`, url: page.url() };
  }
  throw new Error('wait_for için selector, text veya url_contains parametrelerinden biri verilmelidir.');
}

async function performScroll(
  page: Page,
  params: { direction: 'down' | 'up' | 'top' | 'bottom'; amount: number; selector?: string },
): Promise<{ ok: boolean; scrollY: number; scrollHeight: number; innerHeight: number }> {
  if (params.selector?.trim()) {
    await page.locator(params.selector.trim()).first().scrollIntoViewIfNeeded({ timeout: 10_000 });
  }
  return page.evaluate((opts: { direction: string; amount: number; hasSelector: boolean }) => {
    const g = globalThis as unknown as {
      scrollTo: (x: number, y: number) => void;
      scrollBy: (x: number, y: number) => void;
      scrollY?: number;
      innerHeight?: number;
      document: {
        documentElement?: { scrollHeight?: number };
        body?: { scrollHeight?: number };
      };
    };
    const scrollHeight =
      g.document.documentElement?.scrollHeight ?? g.document.body?.scrollHeight ?? 0;
    if (!opts.hasSelector) {
      if (opts.direction === 'top') {
        g.scrollTo(0, 0);
      } else if (opts.direction === 'bottom') {
        g.scrollTo(0, scrollHeight);
      } else if (opts.direction === 'up') {
        g.scrollBy(0, -opts.amount);
      } else {
        g.scrollBy(0, opts.amount);
      }
    }
    return {
      ok: true,
      scrollY: g.scrollY ?? 0,
      scrollHeight,
      innerHeight: g.innerHeight ?? 0,
    };
  }, {
    direction: params.direction,
    amount: params.amount,
    hasSelector: Boolean(params.selector?.trim()),
  });
}

const BrowserBatchActionSchema = z.object({
  action: z.enum(['fill', 'click', 'select_option', 'press_key', 'wait_for', 'scroll', 'sleep']),
  ref: z.string().optional(),
  selector: z.string().optional(),
  text: z.string().optional(),
  value: z.string().optional(),
  label: z.string().optional(),
  key: z.string().optional(),
  url_contains: z.string().optional(),
  direction: z.enum(['down', 'up', 'top', 'bottom']).optional(),
  amount: z.number().int().min(100).max(5000).optional(),
  double_click: z.boolean().optional(),
  press_enter: z.boolean().optional(),
  wait_ms: z.number().int().min(0).max(10_000).optional(),
  timeout_ms: z.number().int().min(500).max(30_000).optional(),
  ms: z.number().int().min(0).max(10_000).optional(),
});

export function createBrowserServer(session = new BrowserSessionManager()): McpServer {
  const server = new McpServer({
    name: 'by-assistant-browser',
    version: '0.2.0',
  });

  server.tool(
    'list_tabs',
    'Açık tarayıcı sekmelerini başlık ve URL ile paralel ve hızlı olarak listeler (read).',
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
          title: await withTimeout(page.title().catch(() => ''), TAB_TITLE_TIMEOUT_MS, ''),
        });
      } catch (err) {
        return errorResult(`Tarayıcı select_tab hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'open_page',
    'Chrome/Edge üzerinde belirtilen URL yi açar; varsayılan olarak sayfadaki etkileşimli elemanları ref kodlarıyla tek turda döner (read).',
    {
      url: z.string().describe('Açılacak tam URL (örn: https://apigw-ui.company.local)'),
      new_tab: z.boolean().default(false).describe('Yeni sekmede açmak için true'),
      wait_until: z
        .enum(['domcontentloaded', 'load', 'networkidle'])
        .default('domcontentloaded'),
      include_snapshot: z
        .boolean()
        .default(true)
        .describe('true ise açılışta etkileşimli ref listesini de tek çağrıda döner'),
      max_elements: z.number().int().min(10).max(200).default(80),
      timeout_ms: z.number().int().min(2_000).max(60_000).default(30_000),
    },
    async ({ url, new_tab, wait_until, include_snapshot, max_elements, timeout_ms }) => {
      try {
        const page = new_tab
          ? await session.selectOrCreateTab(undefined, true)
          : await session.getActivePage();
        const response = await page.goto(url.trim(), {
          waitUntil: wait_until,
          timeout: timeout_ms,
        });

        if (include_snapshot) {
          const snap = await capturePageSnapshot(page, {
            maxElements: max_elements,
            maxTextChars: 1_500,
          });
          return okResult({
            ok: true,
            url: snap.url,
            title: snap.title,
            status: response?.status(),
            elementCount: snap.elementCount,
            interactiveElements: snap.interactiveElements,
            textPreview: snap.textExcerpt,
          });
        }

        const title = await withTimeout(page.title().catch(() => ''), TAB_TITLE_TIMEOUT_MS, '');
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
    'Aktif sayfadaki (açık Shadow DOM dahil) görünür etkileşimli elemanları ref kimlikleriyle (e1, e2...) çıkarır (read).',
    {
      max_elements: z.number().int().min(10).max(200).default(100),
      filter_text: z.string().optional().describe('Yalnızca bu metni içeren elemanları filtrele'),
      viewport_only: z
        .boolean()
        .default(false)
        .describe('true ise yalnızca ekranda görünür (viewport içi) elemanları döndür'),
    },
    async ({ max_elements, filter_text, viewport_only }) => {
      try {
        const page = await session.getActivePage();
        const snapshot = await capturePageSnapshot(page, {
          maxElements: max_elements,
          filterText: filter_text,
          viewportOnly: viewport_only,
          maxTextChars: 2_000,
        });
        return okResult(snapshot);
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
          title: await withTimeout(page.title().catch(() => ''), TAB_TITLE_TIMEOUT_MS, ''),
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
    'wait_for',
    'Dinamik SPA sayfalarında belirli bir seçicinin, metnin görünür olmasını veya URL değişimini bekler (read).',
    {
      selector: z.string().optional().describe('Görünür olması beklenecek CSS seçici'),
      text: z.string().optional().describe('Görünür olması beklenecek metin'),
      url_contains: z.string().optional().describe('URL içinde geçmesi beklenecek parça'),
      timeout_ms: z.number().int().min(500).max(30_000).default(10_000),
      include_snapshot: z.boolean().default(false),
    },
    async ({ selector, text, url_contains, timeout_ms, include_snapshot }) => {
      try {
        const page = await session.getActivePage();
        const res = await performWaitFor(page, { selector, text, url_contains, timeout_ms });
        if (include_snapshot) {
          const snapshot = await capturePageSnapshot(page);
          return okResult({ ...res, snapshot });
        }
        return okResult(res);
      } catch (err) {
        return errorResult(`Tarayıcı wait_for hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'scroll',
    'Aktif sayfayı yukarı/aşağı/başa/sona veya belirtilen CSS seçiciye kaydırır (read).',
    {
      direction: z.enum(['down', 'up', 'top', 'bottom']).default('down'),
      amount: z.number().int().min(100).max(5_000).default(700),
      selector: z.string().optional().describe('Görünür alana getirilecek CSS seçici'),
    },
    async ({ direction, amount, selector }) => {
      try {
        const page = await session.getActivePage();
        return okResult(await performScroll(page, { direction, amount, selector }));
      } catch (err) {
        return errorResult(`Tarayıcı scroll hatası: ${formatError(err)}`);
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
      wait_ms: z.number().int().min(0).max(10_000).default(150).describe('Tıklama sonrası bekleme (ms)'),
      include_snapshot: z.boolean().default(false),
    },
    async ({ ref, selector, text, double_click, wait_ms, include_snapshot }) => {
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
        if (include_snapshot) {
          const snapshot = await capturePageSnapshot(page);
          return okResult({ ok: true, url: snapshot.url, title: snapshot.title, snapshot });
        }
        return okResult({
          ok: true,
          url: page.url(),
          title: await withTimeout(page.title().catch(() => ''), TAB_TITLE_TIMEOUT_MS, ''),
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
      include_snapshot: z.boolean().default(false),
    },
    async ({ value, ref, selector, press_enter, include_snapshot }) => {
      try {
        const page = await session.getActivePage();
        const locator = resolveTargetLocator(page, { ref, selector });
        await locator.fill(value, { timeout: 10_000 });
        if (press_enter) {
          await locator.press('Enter');
        }
        if (include_snapshot) {
          const snapshot = await capturePageSnapshot(page);
          return okResult({
            ok: true,
            url: snapshot.url,
            filledTarget: ref ?? selector,
            snapshot,
          });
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
    'batch_actions',
    'Birden fazla tarayıcı aksiyonunu (fill, click, select_option, press_key, wait_for, scroll, sleep) tek turda ardışık çalıştırır ve isteğe bağlı son sayfa snapshotını döner (write - onay gerektirir).',
    {
      actions: z.array(BrowserBatchActionSchema).min(1).max(15),
      include_final_snapshot: z.boolean().default(true),
      max_elements: z.number().int().min(10).max(200).default(80),
    },
    async ({ actions, include_final_snapshot, max_elements }) => {
      try {
        const page = await session.getActivePage();
        const results: Array<{ index: number; action: string; ok: boolean; detail?: unknown }> = [];

        for (let i = 0; i < actions.length; i += 1) {
          const step = actions[i];
          try {
            if (step.action === 'fill') {
              const locator = resolveTargetLocator(page, {
                ref: step.ref,
                selector: step.selector,
              });
              await locator.fill(step.value ?? '', { timeout: 10_000 });
              if (step.press_enter) {
                await locator.press('Enter');
              }
              results.push({
                index: i,
                action: 'fill',
                ok: true,
                detail: step.ref ?? step.selector,
              });
            } else if (step.action === 'click') {
              const locator = resolveTargetLocator(page, {
                ref: step.ref,
                selector: step.selector,
                text: step.text,
              });
              if (step.double_click) {
                await locator.dblclick({ timeout: 10_000 });
              } else {
                await locator.click({ timeout: 10_000 });
              }
              if (step.wait_ms && step.wait_ms > 0) {
                await page.waitForTimeout(step.wait_ms);
              }
              results.push({
                index: i,
                action: 'click',
                ok: true,
                detail: step.ref ?? step.selector ?? step.text,
              });
            } else if (step.action === 'select_option') {
              const locator = resolveTargetLocator(page, {
                ref: step.ref,
                selector: step.selector,
              });
              const optionSpec =
                step.value !== undefined
                  ? { value: step.value }
                  : step.label !== undefined
                    ? { label: step.label }
                    : undefined;
              if (!optionSpec) {
                throw new Error('value veya label parametrelerinden biri verilmelidir.');
              }
              const selected = await locator.selectOption(optionSpec, { timeout: 10_000 });
              results.push({ index: i, action: 'select_option', ok: true, detail: selected });
            } else if (step.action === 'press_key') {
              const key = (step.key ?? '').trim();
              if (!key) throw new Error('key parametresi boş olamaz.');
              await page.keyboard.press(key);
              results.push({ index: i, action: 'press_key', ok: true, detail: key });
            } else if (step.action === 'wait_for') {
              const detail = await performWaitFor(page, {
                selector: step.selector,
                text: step.text,
                url_contains: step.url_contains,
                timeout_ms: step.timeout_ms ?? 10_000,
              });
              results.push({ index: i, action: 'wait_for', ok: true, detail });
            } else if (step.action === 'scroll') {
              const detail = await performScroll(page, {
                direction: step.direction ?? 'down',
                amount: step.amount ?? 700,
                selector: step.selector,
              });
              results.push({ index: i, action: 'scroll', ok: true, detail });
            } else if (step.action === 'sleep') {
              const ms = Math.min(Math.max(step.ms ?? 200, 0), 10_000);
              await page.waitForTimeout(ms);
              results.push({ index: i, action: 'sleep', ok: true, detail: { ms } });
            }
          } catch (err) {
            return errorResult(
              `Tarayıcı batch_actions adım ${i} (${step.action}) hatası: ${formatError(err)}`,
            );
          }
        }

        if (include_final_snapshot) {
          const snapshot = await capturePageSnapshot(page, { maxElements: max_elements });
          return okResult({
            ok: true,
            completedCount: results.length,
            results,
            snapshot,
          });
        }

        return okResult({
          ok: true,
          completedCount: results.length,
          url: page.url(),
          results,
        });
      } catch (err) {
        return errorResult(`Tarayıcı batch_actions hatası: ${formatError(err)}`);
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
