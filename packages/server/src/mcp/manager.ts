import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { LlmProvider, McpServerInfo, McpToolInfo, ToolRisk } from '@by-assistant/shared';
import { getAgentRuntimeConfig } from '../env.js';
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

export class McpManager {
  private readonly servers = new Map<string, ManagedServer>();
  private readonly toolMap = new Map<string, RegisteredTool>();

  async initAll(disabledServerIds: Iterable<string> = []): Promise<void> {
    const disabledSet = new Set(disabledServerIds);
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
      for (const tool of entry.tools) {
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
      const mergedEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === 'string') mergedEnv[k] = v;
      }
      if (def.env) {
        Object.assign(mergedEnv, def.env);
      }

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
      managed.tools = listResp.tools.map((t) => ({
        name: t.name,
        fullName: `${def.id}__${t.name}`,
        description: t.description ?? '',
        risk: this.classifyRisk(def, t.name),
        inputSchema: (t.inputSchema as Record<string, unknown>) ?? {
          type: 'object',
          properties: {},
        },
      }));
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
        tools: entry.tools,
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
