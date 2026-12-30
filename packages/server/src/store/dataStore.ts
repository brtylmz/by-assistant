import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AppSettings,
  ChatMessage,
  Conversation,
  ConversationSummary,
  NoteCategory,
  PromptTemplate,
  UserNote,
} from '@by-assistant/shared';
import { getCopilotConfig, WORKSPACE_ROOT } from '../env.js';

export const DEFAULT_SYSTEM_PROMPT = `Sen bir API Gateway mühendisinin on-prem şirket ortamındaki kişisel teknik asistanısın.
Görevin:
- Kullanıcının verdiği işleri mevcut MCP araçlarını kullanarak adım adım araştırmak, verileri çapraz doğrulamak ve net sonuçlar üretmek.
- Jira ticket'larını incelerken gerekiyorsa ilgili projeyi GitLab'den bulup/klonlayıp lokaldeki kodu incelemek; OpenSearch loglarından ve InfluxDB v1 metriklerinden kök neden analizi çıkarmak.
- Bir bilgi eksik veya belirsizse (örneğin hangi branch, hangi ortam, hangi hedef dizin veya birden fazla proje eşleşmesi) tahmin yürütmek yerine assistant__ask_user aracıyla kullanıcıya net bir soru sormak.
- Kullanıcı senden kalıcı bir kural, eşleşme veya standart hatırlamanı isterse assistant__save_note aracını kullanmak.
- Kısa, teknik olarak doğru ve Türkçe (kullanıcı İngilizce yazarsa İngilizce) yanıt vermek.`;

function createStarterNotes(nowIso: string): UserNote[] {
  return [
    {
      id: 'seed-local-git',
      title: 'Örnek: Lokal Clone & Kod Standartlarım',
      category: 'local_git',
      content:
        'GitLab repolarını klonlarken standart çalışma dizinini ve lokalde dikkat edilecek dosya/branch kurallarını buraya yazabilirsiniz. Aktif ettiğinizde asistana otomatik iletilir.',
      enabled: false,
      updatedAt: nowIso,
    },
    {
      id: 'seed-jira-boards',
      title: 'Örnek: Jira Board & Proje Eşleşmeleri',
      category: 'jira',
      content:
        'Örn: "Gateway Takımı" -> Project Key: APIGW, Varsayılan Issue Type: Task. Sık kullandığınız board veya ekip adlarının Jira karşılıklarını buraya not alabilirsiniz.',
      enabled: false,
      updatedAt: nowIso,
    },
    {
      id: 'seed-apigw-obs',
      title: 'Örnek: API Gateway Log & Metrik Alanları',
      category: 'apigw',
      content:
        'Örn: OpenSearch index: apigw-logs-*, zaman alanı: @timestamp, hata kodu alanı: status, servis alanı: upstream_service.keyword. InfluxDB measurement: apigw_requests.',
      enabled: false,
      updatedAt: nowIso,
    },
  ];
}

function createStarterTemplates(nowIso: string): PromptTemplate[] {
  return [
    {
      id: 'tpl-team-tickets',
      title: 'Takım Jira Ticketlarını Getir',
      category: 'Jira',
      prompt:
        'API Gateway takım filtresindeki açık Jira ticketlarını getir, öncelik ve duruma göre özetle.',
      updatedAt: nowIso,
    },
    {
      id: 'tpl-my-issues',
      title: 'Bana Atanmış İşler',
      category: 'Jira',
      prompt: 'Jira üzerinde bana atanmış açık kartları listele ve kısaca özetle.',
      updatedAt: nowIso,
    },
    {
      id: 'tpl-opensearch-5xx',
      title: 'OpenSearch 5xx Analizi',
      category: 'OpenSearch',
      prompt:
        'OpenSearch üzerinde son 1 saatteki API Gateway 5xx hatalarını index mappingine bakarak analiz et.',
      updatedAt: nowIso,
    },
    {
      id: 'tpl-influx-metrics',
      title: 'InfluxDB Metriklerini Keşfet',
      category: 'InfluxDB',
      prompt: 'InfluxDB v1 üzerindeki mevcut measurementları ve temel şemayı listele.',
      updatedAt: nowIso,
    },
  ];
}

interface PersistedConfig {
  settings: AppSettings;
  activeModelCustomized?: boolean;
  disabledMcpServers?: string[];
  disabledMcpTools?: string[];
  copilotAllowedMcps?: string[];
  notes: UserNote[];
  templates?: PromptTemplate[];
}

interface PersistedConversations {
  conversations: Conversation[];
}

interface PersistedConversationsIndex {
  conversations: ConversationSummary[];
}

function safeConvFilename(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safe || 'conv'}.json`;
}

function buildConversationSummary(c: Conversation): ConversationSummary {
  return {
    id: c.id,
    title: c.title,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    messageCount: c.messages.length,
  };
}

function normalizeForMatch(input: string): string {
  return input
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/i\u0307/g, 'i');
}

function normalizeTags(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item ?? '').trim().replace(/^#+/, '');
    if (!clean) continue;
    const key = normalizeForMatch(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export class DataStore {
  private readonly dataDir: string;
  private readonly configPath: string;
  private readonly conversationsPath: string;
  private readonly conversationsIndexPath: string;
  private readonly conversationsDir: string;
  private config: PersistedConfig;
  private readonly conversationMap = new Map<string, Conversation>();
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(dataDir = path.join(WORKSPACE_ROOT, 'data'), defaultModel = 'gpt-4o') {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'config.json');
    this.conversationsPath = path.join(dataDir, 'conversations.json');
    this.conversationsIndexPath = path.join(dataDir, 'conversations-index.json');
    this.conversationsDir = path.join(dataDir, 'conversations');
    const nowIso = new Date().toISOString();
    this.config = {
      settings: {
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        approvalMode: 'ask',
        activeModel: defaultModel,
        agentMode: 'single',
        subagentModel: '',
        autoLearn: true,
      },
      disabledMcpServers: [],
      disabledMcpTools: [],
      notes: createStarterNotes(nowIso),
      templates: createStarterTemplates(nowIso),
    };
  }

  private conversationFilePath(id: string): string {
    return path.join(this.conversationsDir, safeConvFilename(id));
  }

  private buildSortedSummaries(): ConversationSummary[] {
    return Array.from(this.conversationMap.values())
      .map(buildConversationSummary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.conversationsDir, { recursive: true });

    try {
      const rawCfg = await fs.readFile(this.configPath, 'utf8');
      const parsed = JSON.parse(rawCfg) as Partial<PersistedConfig>;
      if (parsed.settings) {
        this.config.activeModelCustomized = Boolean(parsed.activeModelCustomized);
        this.config.settings = {
          systemPrompt: parsed.settings.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
          approvalMode: parsed.settings.approvalMode === 'auto' ? 'auto' : 'ask',
          activeModel:
            this.config.activeModelCustomized && parsed.settings.activeModel
              ? parsed.settings.activeModel
              : this.config.settings.activeModel,
          agentMode: parsed.settings.agentMode === 'orchestrator' ? 'orchestrator' : 'single',
          subagentModel:
            typeof parsed.settings.subagentModel === 'string'
              ? parsed.settings.subagentModel.trim()
              : '',
          autoLearn: parsed.settings.autoLearn !== false,
        };
      }
      if (Array.isArray(parsed.notes)) {
        this.config.notes = parsed.notes.map((n) => ({
          ...n,
          tags: Array.isArray(n.tags)
            ? n.tags.map((t) => String(t).trim()).filter(Boolean)
            : [],
          source: n.source === 'assistant' ? 'assistant' : 'user',
          pinned: Boolean(n.pinned),
        }));
      }
      if (Array.isArray(parsed.templates)) {
        this.config.templates = parsed.templates
          .filter(
            (t): t is PromptTemplate =>
              Boolean(t && typeof t.id === 'string' && typeof t.title === 'string' && typeof t.prompt === 'string'),
          )
          .map((t) => ({
            id: t.id,
            title: t.title.trim(),
            category: typeof t.category === 'string' && t.category.trim() ? t.category.trim() : undefined,
            prompt: t.prompt,
            updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : new Date().toISOString(),
          }));
      }
      if (Array.isArray(parsed.disabledMcpServers)) {
        this.config.disabledMcpServers = parsed.disabledMcpServers.filter(
          (id): id is string => typeof id === 'string',
        );
      }
      if (Array.isArray(parsed.disabledMcpTools)) {
        this.config.disabledMcpTools = parsed.disabledMcpTools.filter(
          (name): name is string => typeof name === 'string' && name.trim().length > 0,
        );
      }
      if (Array.isArray(parsed.copilotAllowedMcps)) {
        this.config.copilotAllowedMcps = parsed.copilotAllowedMcps.filter(
          (id): id is string => typeof id === 'string',
        );
      }
    } catch {
      await this.atomicWrite(this.configPath, this.config, true);
    }

    this.conversationMap.clear();
    let loadedFromSplit = false;
    try {
      const rawIdx = await fs.readFile(this.conversationsIndexPath, 'utf8');
      const parsedIdx = JSON.parse(rawIdx) as Partial<PersistedConversationsIndex>;
      if (Array.isArray(parsedIdx.conversations)) {
        loadedFromSplit = true;
        await Promise.all(
          parsedIdx.conversations.map(async (summary) => {
            if (!summary || typeof summary.id !== 'string') return;
            try {
              const rawConv = await fs.readFile(this.conversationFilePath(summary.id), 'utf8');
              const conv = JSON.parse(rawConv) as Conversation;
              if (conv && typeof conv.id === 'string' && Array.isArray(conv.messages)) {
                this.conversationMap.set(conv.id, conv);
              }
            } catch {
              // Skip missing or corrupt individual conversation files cleanly
            }
          }),
        );
      }
    } catch {
      // Split index not present yet; fall back to legacy conversations.json migration
    }

    if (!loadedFromSplit) {
      let migrated = false;
      try {
        const rawConv = await fs.readFile(this.conversationsPath, 'utf8');
        const parsed = JSON.parse(rawConv) as Partial<PersistedConversations>;
        if (Array.isArray(parsed.conversations)) {
          for (const conv of parsed.conversations) {
            if (conv && typeof conv.id === 'string' && Array.isArray(conv.messages)) {
              this.conversationMap.set(conv.id, conv);
            }
          }
          await Promise.all(
            Array.from(this.conversationMap.values()).map((conv) =>
              this.atomicWrite(this.conversationFilePath(conv.id), conv, false),
            ),
          );
          await this.atomicWrite(
            this.conversationsIndexPath,
            { conversations: this.buildSortedSummaries() },
            false,
          );
          migrated = true;
        }
      } catch {
        // Legacy file missing or unreadable
      }

      if (!migrated) {
        await this.atomicWrite(this.conversationsIndexPath, { conversations: [] }, false);
      }
    }
  }

  private async atomicWrite(
    filePath: string,
    payload: unknown,
    pretty = true,
  ): Promise<void> {
    const serialized = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
    const prev = this.writeQueues.get(filePath) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(tmpPath, serialized, 'utf8');
      await fs.rename(tmpPath, filePath);
    });
    this.writeQueues.set(filePath, next);
    try {
      await next;
    } finally {
      if (this.writeQueues.get(filePath) === next) {
        this.writeQueues.delete(filePath);
      }
    }
  }

  private async atomicUnlink(filePath: string): Promise<void> {
    const prev = this.writeQueues.get(filePath) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      await fs.rm(filePath, { force: true });
    });
    this.writeQueues.set(filePath, next);
    try {
      await next;
    } finally {
      if (this.writeQueues.get(filePath) === next) {
        this.writeQueues.delete(filePath);
      }
    }
  }

  getSettings(): AppSettings {
    return { ...this.config.settings };
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    if (typeof patch.activeModel === 'string' && patch.activeModel.trim()) {
      this.config.activeModelCustomized = true;
    }
    this.config.settings = {
      systemPrompt:
        typeof patch.systemPrompt === 'string'
          ? patch.systemPrompt
          : this.config.settings.systemPrompt,
      approvalMode:
        patch.approvalMode === 'ask' || patch.approvalMode === 'auto'
          ? patch.approvalMode
          : this.config.settings.approvalMode,
      activeModel:
        typeof patch.activeModel === 'string' && patch.activeModel.trim()
          ? patch.activeModel.trim()
          : this.config.settings.activeModel,
      agentMode:
        patch.agentMode === 'single' || patch.agentMode === 'orchestrator'
          ? patch.agentMode
          : this.config.settings.agentMode === 'orchestrator'
            ? 'orchestrator'
            : 'single',
      subagentModel:
        typeof patch.subagentModel === 'string'
          ? patch.subagentModel.trim()
          : this.config.settings.subagentModel ?? '',
      autoLearn:
        typeof patch.autoLearn === 'boolean'
          ? patch.autoLearn
          : this.config.settings.autoLearn !== false,
    };
    await this.atomicWrite(this.configPath, this.config);
    return this.getSettings();
  }

  getDisabledMcpServers(): string[] {
    return [...(this.config.disabledMcpServers ?? [])];
  }

  async setMcpServerEnabled(serverId: string, enabled: boolean): Promise<string[]> {
    const current = new Set(this.config.disabledMcpServers ?? []);
    if (enabled) {
      current.delete(serverId);
    } else {
      current.add(serverId);
    }
    this.config.disabledMcpServers = Array.from(current);
    await this.atomicWrite(this.configPath, this.config);
    return this.getDisabledMcpServers();
  }

  async setAllMcpServersEnabled(serverIds: string[], enabled: boolean): Promise<string[]> {
    this.config.disabledMcpServers = enabled ? [] : Array.from(new Set(serverIds));
    await this.atomicWrite(this.configPath, this.config);
    return this.getDisabledMcpServers();
  }

  getDisabledMcpTools(): string[] {
    return [...(this.config.disabledMcpTools ?? [])];
  }

  async setMcpToolEnabled(fullName: string, enabled: boolean): Promise<string[]> {
    const current = new Set(this.config.disabledMcpTools ?? []);
    if (enabled) {
      current.delete(fullName);
    } else {
      current.add(fullName);
    }
    this.config.disabledMcpTools = Array.from(current);
    await this.atomicWrite(this.configPath, this.config);
    return this.getDisabledMcpTools();
  }

  async setMcpToolsEnabled(fullNames: string[], enabled: boolean): Promise<string[]> {
    const current = new Set(this.config.disabledMcpTools ?? []);
    for (const fullName of fullNames) {
      if (!fullName) continue;
      if (enabled) {
        current.delete(fullName);
      } else {
        current.add(fullName);
      }
    }
    this.config.disabledMcpTools = Array.from(current);
    await this.atomicWrite(this.configPath, this.config);
    return this.getDisabledMcpTools();
  }

  getCopilotAllowedMcps(allServerIds: string[]): string[] {
    if (Array.isArray(this.config.copilotAllowedMcps)) {
      return [...this.config.copilotAllowedMcps];
    }
    const cfg = getCopilotConfig();
    if (cfg.allowAllByDefault) {
      return [...allServerIds];
    }
    return [...cfg.defaultAllowedMcps];
  }

  async setCopilotMcpAllowed(
    serverId: string,
    allowed: boolean,
    allServerIds: string[],
  ): Promise<string[]> {
    const current = new Set(this.getCopilotAllowedMcps(allServerIds));
    if (allowed) {
      current.add(serverId);
    } else {
      current.delete(serverId);
    }
    this.config.copilotAllowedMcps = Array.from(current);
    await this.atomicWrite(this.configPath, this.config);
    return this.getCopilotAllowedMcps(allServerIds);
  }

  listNotes(): UserNote[] {
    return [...this.config.notes];
  }

  getActiveNotes(): UserNote[] {
    return this.config.notes.filter((n) => n.enabled);
  }

  async createNote(input: {
    title: string;
    category: NoteCategory;
    content: string;
    enabled?: boolean;
    tags?: string[];
    source?: 'user' | 'assistant';
    pinned?: boolean;
  }): Promise<UserNote> {
    const cleanTags = normalizeTags(input.tags);
    const note: UserNote = {
      id: crypto.randomUUID(),
      title: input.title.trim(),
      category: input.category,
      content: input.content.trim(),
      enabled: input.enabled ?? true,
      tags: cleanTags,
      source: input.source ?? 'user',
      pinned: Boolean(input.pinned),
      updatedAt: new Date().toISOString(),
    };
    this.config.notes.unshift(note);
    await this.atomicWrite(this.configPath, this.config);
    return note;
  }

  async updateNote(
    id: string,
    patch: Partial<Omit<UserNote, 'id' | 'updatedAt'>>,
  ): Promise<UserNote | null> {
    const idx = this.config.notes.findIndex((n) => n.id === id);
    if (idx === -1) return null;
    const current = this.config.notes[idx];
    const updated: UserNote = {
      ...current,
      title: typeof patch.title === 'string' ? patch.title.trim() : current.title,
      category: patch.category ?? current.category,
      content: typeof patch.content === 'string' ? patch.content.trim() : current.content,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      tags: patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags,
      source: patch.source ?? current.source,
      pinned: typeof patch.pinned === 'boolean' ? patch.pinned : current.pinned,
      updatedAt: new Date().toISOString(),
    };
    this.config.notes[idx] = updated;
    await this.atomicWrite(this.configPath, this.config);
    return updated;
  }

  listTemplates(): PromptTemplate[] {
    return (this.config.templates ?? []).map((t) => ({ ...t }));
  }

  async createTemplate(input: {
    title: string;
    category?: string;
    prompt: string;
  }): Promise<PromptTemplate> {
    const template: PromptTemplate = {
      id: `tpl-${crypto.randomUUID().slice(0, 8)}`,
      title: input.title.trim(),
      category: input.category?.trim() || undefined,
      prompt: input.prompt.trim(),
      updatedAt: new Date().toISOString(),
    };
    this.config.templates = [...(this.config.templates ?? []), template];
    await this.atomicWrite(this.configPath, this.config);
    return template;
  }

  async updateTemplate(
    id: string,
    patch: Partial<Pick<PromptTemplate, 'title' | 'category' | 'prompt'>>,
  ): Promise<PromptTemplate | null> {
    const list = this.config.templates ?? [];
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const current = list[idx];
    const updated: PromptTemplate = {
      ...current,
      title: typeof patch.title === 'string' ? patch.title.trim() : current.title,
      category:
        patch.category !== undefined
          ? patch.category.trim() || undefined
          : current.category,
      prompt: typeof patch.prompt === 'string' ? patch.prompt.trim() : current.prompt,
      updatedAt: new Date().toISOString(),
    };
    const next = [...list];
    next[idx] = updated;
    this.config.templates = next;
    await this.atomicWrite(this.configPath, this.config);
    return updated;
  }

  async deleteTemplate(id: string): Promise<boolean> {
    const list = this.config.templates ?? [];
    const before = list.length;
    this.config.templates = list.filter((t) => t.id !== id);
    if (this.config.templates.length === before) return false;
    await this.atomicWrite(this.configPath, this.config);
    return true;
  }

  async upsertNote(input: {
    noteId?: string;
    title: string;
    category: NoteCategory;
    content: string;
    tags?: string[];
    source?: 'user' | 'assistant';
    pinned?: boolean;
    enabled?: boolean;
    mode?: 'replace' | 'append';
  }): Promise<{ note: UserNote; action: 'created' | 'updated' }> {
    const cleanTitle = input.title.trim();
    const cleanContent = input.content.trim();
    const mode = input.mode ?? 'replace';

    let existing: UserNote | undefined;
    if (input.noteId?.trim()) {
      existing = this.config.notes.find((n) => n.id === input.noteId!.trim());
    }
    if (!existing && cleanTitle) {
      const targetTitle = normalizeForMatch(cleanTitle);
      existing = this.config.notes.find(
        (n) =>
          n.category === input.category &&
          normalizeForMatch(n.title.trim()) === targetTitle,
      );
    }

    if (existing) {
      const mergedTags = normalizeTags([...(existing.tags ?? []), ...(input.tags ?? [])]);
      const nextContent =
        mode === 'append' && existing.content
          ? existing.content.includes(cleanContent)
            ? existing.content
            : `${existing.content}\n${cleanContent}`
          : cleanContent;

      const updated = await this.updateNote(existing.id, {
        title: cleanTitle || existing.title,
        category: input.category,
        content: nextContent,
        tags: mergedTags,
        enabled: input.enabled ?? true,
        pinned: typeof input.pinned === 'boolean' ? input.pinned : existing.pinned,
        source: existing.source ?? input.source ?? 'assistant',
      });
      return { note: updated!, action: 'updated' };
    }

    const created = await this.createNote({
      title: cleanTitle,
      category: input.category,
      content: cleanContent,
      tags: input.tags,
      source: input.source ?? 'assistant',
      pinned: input.pinned ?? false,
      enabled: input.enabled ?? true,
    });
    return { note: created, action: 'created' };
  }

  searchNotes(params: {
    category?: NoteCategory;
    query?: string;
    tags?: string[];
    includeDisabled?: boolean;
  }): UserNote[] {
    const queryTokens = normalizeForMatch(params.query ?? '')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    const filterTags = normalizeTags(params.tags).map((t) => normalizeForMatch(t));

    const candidates = this.config.notes.filter((n) => {
      if (!params.includeDisabled && !n.enabled) return false;
      if (params.category && n.category !== params.category) return false;
      if (filterTags.length > 0) {
        const noteTags = (n.tags ?? []).map((t) => normalizeForMatch(t));
        if (!filterTags.some((ft) => noteTags.includes(ft))) return false;
      }
      return true;
    });

    if (queryTokens.length === 0) {
      return candidates;
    }

    const scored = candidates
      .map((n) => {
        const titleLow = normalizeForMatch(n.title);
        const contentLow = normalizeForMatch(n.content);
        const tagsLow = normalizeForMatch((n.tags ?? []).join(' '));
        let score = 0;
        for (const tok of queryTokens) {
          if (titleLow.includes(tok)) score += 3;
          if (tagsLow.includes(tok)) score += 3;
          if (contentLow.includes(tok)) score += 1;
        }
        return { note: n, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.note.updatedAt.localeCompare(a.note.updatedAt));

    return scored.map((item) => item.note);
  }

  async deleteNote(id: string): Promise<boolean> {
    const before = this.config.notes.length;
    this.config.notes = this.config.notes.filter((n) => n.id !== id);
    if (this.config.notes.length === before) return false;
    await this.atomicWrite(this.configPath, this.config);
    return true;
  }

  listConversations(): ConversationSummary[] {
    return this.buildSortedSummaries();
  }

  getConversation(id: string): Conversation | null {
    return this.conversationMap.get(id) ?? null;
  }

  async createConversation(title = 'Yeni Sohbet'): Promise<Conversation> {
    const now = new Date().toISOString();
    const conv: Conversation = {
      id: crypto.randomUUID(),
      title: title.trim() || 'Yeni Sohbet',
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.conversationMap.set(conv.id, conv);
    await Promise.all([
      this.atomicWrite(this.conversationFilePath(conv.id), conv, false),
      this.atomicWrite(
        this.conversationsIndexPath,
        { conversations: this.buildSortedSummaries() },
        false,
      ),
    ]);
    return conv;
  }

  async deleteConversation(id: string): Promise<boolean> {
    if (!this.conversationMap.delete(id)) {
      return false;
    }
    await Promise.all([
      this.atomicUnlink(this.conversationFilePath(id)),
      this.atomicWrite(
        this.conversationsIndexPath,
        { conversations: this.buildSortedSummaries() },
        false,
      ),
    ]);
    return true;
  }

  async truncateMessagesFrom(
    conversationId: string,
    target: { messageId?: string; messageIndex?: number },
  ): Promise<{ conversation: Conversation; truncated: boolean } | null> {
    const conv = this.conversationMap.get(conversationId);
    if (!conv) {
      return null;
    }

    let idx = -1;
    if (target.messageId) {
      idx = conv.messages.findIndex((m) => m.id === target.messageId && m.role === 'user');
    }
    if (
      idx === -1 &&
      typeof target.messageIndex === 'number' &&
      Number.isInteger(target.messageIndex) &&
      target.messageIndex >= 0 &&
      target.messageIndex < conv.messages.length &&
      conv.messages[target.messageIndex]?.role === 'user'
    ) {
      idx = target.messageIndex;
    }

    if (idx === -1) {
      return { conversation: conv, truncated: false };
    }

    conv.messages = conv.messages.slice(0, idx);
    if (idx === 0) {
      conv.title = 'Yeni Sohbet';
    }
    conv.updatedAt = new Date().toISOString();
    await Promise.all([
      this.atomicWrite(this.conversationFilePath(conv.id), conv, false),
      this.atomicWrite(
        this.conversationsIndexPath,
        { conversations: this.buildSortedSummaries() },
        false,
      ),
    ]);
    return { conversation: conv, truncated: true };
  }

  async appendMessage(
    conversationId: string,
    message: ChatMessage,
    autoTitleFromUserMessage?: string,
  ): Promise<Conversation> {
    let conv = this.conversationMap.get(conversationId);
    if (!conv) {
      conv = await this.createConversation();
    }
    conv.messages.push(message);
    conv.updatedAt = new Date().toISOString();
    if (
      autoTitleFromUserMessage &&
      (conv.title === 'Yeni Sohbet' || conv.messages.length === 1)
    ) {
      const cleaned = autoTitleFromUserMessage.replace(/\s+/g, ' ').trim();
      if (cleaned) {
        conv.title = cleaned.length > 48 ? `${cleaned.slice(0, 48)}...` : cleaned;
      }
    }
    await Promise.all([
      this.atomicWrite(this.conversationFilePath(conv.id), conv, false),
      this.atomicWrite(
        this.conversationsIndexPath,
        { conversations: this.buildSortedSummaries() },
        false,
      ),
    ]);
    return conv;
  }
}
