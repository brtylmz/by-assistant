import type {
  AppSettings,
  ChatStreamEvent,
  Conversation,
  ConversationSummary,
  CredentialsOverview,
  LlmProvider,
  McpServerInfo,
  ModelOption,
  NoteCategory,
  PromptTemplate,
  UserNote,
} from '@by-assistant/shared';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      if (text) msg = text.slice(0, 200);
    }
    throw new Error(msg);
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export interface ModelsResponse {
  models: string[];
  modelOptions: ModelOption[];
  source: 'litellm' | 'fallback';
  configured: boolean;
  defaultModel: string;
  providers: {
    litellm: { configured: boolean; models: string[] };
    copilot: { enabled: boolean; available: boolean; cliPath: string | null; models: string[] };
  };
}

export async function getModels(): Promise<ModelsResponse> {
  return fetchJson('/api/models');
}

export async function getConversations(): Promise<ConversationSummary[]> {
  const res = await fetchJson<{ conversations: ConversationSummary[] }>('/api/conversations');
  return res.conversations;
}

export async function createConversation(title?: string): Promise<Conversation> {
  const res = await fetchJson<{ conversation: Conversation }>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ title }),
  });
  return res.conversation;
}

export async function getConversation(id: string): Promise<Conversation> {
  const res = await fetchJson<{ conversation: Conversation }>(
    `/api/conversations/${encodeURIComponent(id)}`,
  );
  return res.conversation;
}

export async function deleteConversation(id: string): Promise<void> {
  await fetchJson(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function getSettings(): Promise<{
  settings: AppSettings;
  defaultSystemPrompt: string;
}> {
  return fetchJson('/api/settings');
}

export async function updateSettings(
  patch: Partial<AppSettings> & { resetSystemPrompt?: boolean },
): Promise<AppSettings> {
  const res = await fetchJson<{ settings: AppSettings }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
  return res.settings;
}

export async function getNotes(): Promise<UserNote[]> {
  const res = await fetchJson<{ notes: UserNote[] }>('/api/notes');
  return res.notes;
}

export async function createNote(input: {
  title: string;
  category: NoteCategory;
  content: string;
  enabled?: boolean;
  tags?: string[];
  pinned?: boolean;
  source?: 'user' | 'assistant';
}): Promise<UserNote> {
  const res = await fetchJson<{ note: UserNote }>('/api/notes', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.note;
}

export async function updateNote(
  id: string,
  patch: Partial<Omit<UserNote, 'id' | 'updatedAt'>>,
): Promise<UserNote> {
  const res = await fetchJson<{ note: UserNote }>(
    `/api/notes/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    },
  );
  return res.note;
}

export async function deleteNote(id: string): Promise<void> {
  await fetchJson(`/api/notes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function getTemplates(): Promise<PromptTemplate[]> {
  const res = await fetchJson<{ templates: PromptTemplate[] }>('/api/templates');
  return res.templates;
}

export async function createTemplate(input: {
  title: string;
  category?: string;
  prompt: string;
}): Promise<PromptTemplate> {
  const res = await fetchJson<{ template: PromptTemplate }>('/api/templates', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.template;
}

export async function updateTemplate(
  id: string,
  patch: Partial<Pick<PromptTemplate, 'title' | 'category' | 'prompt'>>,
): Promise<PromptTemplate> {
  const res = await fetchJson<{ template: PromptTemplate }>(
    `/api/templates/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    },
  );
  return res.template;
}

export async function deleteTemplate(id: string): Promise<void> {
  await fetchJson(`/api/templates/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function getMcpServers(): Promise<{
  activeProvider: LlmProvider;
  servers: McpServerInfo[];
}> {
  return fetchJson<{ activeProvider: LlmProvider; servers: McpServerInfo[] }>(
    '/api/mcp/servers',
  );
}

export async function reconnectMcpServer(id: string): Promise<McpServerInfo> {
  const res = await fetchJson<{ server: McpServerInfo }>(
    `/api/mcp/servers/${encodeURIComponent(id)}/reconnect`,
    { method: 'POST' },
  );
  return res.server;
}

export async function toggleMcpServer(
  id: string,
  enabled: boolean,
): Promise<McpServerInfo> {
  const res = await fetchJson<{ server: McpServerInfo }>(
    `/api/mcp/servers/${encodeURIComponent(id)}/toggle`,
    {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    },
  );
  return res.server;
}

export async function toggleAllMcpServers(
  enabled: boolean,
): Promise<McpServerInfo[]> {
  const res = await fetchJson<{ servers: McpServerInfo[] }>(
    '/api/mcp/servers/toggle-all',
    {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    },
  );
  return res.servers;
}

export async function toggleMcpTool(
  serverId: string,
  toolName: string,
  enabled: boolean,
): Promise<McpServerInfo> {
  const res = await fetchJson<{ server: McpServerInfo }>(
    `/api/mcp/servers/${encodeURIComponent(serverId)}/tools/${encodeURIComponent(toolName)}/toggle`,
    {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    },
  );
  return res.server;
}

export async function toggleAllMcpServerTools(
  serverId: string,
  enabled: boolean,
): Promise<McpServerInfo> {
  const res = await fetchJson<{ server: McpServerInfo }>(
    `/api/mcp/servers/${encodeURIComponent(serverId)}/tools/toggle-all`,
    {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    },
  );
  return res.server;
}

export async function setMcpCopilotAccess(
  id: string,
  allowed: boolean,
): Promise<McpServerInfo> {
  const res = await fetchJson<{ server: McpServerInfo }>(
    `/api/mcp/servers/${encodeURIComponent(id)}/copilot-access`,
    {
      method: 'PUT',
      body: JSON.stringify({ allowed }),
    },
  );
  return res.server;
}

export async function getCredentials(): Promise<CredentialsOverview> {
  return fetchJson<CredentialsOverview>('/api/credentials');
}

export async function saveCredentials(entries: Record<string, string>): Promise<{
  savedKeys: string[];
  reconnectedServers: string[];
  overview: CredentialsOverview;
}> {
  return fetchJson('/api/credentials', {
    method: 'PUT',
    body: JSON.stringify({ entries }),
  });
}

export async function deleteCredential(key: string): Promise<{
  deleted: boolean;
  reconnectedServers: string[];
  overview: CredentialsOverview;
}> {
  return fetchJson(`/api/credentials/${encodeURIComponent(key)}`, {
    method: 'DELETE',
  });
}

export async function importCredentialsFromEnv(scrubEnvFile = true): Promise<{
  importedKeys: string[];
  scrubbedKeys: string[];
  reconnectedServers: string[];
  overview: CredentialsOverview;
}> {
  return fetchJson('/api/credentials/import-env', {
    method: 'POST',
    body: JSON.stringify({ scrubEnvFile }),
  });
}

export async function submitApproval(
  runId: string,
  payload: {
    approvalId: string;
    decision: 'approve' | 'reject';
    reason?: string;
    switchToAuto?: boolean;
  },
): Promise<void> {
  await fetchJson(`/api/chat/${encodeURIComponent(runId)}/approve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function cancelChatRun(runId: string): Promise<void> {
  await fetchJson(`/api/chat/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
  });
}

export async function streamChat(
  payload: {
    conversationId: string;
    message: string;
    model?: string;
    editFromMessageId?: string;
    editFromIndex?: number;
  },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  if (!res.body) {
    throw new Error('SSE yanıt akışı başlatılamadı.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const handleChunk = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const raw = trimmed.slice(5).trim();
    if (!raw) return;
    try {
      const event = JSON.parse(raw) as ChatStreamEvent;
      onEvent(event);
    } catch {
      // ignore malformed lines
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      handleChunk(line);
      idx = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) {
      handleChunk(line);
    }
  }
}
