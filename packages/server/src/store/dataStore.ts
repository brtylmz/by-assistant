import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AppSettings,
  ChatMessage,
  Conversation,
  ConversationSummary,
  NoteCategory,
  UserNote,
} from '@by-assistant/shared';
import { WORKSPACE_ROOT } from '../env.js';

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

interface PersistedConfig {
  settings: AppSettings;
  activeModelCustomized?: boolean;
  disabledMcpServers?: string[];
  notes: UserNote[];
}

interface PersistedConversations {
  conversations: Conversation[];
}

export class DataStore {
  private readonly dataDir: string;
  private readonly configPath: string;
  private readonly conversationsPath: string;
  private config: PersistedConfig;
  private conversations: Conversation[];
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDir = path.join(WORKSPACE_ROOT, 'data'), defaultModel = 'gpt-4o') {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'config.json');
    this.conversationsPath = path.join(dataDir, 'conversations.json');
    const nowIso = new Date().toISOString();
    this.config = {
      settings: {
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        approvalMode: 'ask',
        activeModel: defaultModel,
      },
      disabledMcpServers: [],
      notes: createStarterNotes(nowIso),
    };
    this.conversations = [];
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });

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
        };
      }
      if (Array.isArray(parsed.notes)) {
        this.config.notes = parsed.notes;
      }
      if (Array.isArray(parsed.disabledMcpServers)) {
        this.config.disabledMcpServers = parsed.disabledMcpServers.filter(
          (id): id is string => typeof id === 'string',
        );
      }
    } catch {
      await this.atomicWrite(this.configPath, this.config);
    }

    try {
      const rawConv = await fs.readFile(this.conversationsPath, 'utf8');
      const parsed = JSON.parse(rawConv) as Partial<PersistedConversations>;
      if (Array.isArray(parsed.conversations)) {
        this.conversations = parsed.conversations;
      }
    } catch {
      await this.atomicWrite(this.conversationsPath, { conversations: [] });
    }
  }

  private async atomicWrite(filePath: string, payload: unknown): Promise<void> {
    const serialized = JSON.stringify(payload, null, 2);
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(tmpPath, serialized, 'utf8');
      await fs.rename(tmpPath, filePath);
    });
    await this.writeQueue;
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
  }): Promise<UserNote> {
    const note: UserNote = {
      id: crypto.randomUUID(),
      title: input.title.trim(),
      category: input.category,
      content: input.content.trim(),
      enabled: input.enabled ?? true,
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
      updatedAt: new Date().toISOString(),
    };
    this.config.notes[idx] = updated;
    await this.atomicWrite(this.configPath, this.config);
    return updated;
  }

  async deleteNote(id: string): Promise<boolean> {
    const before = this.config.notes.length;
    this.config.notes = this.config.notes.filter((n) => n.id !== id);
    if (this.config.notes.length === before) return false;
    await this.atomicWrite(this.configPath, this.config);
    return true;
  }

  listConversations(): ConversationSummary[] {
    return [...this.conversations]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((c) => ({
        id: c.id,
        title: c.title,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        messageCount: c.messages.length,
      }));
  }

  getConversation(id: string): Conversation | null {
    return this.conversations.find((c) => c.id === id) ?? null;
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
    this.conversations.unshift(conv);
    await this.atomicWrite(this.conversationsPath, { conversations: this.conversations });
    return conv;
  }

  async deleteConversation(id: string): Promise<boolean> {
    const before = this.conversations.length;
    this.conversations = this.conversations.filter((c) => c.id !== id);
    if (this.conversations.length === before) return false;
    await this.atomicWrite(this.conversationsPath, { conversations: this.conversations });
    return true;
  }

  async appendMessage(
    conversationId: string,
    message: ChatMessage,
    autoTitleFromUserMessage?: string,
  ): Promise<Conversation> {
    let conv = this.conversations.find((c) => c.id === conversationId);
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
    await this.atomicWrite(this.conversationsPath, { conversations: this.conversations });
    return conv;
  }
}
