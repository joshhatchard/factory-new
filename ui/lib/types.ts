// The shapes the main process sends to the windows. See state() in main.js,
// feedback.js, ticketService.js and fixer.js.
export type TicketState = 'new' | 'drafting' | 'draft' | 'approved' | 'working' | 'prOpen' | 'needsHelp' | 'split';

export interface Ticket {
  number: number;
  title: string;
  body: string;
  url: string;
  state: TicketState;
  engine: string | null;
  labels: string[];
  updatedAt: string;
  closed: boolean;
  stateReason?: string | null;
  reason?: string | null;
}

export interface AppInfo {
  id: string;
  isFactory: boolean;
  name: string;
  path: string;
  repo: string | null;
  runCommand: string;
  branch: string;
  autoPull: boolean;
  engine: string | null;
  checkCommand: string;
  status: 'stopped' | 'running' | 'crashed';
  check: { at: number; status: string; reason: string | null } | null;
}

export interface CustomEngine {
  id: string;
  name?: string;
  command: string;
  canDraft?: boolean;
}

export interface Settings {
  autoApprove: boolean;
  autoMerge: boolean;
  pollSeconds: number;
  shortcut: string;
  defaultEngine: string;
  fixerPaused: boolean;
  openAtLogin: boolean;
  selfUpdate: boolean;
  showInDock: boolean;
  parallelTickets: number;
  fullLocalChecks: boolean;
  fastModel: string;
  normalModel: string;
  complexModel: string;
  plannerModel: string;
  codexFastModel: string;
  codexNormalModel: string;
  codexPlannerModel: string;
  codexEffort: 'low' | 'medium' | 'high' | 'xhigh';
  codexPinSeen: Record<string, string | null>;
  ticketOutputBudget: number;
  ticketAttemptLimit: number;
  usageReservePercent: number;
  providerReservePercent: Record<string, number>;
  providerOutputBudget: Record<string, number>;
  conserveUsage: boolean;
  conserveReservePercent: number;
  engineRemainingPercent: Record<string, number | ''>;
  allowAlternateEngine: boolean;
  requireDiffReview: boolean;
  followUpDailyLimit: number;
  customEngines: CustomEngine[];
}

export interface Engine {
  id: string;
  name: string;
  builtIn: boolean;
  canDraft: boolean;
  installed: boolean;
}

export interface Job {
  appId: string;
  repo: string;
  number: number;
  title: string;
  engine: string;
  step: string;
  phase?: 'local-checks' | null;
}

export interface WaitText {
  headline: string;
  detail: string;
}

export interface CiStatus {
  pr: number;
  head: string;
  at: number;
  state: 'none' | 'pending' | 'success' | 'failure';
  notStarted: boolean;
  unknown?: boolean;
  mergeable?: boolean | null;
  blocked?: Pick<Memory, 'blockedReason' | 'blockedEngine' | 'blockedResetAt'>;
}

export interface TimelineStage {
  stage: 'queued' | 'coding' | 'local-checks' | 'publishing' | 'pushing' | 'pr-opening' | 'pr' | 'ci' | 'review' | 'repair' | 'model' | 'completed' | 'cancelled';
  local?: boolean;
  detail: string;
  startedAt: number;
  progressAt: number | null;
  endedAt: number | null;
  interrupted?: boolean;
}

export interface Memory {
  timeline?: TimelineStage[];
  reportFailure?: { stage: TimelineStage['stage'] | null; type: string | null; operation?: string } | null;
  cancelRequested?: boolean;
  cancelError?: string | null;
  cancelled?: boolean;
  blockedReason?: string | null;
  blockedAt?: number;
  handledSha?: string;
  ciRetries?: number;
  blockedEngine?: string | null;
  blockedResetAt?: number | null;
  pr?: number;
  prOpenedAt?: number;
  ciWait?: { head: string; since: number } | null;
  followUp?: { issue?: number; commentOnly?: string } | null;
  checkpointHead?: string;
  reviewVerdict?: 'clean' | 'concerns' | null;
  reviewOutcome?: string;
  reviewedSha?: string | null;
  reviewRepairStatus?: 'running' | 'review-pending' | 'reviewed' | 'manual' | null;
  reviewIncomplete?: boolean;
  reviewHighRisk?: boolean;
  actionRequired?: {
    id: string;
    kind: string;
    head: string | null;
    pr: number | null;
    reason: string;
    tried: string;
    next: string;
    request: string;
  } | null;
  stallAlert?: { reason: string } | null;
  outcomeRecorded?: boolean;
  outcome?: string;
  mergedAt?: number;
  brainRefreshDeferred?: boolean;
  extraReviewHeads?: string[];
  extraAttempts?: number;
  extraOutput?: number;
}

export interface Usage {
  paidAttempts: number;
  retries: number;
  totals: { inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null };
  limits: { attempts: number; output: number };
}

export interface LogEntry {
  t: number;
  line: string;
  kind?: 'app' | 'factory' | 'install';
}

export interface PendingTicket {
  id: string;
  appId: string;
  title: string;
  step: string;
}

export interface FeedbackInit {
  screenshot: string | null;
  apps: { id: string; name: string; repo: string | null }[];
  defaultAppId: string | null;
  autoApprove: boolean;
  screenNotice: 'intro' | 'blocked' | null;
}

export type ProviderUsage = Record<string, {
  windows: { name: string; remaining: number; resetsAt: number | null; at: number; fresh: boolean }[];
  output: number;
}>;

export interface UpdaterHealth {
  phase: 'unavailable' | 'off' | 'unchecked' | 'bootstrap-required' | 'checking' | 'current' | 'available' | 'preparing' | 'staged'
    | 'ci' | 'drain-retry' | 'changed' | 'installing' | 'failed';
  installed?: string | null;
  checkedAt?: number | null;
  stagedAt?: number | null;
  failure?: {
    step: 'installed-build' | 'check' | 'stage' | 'handoff' | 'install';
    code: 'step-failed' | 'handoff-pending' | 'install-blocked';
    route?: 'local' | 'release';
    cause?: string;
    at?: number;
  } | null;
  managedAppIds?: string[];
  jobsDraining?: boolean;
}

export interface CodexState {
  known: boolean;
  models: string[];
  best: string | null;
  notices: { from: string; to: string; message: string }[];
  newer: { key: 'codexFastModel' | 'codexNormalModel' | 'codexPlannerModel'; from: string; to: string }[];
  unavailable: boolean;
}

export interface ModelSummary {
  engine: string;
  model: string;
  runs: number;
  tickets: number;
  mergedFirstTry: number | null;
  averageRepairs: number | null;
  outputTokens: number;
}

export interface FactoryState {
  apps: AppInfo[];
  selectedAppId: string | null;
  settings: Settings;
  canOpenAtLogin: boolean;
  runningBuild?: { version: string; packaged: boolean };
  updater?: { health?: UpdaterHealth; available: boolean; revision: string | null; mode: 'local' | 'release' | null; message: string; error: boolean; wait?: WaitText | null };
  isMac: boolean;
  tickets?: Record<string, { items: Ticket[]; error: string | null; at: number }>;
  pendingTickets?: PendingTicket[];
  shortcutError?: string | null;
  screenPermission?: string;
  fixer?: {
    cooldowns: Record<string, number>;
    jobs: Job[];
    processingTicket?: boolean;
    workerFull?: boolean;
    updateHeld?: boolean;
    ciStatus?: Record<string, CiStatus>;
    lastError: string | null;
    log: LogEntry[];
    usage: Record<string, Usage>;
    providers?: ProviderUsage;
    memory: Record<string, Memory>;
    factoryAlert?: { request: string } | null;
    codex?: CodexState;
    modelSummary?: ModelSummary[];
  };
}
