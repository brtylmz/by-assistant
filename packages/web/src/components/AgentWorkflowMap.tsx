import type {
  AgentMode,
  ApprovalMode,
  ChatMessage,
  ConversationSummary,
  LlmProvider,
  McpServerInfo,
  ToolCallTrace,
} from '@by-assistant/shared';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Ban,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Database,
  FileCode2,
  FolderOpen,
  GitBranch,
  GitFork,
  Globe,
  Info,
  LayoutDashboard,
  Loader2,
  Mail,
  Maximize2,
  MessageSquare,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Play,
  PlayCircle,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
  XCircle,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyReplayStep,
  buildWorkflowMapSnapshot,
  createDemoToolCalls,
  extractToolCallsForScope,
  HUB_RADIUS,
  summarizeToolCall,
  type LlmPhase,
  type MapNodeStatus,
  type MapScope,
  type MapToolNode,
} from '../workflowMap.js';
import { ApprovalCard } from './ApprovalCard.js';

interface AgentWorkflowMapProps {
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  messages: ChatMessage[];
  streamingMessage: ChatMessage | null;
  pendingApproval: { approvalId: string; toolCall: ToolCallTrace } | null;
  isBusy: boolean;
  errorBanner: string | null;
  runningConversationIds: Set<string>;
  approvalPendingConversationIds: Set<string>;
  servers: McpServerInfo[];
  activeProvider: LlmProvider;
  activeModel: string;
  agentMode?: AgentMode;
  subagentModel?: string;
  approvalMode: ApprovalMode;
  activeNotesCount: number;
  onSelectConversation: (id: string) => void;
  onBackToChat: () => void;
  onSendMessage: (text: string) => void;
  onStopRun: () => void;
  onApprovalDecision: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
  onOpenNotesModal: () => void;
  onOpenMcpModal: () => void;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
  onToggleMcpTool?: (serverId: string, toolName: string, enabled: boolean) => Promise<void>;
}

const NODE_ICON_META: Record<
  string,
  { icon: typeof Cpu; accentText: string; accentBg: string }
> = {
  filesystem: { icon: FolderOpen, accentText: 'text-sky-300', accentBg: 'bg-sky-500/15' },
  terminal: { icon: Terminal, accentText: 'text-teal-300', accentBg: 'bg-teal-500/15' },
  browser: { icon: Globe, accentText: 'text-pink-300', accentBg: 'bg-pink-500/15' },
  desktop: { icon: Monitor, accentText: 'text-indigo-300', accentBg: 'bg-indigo-500/15' },
  copilot: { icon: Sparkles, accentText: 'text-sky-300', accentBg: 'bg-sky-500/15' },
  jira: { icon: LayoutDashboard, accentText: 'text-blue-300', accentBg: 'bg-blue-500/15' },
  confluence: { icon: BookOpen, accentText: 'text-indigo-300', accentBg: 'bg-indigo-500/15' },
  gitlab: { icon: GitBranch, accentText: 'text-orange-300', accentBg: 'bg-orange-500/15' },
  concourse: { icon: PlayCircle, accentText: 'text-lime-300', accentBg: 'bg-lime-500/15' },
  opensearch: { icon: Search, accentText: 'text-emerald-300', accentBg: 'bg-emerald-500/15' },
  influxdb: { icon: Database, accentText: 'text-cyan-300', accentBg: 'bg-cyan-500/15' },
  outlook: { icon: Mail, accentText: 'text-sky-300', accentBg: 'bg-sky-500/15' },
  memory: { icon: Brain, accentText: 'text-amber-300', accentBg: 'bg-amber-500/15' },
  model: { icon: Cpu, accentText: 'text-cyan-300', accentBg: 'bg-cyan-500/15' },
  guard: { icon: ShieldCheck, accentText: 'text-emerald-300', accentBg: 'bg-emerald-500/15' },
  subagent: { icon: GitFork, accentText: 'text-violet-300', accentBg: 'bg-violet-500/15' },
};

function getNodeIconMeta(id: string) {
  return (
    NODE_ICON_META[id] ?? {
      icon: FileCode2,
      accentText: 'text-zinc-300',
      accentBg: 'bg-zinc-700/40',
    }
  );
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatJsonPretty(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function phaseMeta(phase: LlmPhase): {
  label: string;
  pillClass: string;
  dotClass: string;
  auraColor: string;
  ringColor: string;
} {
  switch (phase) {
    case 'calling_tools':
      return {
        label: 'Araçlar Çalışıyor',
        pillClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
        dotClass: 'bg-emerald-400 animate-pulse',
        auraColor: 'rgba(16, 185, 129, 0.22)',
        ringColor: 'border-emerald-400/70 shadow-[0_0_55px_rgba(16,185,129,0.28)]',
      };
    case 'waiting_approval':
      return {
        label: 'Onay Bekleniyor',
        pillClass: 'border-amber-500/45 bg-amber-500/15 text-amber-200',
        dotClass: 'bg-amber-400 animate-pulse',
        auraColor: 'rgba(245, 158, 11, 0.2)',
        ringColor: 'border-amber-400/70 shadow-[0_0_55px_rgba(245,158,11,0.25)]',
      };
    case 'thinking':
    case 'streaming':
      return {
        label: phase === 'streaming' ? 'Yanıt Üretiliyor' : 'Planlanıyor',
        pillClass: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
        dotClass: 'bg-cyan-400 animate-pulse',
        auraColor: 'rgba(6, 182, 212, 0.2)',
        ringColor: 'border-cyan-400/70 shadow-[0_0_55px_rgba(6,182,212,0.28)]',
      };
    case 'error':
      return {
        label: 'Hata Oluştu',
        pillClass: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
        dotClass: 'bg-rose-400',
        auraColor: 'rgba(244, 63, 94, 0.16)',
        ringColor: 'border-rose-400/60 shadow-[0_0_45px_rgba(244,63,94,0.22)]',
      };
    case 'completed':
      return {
        label: 'Tur Tamamlandı',
        pillClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
        dotClass: 'bg-emerald-400',
        auraColor: 'rgba(16, 185, 129, 0.13)',
        ringColor: 'border-emerald-500/50 shadow-[0_0_40px_rgba(16,185,129,0.18)]',
      };
    default:
      return {
        label: 'Hazır · Beklemede',
        pillClass: 'border-zinc-700/80 bg-zinc-900/80 text-zinc-300',
        dotClass: 'bg-zinc-400',
        auraColor: 'rgba(14, 165, 233, 0.12)',
        ringColor: 'border-cyan-500/40 shadow-[0_0_45px_rgba(14,165,233,0.16)]',
      };
  }
}

function cardToneClasses(status: MapNodeStatus, isSelected: boolean, isHovered: boolean): string {
  const focusRing = isSelected
    ? 'ring-2 ring-cyan-400/70'
    : isHovered
      ? 'ring-1 ring-zinc-500/70'
      : '';

  switch (status) {
    case 'running':
      return `border-emerald-400/80 bg-emerald-950/60 shadow-[0_0_28px_rgba(16,185,129,0.28)] ${focusRing}`;
    case 'pending_approval':
      return `border-amber-400/75 bg-amber-950/50 shadow-[0_0_24px_rgba(245,158,11,0.24)] ${focusRing}`;
    case 'completed':
      return `border-emerald-500/50 bg-zinc-900/92 shadow-[0_0_18px_rgba(16,185,129,0.14)] ${focusRing}`;
    case 'error':
      return `border-rose-500/65 bg-rose-950/45 shadow-[0_0_20px_rgba(244,63,94,0.2)] ${focusRing}`;
    case 'rejected':
      return `border-amber-500/40 bg-zinc-900/85 ${focusRing}`;
    case 'disabled':
      return `border-zinc-800/70 bg-zinc-950/55 opacity-60 ${focusRing}`;
    default:
      return `border-zinc-800/90 bg-zinc-900/82 hover:border-zinc-700 ${focusRing}`;
  }
}

function portColor(status: MapNodeStatus): string {
  switch (status) {
    case 'running':
      return 'bg-emerald-300 shadow-[0_0_10px_#34d399]';
    case 'pending_approval':
      return 'bg-amber-300 shadow-[0_0_10px_#f59e0b]';
    case 'completed':
      return 'bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.75)]';
    case 'error':
      return 'bg-rose-400 shadow-[0_0_8px_rgba(244,63,94,0.7)]';
    case 'rejected':
      return 'bg-amber-400/80';
    case 'disabled':
      return 'bg-zinc-700';
    default:
      return 'bg-zinc-500';
  }
}

function StatusTinyIcon({ status }: { status: MapNodeStatus }) {
  switch (status) {
    case 'running':
      return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-300" />;
    case 'pending_approval':
      return <Clock className="h-3.5 w-3.5 shrink-0 text-amber-300" />;
    case 'completed':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
    case 'error':
      return <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />;
    case 'rejected':
      return <Ban className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
    default:
      return null;
  }
}

function CopyMiniButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 transition hover:border-zinc-600 hover:text-white"
    >
      {copied ? <Check className="h-2.5 w-2.5 text-emerald-400" /> : <Copy className="h-2.5 w-2.5" />}
      {label ? (copied ? 'Kopyalandı' : label) : copied ? 'Tamam' : 'Kopyala'}
    </button>
  );
}

export function AgentWorkflowMap({
  conversations,
  activeConversationId,
  messages,
  streamingMessage,
  pendingApproval,
  isBusy,
  errorBanner,
  runningConversationIds,
  approvalPendingConversationIds,
  servers,
  activeProvider,
  activeModel,
  agentMode = 'single',
  subagentModel = '',
  approvalMode,
  activeNotesCount,
  onSelectConversation,
  onBackToChat,
  onSendMessage,
  onStopRun,
  onApprovalDecision,
  onOpenNotesModal,
  onOpenMcpModal,
  onChangeApprovalMode,
  onToggleMcpTool,
}: AgentWorkflowMapProps) {
  const [scope, setScope] = useState<MapScope>('turn');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [togglingToolKey, setTogglingToolKey] = useState<string | null>(null);
  const [demoActive, setDemoActive] = useState(false);
  const [quickPrompt, setQuickPrompt] = useState('');

  // Pan & zoom state
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 1080, height: 640 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panDragRef = useRef<{
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  const demoCalls = useMemo(() => createDemoToolCalls(), []);

  // Measure viewport to auto-fit graph cleanly
  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hasStreamingMessage = Boolean(streamingMessage);
  const streamingToolCalls = streamingMessage?.toolCalls;
  const isStreamingText = Boolean(streamingMessage?.content);

  const realCalls = useMemo(
    () => extractToolCallsForScope(messages, streamingMessage, scope),
    // Only recompute when toolCalls change or streaming starts/stops, not on every text_delta append
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messages, streamingToolCalls, hasStreamingMessage, scope],
  );

  // Auto-stop demo preview when a real run starts or real calls appear
  useEffect(() => {
    if (demoActive && (isBusy || hasStreamingMessage)) {
      setDemoActive(false);
      setReplayIndex(null);
    }
  }, [demoActive, isBusy, hasStreamingMessage]);

  const baseCalls = demoActive && !isBusy ? demoCalls : realCalls;
  const displayedCalls = useMemo(
    () => applyReplayStep(baseCalls, replayIndex),
    [baseCalls, replayIndex],
  );

  // Drive replay / demo step timer
  useEffect(() => {
    if (replayIndex === null) return;
    if (baseCalls.length === 0) {
      setReplayIndex(null);
      return;
    }
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        if (prev === null) return null;
        if (prev + 1 >= baseCalls.length) {
          return null;
        }
        return prev + 1;
      });
    }, 1350);
    return () => window.clearInterval(timer);
  }, [replayIndex, baseCalls.length]);

  const snapshot = useMemo(
    () =>
      buildWorkflowMapSnapshot({
        servers,
        calls: displayedCalls,
        activeProvider,
        activeModel,
        agentMode,
        subagentModel,
        approvalMode,
        isBusy: isBusy || (demoActive && replayIndex !== null),
        isStreamingText,
        hasPendingApproval: Boolean(pendingApproval),
        activeNotesCount,
        hasError: Boolean(errorBanner),
      }),
    [
      servers,
      displayedCalls,
      activeProvider,
      activeModel,
      agentMode,
      subagentModel,
      approvalMode,
      isBusy,
      demoActive,
      replayIndex,
      isStreamingText,
      pendingApproval,
      activeNotesCount,
      errorBanner,
    ],
  );

  // Compute responsive auto-fit scale
  const fitScale = useMemo(() => {
    const padX = 48;
    const padY = 128; // leave breathing room for top HUD and bottom dock
    const availW = Math.max(320, stageSize.width - padX);
    const availH = Math.max(260, stageSize.height - padY);
    const raw = Math.min(availW / snapshot.canvasWidth, availH / snapshot.canvasHeight);
    return Math.min(1.08, Math.max(0.45, raw));
  }, [stageSize.width, stageSize.height, snapshot.canvasWidth, snapshot.canvasHeight]);

  const effectiveScale = fitScale * zoom;

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest('[data-map-scroll="true"]')) {
      return;
    }
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    setZoom((prev) => Math.min(2, Math.max(0.5, Number((prev * factor).toFixed(2)))));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('[data-map-interactive="true"]')) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag) return;
    setPan({
      x: drag.origPanX + (e.clientX - drag.startX),
      y: drag.origPanY + (e.clientY - drag.startY),
    });
  };

  const handlePointerUp = () => {
    panDragRef.current = null;
  };

  const handleSelectNode = (nodeId: string, callId?: string) => {
    setSelectedNodeId(nodeId);
    setSelectedCallId(callId ?? null);
    setInspectorOpen(true);
  };

  const handleStartReplay = () => {
    if (replayIndex !== null) {
      setReplayIndex(null);
      return;
    }
    if (baseCalls.length === 0) {
      setDemoActive(true);
      setReplayIndex(0);
      return;
    }
    setReplayIndex(0);
  };

  const handleToggleDemo = () => {
    if (demoActive) {
      setDemoActive(false);
      setReplayIndex(null);
      return;
    }
    setDemoActive(true);
    setReplayIndex(0);
  };

  const submitQuickPrompt = () => {
    const trimmed = quickPrompt.trim();
    if (!trimmed || isBusy) return;
    setDemoActive(false);
    setReplayIndex(null);
    setQuickPrompt('');
    onSendMessage(trimmed);
  };

  const selectedNode: MapToolNode | null =
    selectedNodeId && selectedNodeId !== 'hub'
      ? (snapshot.nodes.find((n) => n.id === selectedNodeId) ?? null)
      : null;

  const selectedServer = selectedNode
    ? (servers.find((s) => s.id === selectedNode.id) ?? null)
    : null;

  const phase = phaseMeta(snapshot.llmPhase);
  const completedNodesCount = snapshot.nodes.filter(
    (n) => n.wing !== 'top' && n.calls.length > 0,
  ).length;
  const shouldShowPillByDefault = (node: MapToolNode): boolean => {
    if (!node.summary) return false;
    if (
      node.status === 'running' ||
      node.status === 'pending_approval' ||
      node.status === 'error' ||
      node.isMostRecent ||
      hoveredNodeId === node.id ||
      selectedNodeId === node.id
    ) {
      return true;
    }
    if ((demoActive || replayIndex !== null) && node.calls.length > 0) {
      return true;
    }
    return completedNodesCount <= 3 && node.status === 'completed';
  };

  const latestCompletedCall =
    snapshot.orderedCalls.find((c) => c.status === 'running') ??
    snapshot.orderedCalls[snapshot.orderedCalls.length - 1] ??
    null;

  return (
    <div className="map-dot-canvas relative flex min-h-0 flex-1 flex-col overflow-hidden text-zinc-100 select-none">
      {/* Ambient radial glow reflecting live LLM phase */}
      <div
        className="pointer-events-none absolute inset-0 transition-all duration-700"
        style={{
          background: `radial-gradient(circle at 50% 46%, ${phase.auraColor}, transparent 42%)`,
        }}
      />

      {/* Top Floating HUD */}
      <div
        data-map-interactive="true"
        className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-950/75 px-4 py-2.5 backdrop-blur-md"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/90 px-2 py-1">
            <MessageSquare className="h-3.5 w-3.5 text-cyan-400" />
            <select
              value={activeConversationId ?? ''}
              onChange={(e) => {
                if (e.target.value) {
                  setDemoActive(false);
                  setReplayIndex(null);
                  onSelectConversation(e.target.value);
                }
              }}
              aria-label="Sohbet seç"
              className="max-w-[200px] truncate bg-transparent text-xs font-medium text-zinc-100 outline-none"
            >
              {conversations.length === 0 ? (
                <option value="" className="bg-zinc-900 text-zinc-300">
                  Yeni Sohbet
                </option>
              ) : (
                conversations.map((c) => {
                  const isRun = runningConversationIds.has(c.id);
                  const isAppr = approvalPendingConversationIds.has(c.id);
                  const prefix = isAppr ? '⚠ ' : isRun ? '● ' : '';
                  return (
                    <option key={c.id} value={c.id} className="bg-zinc-900 text-zinc-100">
                      {prefix}
                      {c.title}
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900/90 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setScope('turn');
                setReplayIndex(null);
              }}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                scope === 'turn'
                  ? 'bg-cyan-600/90 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Son Tur
            </button>
            <button
              type="button"
              onClick={() => {
                setScope('conversation');
                setReplayIndex(null);
              }}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                scope === 'conversation'
                  ? 'bg-cyan-600/90 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Tüm Sohbet
            </button>
          </div>

          {snapshot.orchestratorMode && activeProvider === 'litellm' && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-200">
              <GitFork className="h-3.5 w-3.5 text-violet-300" />
              <span>
                Orkestratör · {activeModel} → {subagentModel.trim() || activeModel}
              </span>
            </span>
          )}

          {realCalls.length > 0 && !demoActive ? (
            <button
              type="button"
              onClick={handleStartReplay}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                replayIndex !== null
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              {replayIndex !== null ? (
                <>
                  <Square className="h-3 w-3 fill-current" />
                  Oynatmayı Durdur
                </>
              ) : (
                <>
                  <Play className="h-3 w-3 fill-current" />
                  Tekrar Oynat ({realCalls.length})
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleDemo}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                demoActive
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              {demoActive ? (
                <>
                  <X className="h-3 w-3" />
                  Demoyu Kapat
                </>
              ) : (
                <>
                  <Activity className="h-3.5 w-3.5" />
                  Demo Önizleme
                </>
              )}
            </button>
          )}

          <div
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${phase.pillClass}`}
          >
            <span className={`h-2 w-2 rounded-full ${phase.dotClass}`} />
            <span>
              {snapshot.activeRunningCount > 0
                ? `${snapshot.activeRunningCount} araç aktif`
                : phase.label}
            </span>
            {demoActive && <span className="text-amber-300">(Demo)</span>}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-900/90">
            <button
              type="button"
              title="Uzaklaştır"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.12).toFixed(2))))}
              className="p-1.5 text-zinc-400 transition hover:text-white"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="w-11 text-center font-mono text-[11px] text-zinc-300">
              {Math.round(effectiveScale * 100)}%
            </span>
            <button
              type="button"
              title="Yakınlaştır"
              onClick={() => setZoom((z) => Math.min(2, Number((z + 0.12).toFixed(2))))}
              className="p-1.5 text-zinc-400 transition hover:text-white"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Ekrana sığdır"
              onClick={resetView}
              className="border-l border-zinc-800 p-1.5 text-zinc-400 transition hover:text-white"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            title="Detay panelini aç/kapat"
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              inspectorOpen
                ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                : 'border-zinc-800 bg-zinc-900/90 text-zinc-300 hover:text-white'
            }`}
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Detay</span>
          </button>

          <button
            type="button"
            onClick={onBackToChat}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-cyan-500/50 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Sohbete Dön
          </button>
        </div>
      </div>

      {/* Main Canvas + Optional Slide-Over Inspector */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={stageContainerRef}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="relative flex min-h-0 flex-1 cursor-grab items-center justify-center overflow-hidden active:cursor-grabbing"
        >
          {/* Centered Virtual Coordinate Stage */}
          <div
            style={{
              width: snapshot.canvasWidth,
              height: snapshot.canvasHeight,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${effectiveScale})`,
              transformOrigin: 'center center',
            }}
            className="relative shrink-0 transition-transform duration-75"
          >
            {/* SVG Connections Layer */}
            <svg
              width={snapshot.canvasWidth}
              height={snapshot.canvasHeight}
              viewBox={`0 0 ${snapshot.canvasWidth} ${snapshot.canvasHeight}`}
              className="pointer-events-none absolute inset-0 overflow-visible"
            >
              <defs>
                <filter id="glow-emerald" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="4.5" result="coloredBlur" />
                  <feMerge>
                    <feMergeNode in="coloredBlur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                <filter id="glow-amber" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="4" result="coloredBlur" />
                  <feMerge>
                    <feMergeNode in="coloredBlur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                <filter id="glow-rose" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="3.5" result="coloredBlur" />
                  <feMerge>
                    <feMergeNode in="coloredBlur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                <filter id="glow-cyan" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="3.5" result="coloredBlur" />
                  <feMerge>
                    <feMergeNode in="coloredBlur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                <radialGradient id="hub-aura-svg" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor={phase.auraColor} />
                  <stop offset="100%" stopColor="rgba(0,0,0,0)" />
                </radialGradient>
              </defs>

              {/* Soft hub backdrop circle */}
              <circle
                cx={snapshot.hubCenter.x}
                cy={snapshot.hubCenter.y}
                r={195}
                fill="url(#hub-aura-svg)"
              />

              {/* Subtle wing guide labels */}
              <text
                x={162}
                y={Math.max(46, snapshot.hubCenter.y - 255)}
                textAnchor="middle"
                fill="rgba(148,163,184,0.48)"
                fontSize="11"
                fontWeight="600"
                letterSpacing="1.6"
              >
                LOKAL ARAÇLAR
              </text>
              <text
                x={snapshot.canvasWidth - 162}
                y={Math.max(46, snapshot.hubCenter.y - 295)}
                textAnchor="middle"
                fill="rgba(148,163,184,0.48)"
                fontSize="11"
                fontWeight="600"
                letterSpacing="1.6"
              >
                KURUMSAL MCP
              </text>

              {snapshot.nodes.map((node) => {
                const isHighlighted = hoveredNodeId === node.id || selectedNodeId === node.id;
                const isRunning = node.status === 'running';
                const isCompleted = node.status === 'completed';
                const isPending = node.status === 'pending_approval';
                const isError = node.status === 'error';
                const isDisabled = node.status === 'disabled';

                const isTopModel = node.id === 'model';
                const strokeBase = isRunning
                  ? '#34d399'
                  : isPending
                    ? '#f59e0b'
                    : isError
                      ? '#f43f5e'
                      : isCompleted && !isTopModel
                        ? '#10b981'
                        : isTopModel
                          ? '#22d3ee'
                          : isHighlighted
                            ? '#71717a'
                            : isDisabled
                              ? '#27272a'
                              : '#3f3f46';

                const opacity = isRunning || isPending || isError || node.isMostRecent
                  ? 1
                  : isCompleted
                    ? 0.85
                    : isHighlighted
                      ? 0.9
                      : isDisabled
                        ? 0.35
                        : 0.58;

                const glowFilter = isRunning
                  ? 'url(#glow-emerald)'
                  : isPending
                    ? 'url(#glow-amber)'
                    : isError
                      ? 'url(#glow-rose)'
                      : isTopModel && isBusy
                        ? 'url(#glow-cyan)'
                        : isCompleted && node.isMostRecent
                          ? 'url(#glow-emerald)'
                          : undefined;

                return (
                  <g key={`edge-${node.id}`} style={{ opacity }}>
                    {/* Soft glow halo under active / visited emerald paths */}
                    {(isRunning || (isCompleted && !isTopModel) || isPending || isError) && (
                      <path
                        d={node.curvePath}
                        fill="none"
                        stroke={strokeBase}
                        strokeWidth={isRunning ? 8 : isPending || node.isMostRecent ? 5.5 : 4}
                        strokeOpacity={isRunning ? 0.25 : 0.14}
                        strokeLinecap="round"
                      />
                    )}

                    {/* Primary Bézier path */}
                    <path
                      d={node.curvePath}
                      fill="none"
                      stroke={strokeBase}
                      strokeWidth={
                        isRunning
                          ? 3
                          : isPending || isError || node.isMostRecent
                            ? 2.4
                            : isCompleted || isHighlighted
                              ? 2
                              : 1.5
                      }
                      strokeDasharray={
                        isDisabled
                          ? '4 6'
                          : node.wing === 'top' && !isRunning
                            ? '5 5'
                            : undefined
                      }
                      strokeLinecap="round"
                      filter={glowFilter}
                    />

                    {/* Animated streaming dash overlay when actively running */}
                    {(isRunning || isPending) && (
                      <path
                        d={node.curvePath}
                        fill="none"
                        stroke={isRunning ? '#a7f3d0' : '#fde68a'}
                        strokeWidth={2}
                        strokeLinecap="round"
                        className="animate-map-flow"
                      />
                    )}

                    {/* Moving luminous light orbs traveling from LLM -> Tool while running */}
                    {isRunning && (
                      <>
                        <circle r={4.5} fill="#ecfdf5" filter="url(#glow-emerald)">
                          <animateMotion
                            dur="1.45s"
                            repeatCount="indefinite"
                            path={node.curvePath}
                          />
                        </circle>
                        <circle r={3.2} fill="#6ee7b7" filter="url(#glow-emerald)">
                          <animateMotion
                            dur="1.45s"
                            begin="0.72s"
                            repeatCount="indefinite"
                            path={node.curvePath}
                          />
                        </circle>
                      </>
                    )}

                    {/* Hub perimeter anchor dot */}
                    <circle
                      cx={node.hubPortX}
                      cy={node.hubPortY}
                      r={isRunning ? 4.5 : 3.2}
                      fill={isDisabled ? '#3f3f46' : strokeBase}
                    />
                  </g>
                );
              })}

              {/* Subagent -> MCP delegated read edges */}
              {(snapshot.subagentEdges ?? []).map((edge) => {
                const isRunning = edge.status === 'running';
                const isError = edge.status === 'error';
                const strokeColor = isRunning
                  ? '#a78bfa'
                  : isError
                    ? '#f43f5e'
                    : '#8b5cf6';
                return (
                  <g key={edge.id} style={{ opacity: isRunning ? 0.95 : 0.65 }}>
                    <path
                      d={edge.curvePath}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={isRunning ? 2.6 : 1.75}
                      strokeDasharray={isRunning ? undefined : '5 5'}
                      strokeLinecap="round"
                    />
                    {isRunning && (
                      <>
                        <path
                          d={edge.curvePath}
                          fill="none"
                          stroke="#ddd6fe"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          className="animate-map-flow"
                        />
                        <circle r={3.6} fill="#ede9fe">
                          <animateMotion
                            dur="1.2s"
                            repeatCount="indefinite"
                            path={edge.curvePath}
                          />
                        </circle>
                      </>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Floating Path Operation Summary Pills */}
            {snapshot.nodes.map((node) => {
              if (!shouldShowPillByDefault(node)) return null;
              const isRunning = node.status === 'running';
              const isPending = node.status === 'pending_approval';
              const isError = node.status === 'error';
              const pillTone = isRunning
                ? 'border-emerald-400/75 bg-emerald-950/92 text-emerald-100 shadow-[0_0_20px_rgba(16,185,129,0.35)]'
                : isPending
                  ? 'border-amber-400/75 bg-amber-950/92 text-amber-100 shadow-[0_0_18px_rgba(245,158,11,0.3)]'
                  : isError
                    ? 'border-rose-400/75 bg-rose-950/92 text-rose-100 shadow-[0_0_16px_rgba(244,63,94,0.28)]'
                    : 'border-emerald-500/45 bg-zinc-950/92 text-emerald-200 shadow-lg';

              return (
                <button
                  key={`pill-${node.id}`}
                  type="button"
                  data-map-interactive="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSelectNode(node.id, node.activeCall?.id ?? node.lastCall?.id);
                  }}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === node.id ? null : cur))}
                  style={{
                    left: node.labelPoint.x,
                    top: node.labelPoint.y,
                    transform: 'translate(-50%, -50%)',
                  }}
                  className={`absolute z-20 inline-flex max-w-[205px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium backdrop-blur-sm transition hover:brightness-110 ${pillTone}`}
                >
                  {isRunning && (
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-300" />
                  )}
                  {isPending && (
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-300" />
                  )}
                  <span className="truncate">{node.summary}</span>
                </button>
              );
            })}

            {/* Center LLM Agent Core Hub */}
            <button
              type="button"
              data-map-interactive="true"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleSelectNode('hub');
              }}
              style={{
                left: snapshot.hubCenter.x,
                top: snapshot.hubCenter.y,
                width: HUB_RADIUS * 2,
                height: HUB_RADIUS * 2,
                transform: 'translate(-50%, -50%)',
              }}
              className="group absolute z-10 flex cursor-pointer flex-col items-center justify-center rounded-full focus:outline-none"
            >
              {/* Expanding live pulse ring */}
              {(snapshot.llmPhase === 'calling_tools' ||
                snapshot.llmPhase === 'thinking' ||
                snapshot.llmPhase === 'streaming' ||
                snapshot.llmPhase === 'waiting_approval') && (
                <span
                  className={`animate-map-pulse-ring pointer-events-none absolute -inset-3 rounded-full border ${
                    snapshot.llmPhase === 'calling_tools'
                      ? 'border-emerald-400/55'
                      : snapshot.llmPhase === 'waiting_approval'
                        ? 'border-amber-400/55'
                        : 'border-cyan-400/50'
                  }`}
                />
              )}

              {/* Subtle orbital outer rings */}
              <span
                className={`pointer-events-none absolute -inset-5 rounded-full border border-dashed ${
                  snapshot.llmPhase === 'calling_tools'
                    ? 'border-emerald-400/35 animate-map-orbit'
                    : 'border-cyan-500/20 animate-map-orbit-reverse'
                }`}
              />
              <span className="pointer-events-none absolute -inset-2 rounded-full border border-zinc-700/50" />

              {/* Main circular core */}
              <div
                className={`relative flex h-full w-full flex-col items-center justify-center rounded-full border-2 bg-gradient-to-b from-zinc-900/95 via-zinc-950/96 to-zinc-950 p-4 text-center backdrop-blur-md transition duration-300 group-hover:scale-[1.03] ${phase.ringColor}`}
              >
                <div
                  className={`mb-2 flex h-12 w-12 items-center justify-center rounded-2xl border ${
                    snapshot.llmPhase === 'calling_tools'
                      ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                      : snapshot.llmPhase === 'waiting_approval'
                        ? 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                        : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300'
                  }`}
                >
                  {activeProvider === 'copilot' ? (
                    <Sparkles className="h-6 w-6" />
                  ) : (
                    <Cpu className="h-6 w-6" />
                  )}
                </div>

                <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                  {activeProvider === 'copilot'
                    ? 'COPILOT AGENT'
                    : snapshot.orchestratorMode
                      ? 'ORKESTRATÖR'
                      : 'LLM AGENT'}
                </span>
                <span className="mt-0.5 max-w-[146px] truncate text-xs font-semibold text-white">
                  {activeModel.replace(/^copilot:/i, '') || 'Varsayılan Model'}
                </span>
                {snapshot.orchestratorMode && activeProvider === 'litellm' && (
                  <span className="mt-0.5 max-w-[148px] truncate rounded bg-violet-500/20 px-1.5 py-0.5 text-[9px] font-medium text-violet-200">
                    Alt: {subagentModel.trim() || activeModel}
                  </span>
                )}
                <span
                  className={`mt-1.5 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${phase.pillClass}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${phase.dotClass}`} />
                  {snapshot.activeRunningCount > 0
                    ? `${snapshot.activeRunningCount} aktif`
                    : `${snapshot.orderedCalls.length} adım`}
                </span>
              </div>
            </button>

            {/* Peripheral Tool & Capability Node Cards */}
            {snapshot.nodes.map((node) => {
              const meta = getNodeIconMeta(node.id);
              const Icon = meta.icon;
              const isSelected = selectedNodeId === node.id;
              const isHovered = hoveredNodeId === node.id;

              const portPosClass =
                node.wing === 'left'
                  ? 'right-[-5px] top-1/2 -translate-y-1/2'
                  : node.wing === 'right'
                    ? 'left-[-5px] top-1/2 -translate-y-1/2'
                    : node.wing === 'bottom'
                      ? 'top-[-5px] left-1/2 -translate-x-1/2'
                      : 'bottom-[-5px] left-1/2 -translate-x-1/2';

              return (
                <button
                  key={node.id}
                  type="button"
                  data-map-interactive="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSelectNode(node.id, node.activeCall?.id ?? node.lastCall?.id);
                  }}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === node.id ? null : cur))}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                    transform: 'translate(-50%, -50%)',
                  }}
                  className={`absolute z-10 flex cursor-pointer items-center rounded-xl border text-left backdrop-blur-md transition duration-150 hover:brightness-110 ${
                    node.wing === 'top' ? 'gap-2 px-2.5' : 'gap-2.5 px-3'
                  } ${cardToneClasses(node.status, isSelected, isHovered)}`}
                >
                  {/* Hub-facing connection port */}
                  <span
                    className={`pointer-events-none absolute h-2.5 w-2.5 rounded-full border border-zinc-950 transition ${portPosClass} ${portColor(node.status)}`}
                  />

                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/5 ${
                      node.status === 'running'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : node.status === 'pending_approval'
                          ? 'bg-amber-500/20 text-amber-300'
                          : node.status === 'error'
                            ? 'bg-rose-500/20 text-rose-300'
                            : meta.accentBg
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 ${
                        node.status === 'running'
                          ? 'text-emerald-300'
                          : node.status === 'pending_approval'
                            ? 'text-amber-300'
                            : node.status === 'error'
                              ? 'text-rose-300'
                              : meta.accentText
                      }`}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-semibold text-zinc-100">
                        {node.label}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {node.calls.length > 0 && (
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                              node.status === 'running'
                                ? 'bg-emerald-500/25 text-emerald-200'
                                : node.status === 'error'
                                  ? 'bg-rose-500/20 text-rose-200'
                                  : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {node.calls.length}
                          </span>
                        )}
                        <StatusTinyIcon status={node.status} />
                      </div>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-zinc-400">
                      {node.summary && node.calls.length > 0 ? (
                        <span
                          className={
                            node.status === 'running'
                              ? 'text-emerald-300'
                              : node.status === 'error'
                                ? 'text-rose-300'
                                : 'text-zinc-300'
                          }
                        >
                          {node.summary}
                        </span>
                      ) : (
                        node.subtitle
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Floating Empty-State Guide */}
          {displayedCalls.length === 0 && !isBusy && (
            <div
              data-map-interactive="true"
              className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex max-w-[95%] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-zinc-700/80 bg-zinc-950/90 px-4 py-2 text-xs text-zinc-300 shadow-2xl backdrop-blur-md"
            >
              <Info className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
              <span>Bu sohbette henüz araç çağrısı yok.</span>
              <button
                type="button"
                onClick={handleToggleDemo}
                className="shrink-0 whitespace-nowrap font-semibold text-emerald-300 underline decoration-emerald-500/50 underline-offset-2 hover:text-emerald-200"
              >
                Demo Önizleme
              </button>
              <span>ile akışı test edin.</span>
            </div>
          )}

          {/* Inline Approval Floating Overlay */}
          {pendingApproval && (
            <div
              data-map-interactive="true"
              className="absolute left-1/2 top-4 z-30 w-[min(92%,560px)] -translate-x-1/2 shadow-2xl"
            >
              <ApprovalCard
                approvalId={pendingApproval.approvalId}
                toolCall={pendingApproval.toolCall}
                onDecision={onApprovalDecision}
              />
            </div>
          )}
        </div>

        {/* Slide-Over Right Inspector Drawer */}
        {inspectorOpen && (
          <aside
            data-map-interactive="true"
            data-map-scroll="true"
            className="flex w-80 shrink-0 flex-col border-l border-zinc-800/90 bg-zinc-950/95 backdrop-blur-xl sm:w-96"
          >
            <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                {selectedNode ? (
                  (() => {
                    const meta = getNodeIconMeta(selectedNode.id);
                    const Icon = meta.icon;
                    return (
                      <div
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${meta.accentBg}`}
                      >
                        <Icon className={`h-4 w-4 ${meta.accentText}`} />
                      </div>
                    );
                  })()
                ) : (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15">
                    <Cpu className="h-4 w-4 text-cyan-300" />
                  </div>
                )}
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-zinc-100">
                    {selectedNode ? selectedNode.label : 'LLM Çekirdek Özeti'}
                  </h3>
                  <p className="truncate text-[11px] text-zinc-400">
                    {selectedNode ? selectedNode.subtitle : activeModel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              {selectedNode ? (
                <>
                  {/* Quick actions for capability nodes */}
                  {selectedNode.id === 'memory' && (
                    <button
                      type="button"
                      onClick={onOpenNotesModal}
                      className="flex w-full items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
                    >
                      <span>Notları &amp; System Prompt’u Yönet</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {selectedNode.id === 'guard' && (
                    <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2.5">
                      <span className="text-zinc-300">Yazma Onay Modu</span>
                      <div className="inline-flex rounded-md border border-zinc-700 bg-zinc-950 p-0.5">
                        <button
                          type="button"
                          onClick={() => onChangeApprovalMode('ask')}
                          className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                            approvalMode === 'ask'
                              ? 'bg-cyan-600 text-white'
                              : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          <ShieldCheck className="h-3 w-3" />
                          Sor
                        </button>
                        <button
                          type="button"
                          onClick={() => onChangeApprovalMode('auto')}
                          className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                            approvalMode === 'auto'
                              ? 'bg-amber-600 text-white'
                              : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          <Zap className="h-3 w-3" />
                          Oto
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Call history */}
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        İşlem Geçmişi ({selectedNode.calls.length})
                      </span>
                      {selectedNode.totalDurationMs > 0 && (
                        <span className="font-mono text-[11px] text-zinc-400">
                          Toplam {formatDuration(selectedNode.totalDurationMs)}
                        </span>
                      )}
                    </div>

                    {selectedNode.calls.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-zinc-800 px-3 py-5 text-center text-zinc-500">
                        Bu kapsamda henüz bu araç kullanılmadı.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {[...selectedNode.calls].reverse().map((tc) => {
                          const isFocused = selectedCallId === tc.id;
                          return (
                            <div
                              key={tc.id}
                              className={`space-y-2 rounded-xl border p-3 ${
                                isFocused
                                  ? 'border-cyan-500/60 bg-zinc-900'
                                  : tc.status === 'running'
                                    ? 'border-emerald-500/50 bg-emerald-950/25'
                                    : tc.status === 'error'
                                      ? 'border-rose-500/40 bg-rose-950/20'
                                      : 'border-zinc-800 bg-zinc-900/70'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <code className="truncate font-mono text-[11px] font-semibold text-cyan-300">
                                      {tc.toolName}
                                    </code>
                                    <span
                                      className={`rounded px-1 py-0.5 text-[9px] font-semibold uppercase ${
                                        tc.risk === 'write'
                                          ? 'bg-amber-500/15 text-amber-300'
                                          : 'bg-zinc-800 text-zinc-400'
                                      }`}
                                    >
                                      {tc.risk}
                                    </span>
                                    {tc.subagentRole && (
                                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[9px] font-medium text-violet-200">
                                        {tc.subagentRole}
                                      </span>
                                    )}
                                    {tc.actorModel && (
                                      <span className="truncate rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300">
                                        {tc.actorModel}
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-zinc-300">
                                    {summarizeToolCall(tc)}
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {tc.durationMs !== undefined && (
                                    <span className="font-mono text-[10px] text-zinc-400">
                                      {formatDuration(tc.durationMs)}
                                    </span>
                                  )}
                                  <StatusTinyIcon status={tc.status} />
                                </div>
                              </div>

                              <div>
                                <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
                                  <span>Parametreler</span>
                                  <CopyMiniButton text={JSON.stringify(tc.args, null, 2)} />
                                </div>
                                <pre className="max-h-36 overflow-auto rounded-lg bg-zinc-950 p-2 font-mono text-[11px] text-zinc-300">
                                  {JSON.stringify(tc.args, null, 2)}
                                </pre>
                              </div>

                              {tc.result && (
                                <div>
                                  <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-emerald-500/80">
                                    <span>Çıktı</span>
                                    <CopyMiniButton text={formatJsonPretty(tc.result)} />
                                  </div>
                                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200">
                                    {formatJsonPretty(tc.result)}
                                  </pre>
                                </div>
                              )}

                              {tc.error && (
                                <div>
                                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-rose-400">
                                    Hata
                                  </div>
                                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-rose-500/25 bg-rose-950/30 p-2 font-mono text-[11px] text-rose-200">
                                    {tc.error}
                                  </pre>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Registered MCP Tools */}
                  {selectedServer && (() => {
                    const enabledCount = selectedServer.tools.filter((t) => t.enabled).length;
                    const totalCount = selectedServer.tools.length;
                    return (
                      <div>
                        <div className="mb-2 flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                            <Wrench className="h-3 w-3 text-cyan-400" />
                            Tanımlı Araçlar (
                            {enabledCount < totalCount
                              ? `${enabledCount}/${totalCount}`
                              : totalCount}
                            )
                          </span>
                          <button
                            type="button"
                            onClick={onOpenMcpModal}
                            className="text-[11px] font-medium text-cyan-400 hover:underline"
                          >
                            MCP Ayarları
                          </button>
                        </div>
                        {selectedServer.missingEnvVars.length > 0 && (
                          <div className="mb-2 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <div>
                              Eksik env:{' '}
                              <span className="font-mono">
                                {selectedServer.missingEnvVars.join(', ')}
                              </span>
                            </div>
                          </div>
                        )}
                        <ul className="space-y-1.5">
                          {selectedServer.tools.map((t) => {
                            const isToolBusy = togglingToolKey === t.fullName;
                            return (
                              <li
                                key={t.fullName}
                                className={`rounded-lg border p-2 transition ${
                                  t.enabled
                                    ? 'border-zinc-800/80 bg-zinc-900/60'
                                    : 'border-zinc-800/40 bg-zinc-950/50 opacity-60'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <code
                                    className={`truncate font-mono text-[11px] font-medium ${
                                      t.enabled
                                        ? 'text-zinc-200'
                                        : 'text-zinc-400 line-through'
                                    }`}
                                  >
                                    {t.name}
                                  </code>
                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <span
                                      className={`rounded px-1 py-0.5 text-[9px] font-medium uppercase ${
                                        t.risk === 'write'
                                          ? 'bg-amber-500/15 text-amber-300'
                                          : 'bg-zinc-800 text-zinc-400'
                                      }`}
                                    >
                                      {t.risk}
                                    </span>
                                    {onToggleMcpTool && selectedServer.enabled && (
                                      <button
                                        type="button"
                                        role="switch"
                                        aria-checked={t.enabled}
                                        aria-label={`${t.name} aracını ${t.enabled ? 'kapat' : 'aç'}`}
                                        disabled={isToolBusy}
                                        onClick={() => {
                                          setTogglingToolKey(t.fullName);
                                          void onToggleMcpTool(
                                            selectedServer.id,
                                            t.name,
                                            !t.enabled,
                                          ).finally(() => setTogglingToolKey(null));
                                        }}
                                        title={t.enabled ? 'Aracı kapat' : 'Aracı aç'}
                                        className={`relative inline-flex h-4.5 w-8 shrink-0 cursor-pointer items-center rounded-full border transition ${
                                          t.enabled
                                            ? 'border-emerald-500/50 bg-emerald-600'
                                            : 'border-zinc-700 bg-zinc-800'
                                        } disabled:cursor-wait disabled:opacity-50`}
                                      >
                                        {isToolBusy ? (
                                          <Loader2 className="mx-auto h-2.5 w-2.5 animate-spin text-white" />
                                        ) : (
                                          <span
                                            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition ${
                                              t.enabled ? 'translate-x-4' : 'translate-x-0.5'
                                            }`}
                                          />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                                  {t.description}
                                </p>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    );
                  })()}
                </>
              ) : (
                /* Center LLM Hub overview */
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 text-center">
                      <div className="font-mono text-base font-bold text-emerald-300">
                        {snapshot.activeRunningCount}
                      </div>
                      <div className="text-[10px] text-zinc-400">Aktif</div>
                    </div>
                    <div className="rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 text-center">
                      <div className="font-mono text-base font-bold text-zinc-100">
                        {snapshot.completedCount}
                      </div>
                      <div className="text-[10px] text-zinc-400">Tamam</div>
                    </div>
                    <div className="rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 text-center">
                      <div className="font-mono text-base font-bold text-rose-300">
                        {snapshot.errorCount}
                      </div>
                      <div className="text-[10px] text-zinc-400">Hata</div>
                    </div>
                  </div>

                  {streamingMessage?.content && (
                    <div>
                      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-cyan-400">
                        Canlı Yanıt Akışı
                      </div>
                      <div className="max-h-60 overflow-auto whitespace-pre-wrap rounded-xl border border-cyan-500/30 bg-zinc-900/80 p-3 text-xs leading-relaxed text-zinc-200">
                        {streamingMessage.content}
                      </div>
                    </div>
                  )}

                  {latestCompletedCall && (
                    <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Son İşlem
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                        <span className="uppercase">{latestCompletedCall.serverId}</span>
                        <span className="text-zinc-500">·</span>
                        <code className="font-mono text-zinc-200">
                          {latestCompletedCall.toolName}
                        </code>
                      </div>
                      <div className="mt-0.5 text-xs text-zinc-300">
                        {summarizeToolCall(latestCompletedCall)}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={onOpenMcpModal}
                      className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
                    >
                      <span>MCP Sunucu Bağlantıları</span>
                      <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                    </button>
                    <button
                      type="button"
                      onClick={onOpenNotesModal}
                      className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
                    >
                      <span>Kalıcı Hafıza &amp; Notlar ({activeNotesCount})</span>
                      <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Docked Timeline + Quick Prompt Bar */}
      <div
        data-map-interactive="true"
        className="relative z-20 border-t border-zinc-800/80 bg-zinc-950/90 px-4 py-2.5 backdrop-blur-md"
      >
        {snapshot.orderedCalls.length > 0 && (
          <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-1">
            <span className="shrink-0 pr-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Akış:
            </span>
            {snapshot.orderedCalls.map((call, idx) => {
              const targetNodeId =
                call.serverId === 'assistant'
                  ? ['search_notes', 'save_note', 'delete_note'].includes(call.toolName)
                    ? 'memory'
                    : 'guard'
                  : call.serverId;
              const isSelected = selectedCallId === call.id;
              return (
                <div key={call.id} className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleSelectNode(targetNodeId, call.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                      isSelected
                        ? 'border-cyan-400/70 bg-cyan-500/15 text-white'
                        : call.status === 'running'
                          ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                          : call.status === 'pending_approval'
                            ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                            : call.status === 'error'
                              ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                              : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-emerald-500/40 hover:text-white'
                    }`}
                  >
                    <span className="font-mono text-[10px] text-zinc-500">#{idx + 1}</span>
                    <span className="font-semibold uppercase text-emerald-300">
                      {call.serverId}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <code className="max-w-[140px] truncate font-mono text-[10px]">
                      {call.toolName}
                    </code>
                    {typeof call.durationMs === 'number' && call.status !== 'running' && (
                      <span className="font-mono text-[10px] text-zinc-500">
                        {formatDuration(call.durationMs)}
                      </span>
                    )}
                    <StatusTinyIcon status={call.status} />
                  </button>
                  {idx < snapshot.orderedCalls.length - 1 && (
                    <ChevronRight className="h-3 w-3 shrink-0 text-zinc-600" />
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mx-auto flex max-w-4xl items-center gap-2">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3 py-1.5 focus-within:border-emerald-500/60">
            {runningConversationIds.has(activeConversationId ?? '') ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
            ) : pendingApproval ? (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
            )}
            <input
              type="text"
              value={quickPrompt}
              onChange={(e) => setQuickPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submitQuickPrompt();
                }
              }}
              placeholder="Harita üzerinden hızlı görev gönderin (Enter) ve yeşil araç akışını canlı izleyin..."
              className="flex-1 bg-transparent text-xs text-zinc-100 placeholder-zinc-500 outline-none"
            />
          </div>
          {isBusy ? (
            <button
              type="button"
              onClick={onStopRun}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-medium text-white transition hover:bg-rose-500"
            >
              <Square className="h-3 w-3 fill-current" />
              Durdur
            </button>
          ) : (
            <button
              type="button"
              disabled={!quickPrompt.trim()}
              onClick={submitQuickPrompt}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3 w-3" />
              Gönder
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
