export type ApprovalMode = 'ask' | 'auto';
export type AgentMode = 'single' | 'orchestrator';
export type LlmProvider = 'litellm' | 'copilot';
export type ToolRisk = 'read' | 'write';

export interface ModelOption {
  id: string;
  label: string;
  provider: LlmProvider;
  model: string;
}
export type NoteCategory =
  | 'local_git'
  | 'jira'
  | 'apigw'
  | 'confluence'
  | 'outlook'
  | 'services'
  | 'general';

export interface UserNote {
  id: string;
  title: string;
  category: NoteCategory;
  content: string;
  enabled: boolean;
  tags?: string[];
  source?: 'user' | 'assistant';
  pinned?: boolean;
  updatedAt: string;
}

export interface PromptTemplate {
  id: string;
  title: string;
  category?: string;
  prompt: string;
  updatedAt: string;
}

export interface AppSettings {
  systemPrompt: string;
  approvalMode: ApprovalMode;
  activeModel: string;
  agentMode?: AgentMode;
  subagentModel?: string;
  autoLearn?: boolean;
}

export type ToolCallStatus =
  | 'pending_approval'
  | 'running'
  | 'completed'
  | 'error'
  | 'rejected';

export interface ToolCallTrace {
  id: string;
  serverId: string;
  serverLabel: string;
  toolName: string;
  risk: ToolRisk;
  args: Record<string, unknown>;
  status: ToolCallStatus;
  approvalId?: string;
  result?: string;
  error?: string;
  startedAt: string;
  durationMs?: number;
  parentToolCallId?: string;
  actorModel?: string;
  subagentRole?: string;
}

export interface AskUserPrompt {
  question: string;
  context?: string;
  options?: string[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  thinkingDurationMs?: number;
  createdAt: string;
  toolCalls?: ToolCallTrace[];
  askUser?: AskUserPrompt;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface McpToolInfo {
  name: string;
  fullName: string;
  description: string;
  risk: ToolRisk;
  enabled: boolean;
  inputSchema: Record<string, unknown>;
}

export type McpServerStatus =
  | 'connected'
  | 'unconfigured'
  | 'disabled'
  | 'error'
  | 'disconnected';

export interface McpServerInfo {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  copilotAllowed: boolean;
  availableForActiveProvider: boolean;
  disabledReason?: string;
  status: McpServerStatus;
  error?: string;
  requiredEnvVars: string[];
  missingEnvVars: string[];
  tools: McpToolInfo[];
}

export type ChatStreamEvent =
  | { type: 'run_started'; runId: string; conversationId: string; messageId: string }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'promote_to_thinking' }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_start'; toolCall: ToolCallTrace }
  | {
      type: 'tool_approval_required';
      approvalId: string;
      toolCall: ToolCallTrace;
    }
  | {
      type: 'tool_approval_resolved';
      approvalId: string;
      toolCallId: string;
      decision: 'approve' | 'reject';
      reason?: string;
    }
  | {
      type: 'tool_result';
      toolCallId: string;
      status: 'completed' | 'error' | 'rejected';
      result?: string;
      error?: string;
      durationMs: number;
    }
  | { type: 'ask_user'; prompt: AskUserPrompt }
  | { type: 'done'; message: ChatMessage; conversationTitle: string }
  | { type: 'error'; error: string };

export type CredentialBackendId =
  | 'windows_credential_manager'
  | 'macos_keychain'
  | 'linux_secret_service'
  | 'encrypted_file';

export type CredentialSource = 'credential_store' | 'env' | 'none';

export type CredentialGroupId =
  | 'litellm'
  | 'jira'
  | 'confluence'
  | 'gitlab'
  | 'concourse'
  | 'opensearch'
  | 'influxdb'
  | 'outlook';

export interface CredentialFieldStatus {
  key: string;
  group: CredentialGroupId;
  label: string;
  description: string;
  sensitive: boolean;
  mcpServerId: string | null;
  source: CredentialSource;
  hasValue: boolean;
  inCredentialStore: boolean;
  inEnvFile: boolean;
  displayValue?: string;
  maskedPreview?: string;
}

export interface CredentialGroupInfo {
  id: CredentialGroupId;
  label: string;
  description: string;
  mcpServerId: string | null;
  configuredUrl?: string;
  urlEnvHint?: string;
  fields: CredentialFieldStatus[];
}

export interface CredentialsOverview {
  backendId: CredentialBackendId;
  backendLabel: string;
  isNativeOsStore: boolean;
  envFilePath: string;
  envFileExists: boolean;
  storedCount: number;
  envPlaintextCount: number;
  groups: CredentialGroupInfo[];
}
