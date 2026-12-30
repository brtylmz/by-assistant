import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { LlmProvider, McpServerInfo, McpToolInfo, ToolRisk } from '@by-assistant/shared';
import { getAgentRuntimeConfig } from '../env.js';
import { CREDENTIAL_SERVER_OWNER } from '../security/credentialManager.js';
import {
  getMissingEnvVars,
  loadMcpRegistry,
  type McpServerDefinition,
} from './registry.js';

export interface RegisteredTool {
  fullName: string;
  serverId: string;
  serverLabel: string;
  toolName: string;
  description: string;
  risk: ToolRisk;
  inputSchema: Record<string, unknown>;
}

interface ManagedServer {
  def: McpServerDefinition;
  client: Client | null;
  transport: StdioClientTransport | null;
  enabled: boolean;
  connected: boolean;
  error?: string;
  tools: McpToolInfo[];
}

function cleanInputSchema(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cleanInputSchema);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '$schema') continue;
    out[k] = cleanInputSchema(v);
  }
  return out;
}

export function buildIsolatedMcpEnv(
  serverId: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string>,
): Record<string, string> {
  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (typeof v !== 'string') continue;
    if (CREDENTIAL_SERVER_OWNER.has(k) && CREDENTIAL_SERVER_OWNER.get(k) !== serverId) {
      continue;
    }
    mergedEnv[k] = v;
  }
  if (extraEnv) {
    Object.assign(mergedEnv, extraEnv);
  }
  return mergedEnv;
}

export class McpManager {
  private readonly servers = new Map<string, ManagedServer>();
  private readonly toolMap = new Map<string, RegisteredTool>();
  private readonly disabledTools = new Set<string>();
  private toolVersion = 0;

  getToolVersion(): number {
    return this.toolVersion;
  }

  async initAll(
    disabledServerIds: Iterable<string> = [],
    disabledToolFullNames: Iterable<string> = [],
  ): Promise<void> {
    const disabledSet = new Set(disabledServerIds);
    this.disabledTools.clear();
    for (const fullName of disabledToolFullNames) {
      if (fullName) {
        this.disabledTools.add(fullName);
      }
    }

    const defs = loadMcpRegistry();
    await Promise.all(
      defs.map(async (def) => {
        if (disabledSet.has(def.id)) {
          this.servers.set(def.id, {
            def,
            client: null,
            transport: null,
            enabled: false,
            connected: false,
            tools: [],
          });
          return;
        }
        await this.connectServer(def);
      }),
    );
    this.rebuildToolIndex();
  }

  private classifyRisk(def: McpServerDefinition, toolName: string): ToolRisk {
    if (def.writeTools.includes(toolName)) return 'write';
    if (def.readTools.includes(toolName)) return 'read';
    return def.defaultRisk;
  }

  private rebuildToolIndex(): void {
    this.toolMap.clear();
    for (const entry of this.servers.values()) {
      if (!entry.enabled) continue;
      for (const tool of entry.tools) {
        if (!tool.enabled || this.disabledTools.has(tool.fullName)) continue;
        this.toolMap.set(tool.fullName, {
          fullName: tool.fullName,
          serverId: entry.def.id,
          serverLabel: entry.def.label,
          toolName: tool.name,
          description: tool.description,
          risk: tool.risk,
          inputSchema: tool.inputSchema,
        });
      }
    }
    this.toolVersion += 1;
  }

  async connectServer(def: McpServerDefinition): Promise<void> {
    const existing = this.servers.get(def.id);
    if (existing?.client) {
      await existing.client.close().catch(() => {});
    }

    const managed: ManagedServer = {
      def,
      client: null,
      transport: null,
      enabled: true,
      connected: false,
      tools: [],
    };
    this.servers.set(def.id, managed);

    try {
      const mergedEnv = buildIsolatedMcpEnv(def.id, process.env, def.env);

      const transport = new StdioClientTransport({
        command: def.command,
        args: def.args,
        env: mergedEnv,
        stderr: 'pipe',
      });

      if (transport.stderr) {
        transport.stderr.on('data', (chunk: Buffer) => {
          const msg = chunk.toString('utf8').trim();
          if (msg) {
            console.error(`[MCP:${def.id}] ${msg}`);
          }
        });
      }

      const client = new Client(
        { name: 'by-assistant-host', version: '0.1.0' },
        { capabilities: {} },
      );

      await client.connect(transport);
      const listResp = await client.listTools();

      managed.client = client;
      managed.transport = transport;
      managed.connected = true;
      managed.error = undefined;
      managed.tools = listResp.tools.map((t) => {
        const fullName = `${def.id}__${t.name}`;
        const rawSchema = (t.inputSchema as Record<string, unknown>) ?? {
          type: 'object',
          properties: {},
        };
        return {
          name: t.name,
          fullName,
          description: t.description ?? '',
          risk: this.classifyRisk(def, t.name),
          enabled: !this.disabledTools.has(fullName),
          inputSchema: cleanInputSchema(rawSchema) as Record<string, unknown>,
        };
      });
    } catch (err) {
      managed.connected = false;
      managed.error = err instanceof Error ? err.message : String(err);
      console.error(`[MCP:${def.id}] Bağlantı hatası:`, managed.error);
    }

    this.rebuildToolIndex();
  }

  async reconnectServer(serverId: string): Promise<McpServerInfo | null> {
    const existing = this.servers.get(serverId);
    if (!existing) return null;
    if (!existing.enabled) {
      return this.getServersInfo().find((s) => s.id === serverId) ?? null;
    }
    await this.connectServer(existing.def);
    return this.getServersInfo().find((s) => s.id === serverId) ?? null;
  }

  async setServerEnabled(serverId: string, enabled: boolean): Promise<McpServerInfo | null> {
    const existing = this.servers.get(serverId);
    if (!existing) return null;

    if (!enabled) {
      if (existing.client) {
        await existing.client.close().catch(() => {});
      }
      existing.client = null;
      existing.transport = null;
      existing.enabled = false;
      existing.connected = false;
      existing.error = undefined;
      existing.tools = [];
      this.rebuildToolIndex();
      return this.getServersInfo().find((s) => s.id === serverId) ?? null;
    }

    if (existing.enabled && existing.connected) {
      return this.getServersInfo().find((s) => s.id === serverId) ?? null;
    }

    await this.connectServer(existing.def);
    return this.getServersInfo().find((s) => s.id === serverId) ?? null;
  }

  isToolDisabled(fullName: string): boolean {
    return this.disabledTools.has(fullName);
  }

  setToolEnabled(serverId: string, toolName: string, enabled: boolean): boolean {
    const entry = this.servers.get(serverId);
    const tool = entry?.tools.find((t) => t.name === toolName);
    if (!tool) return false;

    if (enabled) {
      this.disabledTools.delete(tool.fullName);
    } else {
      this.disabledTools.add(tool.fullName);
    }
    tool.enabled = enabled;
    this.rebuildToolIndex();
    return true;
  }

  setServerToolsEnabled(serverId: string, enabled: boolean): string[] | null {
    const entry = this.servers.get(serverId);
    if (!entry) return null;

    const fullNames = entry.tools.map((t) => t.fullName);
    for (const tool of entry.tools) {
      if (enabled) {
        this.disabledTools.delete(tool.fullName);
      } else {
        this.disabledTools.add(tool.fullName);
      }
      tool.enabled = enabled;
    }
    this.rebuildToolIndex();
    return fullNames;
  }

  getServersInfo(options?: {
    activeProvider?: LlmProvider;
    copilotAllowedIds?: Set<string>;
  }): McpServerInfo[] {
    const activeProvider = options?.activeProvider ?? 'litellm';
    const allowedSet = options?.copilotAllowedIds;

    const list: McpServerInfo[] = [];
    for (const entry of this.servers.values()) {
      const missingEnvVars = getMissingEnvVars(entry.def);
      const copilotAllowed = allowedSet ? allowedSet.has(entry.def.id) : true;
      const availableForActiveProvider =
        entry.enabled && (activeProvider !== 'copilot' || copilotAllowed);

      let status: McpServerInfo['status'];
      let disabledReason: string | undefined;

      if (!entry.enabled) {
        status = 'disabled';
        disabledReason = 'Kullanıcı tarafından kapatıldı';
      } else if (entry.error) {
        status = 'error';
      } else if (!entry.connected) {
        status = 'disconnected';
      } else if (missingEnvVars.length > 0) {
        status = 'unconfigured';
      } else {
        status = 'connected';
      }

      if (entry.enabled && activeProvider === 'copilot' && !copilotAllowed) {
        disabledReason =
          'Copilot (harici bulut) modeli seçiliyken güvenlik nedeniyle kapalı; Copilot Erişimi ile açılabilir.';
      }

      list.push({
        id: entry.def.id,
        label: entry.def.label,
        description: entry.def.description,
        enabled: entry.enabled,
        copilotAllowed,
        availableForActiveProvider,
        disabledReason,
        status,
        error: entry.error,
        requiredEnvVars: entry.def.requiredEnvVars,
        missingEnvVars,
        tools: entry.tools.map((t) => ({
          ...t,
          enabled: !this.disabledTools.has(t.fullName),
        })),
      });
    }
    return list;
  }

  getServerDefinitions(filterIds?: Set<string>): McpServerDefinition[] {
    const defs: McpServerDefinition[] = [];
    for (const entry of this.servers.values()) {
      if (!entry.enabled) continue;
      if (filterIds && !filterIds.has(entry.def.id)) continue;
      defs.push(entry.def);
    }
    return defs;
  }

  getCopilotServerDefinitions(
    filterIds?: Set<string>,
  ): Array<McpServerDefinition & { enabledTools?: string[] }> {
    const defs: Array<McpServerDefinition & { enabledTools?: string[] }> = [];
    for (const entry of this.servers.values()) {
      if (!entry.enabled) continue;
      if (filterIds && !filterIds.has(entry.def.id)) continue;

      const ownedCreds: Record<string, string> = {};
      for (const [key, ownerId] of CREDENTIAL_SERVER_OWNER.entries()) {
        if (ownerId !== entry.def.id) continue;
        const val = process.env[key];
        if (typeof val === 'string' && val.length > 0) {
          ownedCreds[key] = val;
        }
      }
      const mergedEnv = { ...ownedCreds, ...(entry.def.env ?? {}) };
      const baseDef: McpServerDefinition =
        Object.keys(mergedEnv).length > 0 ? { ...entry.def, env: mergedEnv } : { ...entry.def };

      if (entry.tools.length === 0) {
        defs.push(baseDef);
        continue;
      }

      const enabledToolNames = entry.tools
        .filter((t) => !this.disabledTools.has(t.fullName))
        .map((t) => t.name);

      if (enabledToolNames.length === entry.tools.length) {
        defs.push(baseDef);
      } else {
        defs.push({ ...baseDef, enabledTools: enabledToolNames });
      }
    }
    return defs;
  }

  getTool(fullName: string): RegisteredTool | undefined {
    return this.toolMap.get(fullName);
  }

  getAllTools(): RegisteredTool[] {
    return Array.from(this.toolMap.values());
  }

  async callTool(
    fullName: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<{ text: string; isError: boolean }> {
    if (this.disabledTools.has(fullName)) {
      return {
        text: `Bu MCP aracı kullanıcı tarafından devre dışı bırakıldı: ${fullName}`,
        isError: true,
      };
    }

    const reg = this.toolMap.get(fullName);
    if (!reg) {
      return { text: `Bilinmeyen MCP aracı: ${fullName}`, isError: true };
    }
    const server = this.servers.get(reg.serverId);
    if (!server?.client || !server.connected) {
      return {
        text: `MCP sunucusu (${reg.serverId}) bağlı değil.`,
        isError: true,
      };
    }

    const timeout = options?.timeoutMs ?? getAgentRuntimeConfig().mcpToolTimeoutMs;
    const result = await server.client.callTool(
      {
        name: reg.toolName,
        arguments: args,
      },
      undefined,
      {
        timeout,
        signal: options?.signal,
      },
    );

    const contentArr = Array.isArray(result.content) ? result.content : [];
    const textParts = contentArr.map((item) => {
      if (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string') {
        return item.text;
      }
      return JSON.stringify(item);
    });

    return {
      text: textParts.join('\n') || '(boş çıktı)',
      isError: Boolean(result.isError),
    };
  }

  async closeAll(): Promise<void> {
    await Promise.all(
      Array.from(this.servers.values()).map(async (s) => {
        if (s.client) {
          await s.client.close().catch(() => {});
        }
      }),
    );
  }
}
