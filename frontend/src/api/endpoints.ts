import { api } from './client';
import type { CopiesResponse, CopyStorage, Heartbeat, StorageInput } from '@/types/copies';
import type { PushDevice, PushState, PushWishes } from '@/types/push';
import type { SiteInput, SitesResponse } from '@/types/sites';
import type {
  AuditResponse,
  BackupMeta,
  BackupStatus,
  FeatureStatus,
  LoginResponse,
  MeResponse,
  PublicUser,
  RecoveryStatus,
  SecurityHealth,
  SettingsResponse,
  SignInOptions,
  SnapshotMeta,
  SsoConfig,
  SsoSettingsResponse,
  StepUpState,
  UserSession,
} from '@/types/auth';
import type {
  AlertRule,
  ChannelInput,
  ChannelsResponse,
  IncidentDetail,
  IncidentList,
  Mute,
  MuteInput,
  RuleInput,
  RulePreview,
  RulesResponse,
} from '@/types/alerts';
import type {
  ActionPreview,
  ActionRequest,
  Book,
  HostService,
  HostUpdates,
  HostUpdateSummary,
  OperateHost,
  Operation,
  OperationOutput,
  Plan,
  RolloutInput,
  Run,
  Runbook,
  RunDetail,
  TerminalSession,
} from '@/types/operate';
import type {
  AiConnection,
  AiModel,
  ApiToken,
  ChatDetail,
  ChatEvent,
  ChatSummary,
  ConnectionInput,
  CopilotInfo,
  CopilotSettings,
  CopilotSettingsResponse,
  Digest,
  IncidentInsight,
  IncidentSummary,
  PageContext,
  Suggestion,
  TokenScope,
  TokensResponse,
} from '@/types/ai';
import type { Board, BoardDetail, BoardSummary, BoardTemplate, PlaceHost, PublicStatusPage, StatusPageInput, Wall, WallInput, WallShow } from '@/types/boards';
import type {
  BootStats,
  ClusterInfo,
  GlobalHealth,
  HistoryPoint,
  HistoryRange,
  LogLine,
  LogOverview,
  LogSearchPage,
  LogStats,
  MetricsCatalog,
  MetricsQueryResult,
  NetworkTopology,
  Notification,
  QuickAction,
  QuickStat,
  SavedLogQuery,
  SearchResults,
  ServerRuntime,
  StatsHistoryPoint,
  UsualResult,
} from '@/types';

export const endpoints = {
  copies: {
    get: () => api.get<CopiesResponse>('/copies'),
    add: (input: StorageInput) => api.post<{ storage: CopyStorage }>('/copies/storages', input),
    change: (id: string, input: StorageInput) => api.put<{ storage: CopyStorage }>(`/copies/storages/${id}`, input),
    remove: (id: string) => api.delete<{ ok: true }>(`/copies/storages/${id}`),
    copyNow: (id: string) => api.post<{ storage: CopyStorage }>(`/copies/storages/${id}/copy`),
    test: (id: string) => api.post<{ storage: CopyStorage }>(`/copies/storages/${id}/test`),
    list: (id: string) => api.get<{ copies: Array<{ name: string; at: number }> }>(`/copies/storages/${id}/copies`),
    bringBack: (id: string, name: string) => api.post<{ ok: true }>(`/copies/storages/${id}/restore`, { name }),
    newCode: () => api.post<{ code: string }>('/copies/recovery-code'),
    kit: () => api.text('/copies/recovery-kit'),
    sshKey: () => api.get<{ publicKey: string }>('/copies/ssh-key'),
    heartbeat: (url: string) => api.put<{ heartbeat: Heartbeat }>('/copies/heartbeat', { url }),
  },

  ping: () => api.get<{ pong: true; ts: number }>('/ping'),

  health: () => api.get<{ status: string; mockMode: boolean; demoCredentials: boolean; timestamp: number }>('/health'),

  diagnostics: () =>
    api.get<{
      status: string;
      mockMode: boolean;
      provider: string;
      lastPollError: string | null;
      diagnostics: {
        lastPollAt: number | null;
        lastPollError: string | null;
        endpointErrors: Record<string, string>;
      } | null;
      bootStats: BootStats;
      timestamp: number;
    }>('/diagnostics'),

  servers: {
    list: () => api.get<ServerRuntime[]>('/servers'),
    detail: (id: string) => api.get<ServerRuntime>(`/servers/${id}`),
    history: (id: string, range: HistoryRange) =>
      api.get<{ serverId: string; range: HistoryRange; stepMs: number; points: HistoryPoint[] }>(
        `/servers/${id}/history?range=${range}`,
      ),
  },

  globalHealth: () => api.get<GlobalHealth>('/health/global'),
  clusters: () => api.get<{ clusters: ClusterInfo[] }>('/clusters'),
  stats: () => api.get<QuickStat[]>('/stats'),
  statsHistory: (range: HistoryRange) =>
    api.get<{ range: HistoryRange; points: StatsHistoryPoint[] }>(`/stats/history?range=${range}`),
  network: () => api.get<NetworkTopology>('/network'),

  metrics: {
    catalog: () => api.get<MetricsCatalog>('/metrics/catalog'),
    query: (params: URLSearchParams) => api.get<MetricsQueryResult>(`/metrics/query?${params}`),
    usual: (params: URLSearchParams) => api.get<UsualResult>(`/metrics/usual?${params}`),
  },

  push: {
    list: () => api.get<PushState>('/push'),
    save: (device: { endpoint: string; keys: { p256dh: string; auth: string }; wishes?: PushWishes }) => api.put<{ device: PushDevice }>('/push', device),
    remove: (id: string) => api.delete<{ ok: true }>(`/push/${encodeURIComponent(id)}`),
    test: (id: string) => api.post<{ ok: true }>(`/push/${encodeURIComponent(id)}/test`),
  },

  sites: {
    list: () => api.get<SitesResponse>('/sites'),
    create: (site: SiteInput) => api.post<{ site: { id: string } }>('/sites', site),
    update: (id: string, site: SiteInput) => api.put<{ site: { id: string } }>(`/sites/${encodeURIComponent(id)}`, site),
    remove: (id: string) => api.delete<{ ok: true }>(`/sites/${encodeURIComponent(id)}`),
  },

  alerts: {
    incidents: (params: URLSearchParams) => api.get<IncidentList>(`/alerts/incidents?${params}`),
    incident: (id: number) => api.get<IncidentDetail>(`/alerts/incidents/${id}`),
    act: (id: number, action: 'acknowledge' | 'unacknowledge' | 'close') => api.post<{ ok: true }>(`/alerts/incidents/${id}/${action}`),
    note: (id: number, text: string) => api.post<{ ok: true }>(`/alerts/incidents/${id}/notes`, { text }),

    rules: () => api.get<RulesResponse>('/alerts/rules'),
    previewRule: (rule: RuleInput) => api.post<RulePreview>('/alerts/rules/preview', rule),
    createRule: (rule: RuleInput) => api.post<{ rule: AlertRule }>('/alerts/rules', rule),
    updateRule: (id: string, rule: RuleInput) => api.put<{ rule: AlertRule }>(`/alerts/rules/${encodeURIComponent(id)}`, rule),
    removeRule: (id: string) => api.delete<{ ok: true }>(`/alerts/rules/${encodeURIComponent(id)}`),

    mutes: () => api.get<{ mutes: Mute[] }>('/alerts/mutes'),
    createMute: (mute: MuteInput) => api.post<{ mute: Mute }>('/alerts/mutes', mute),
    endMute: (id: string) => api.delete<{ outcome: 'ended' | 'deleted' }>(`/alerts/mutes/${encodeURIComponent(id)}`),

    channels: () => api.get<ChannelsResponse>('/alerts/channels'),
    createChannel: (channel: ChannelInput) => api.post<{ id: string }>('/alerts/channels', channel),
    updateChannel: (id: string, channel: ChannelInput) => api.put<{ id: string }>(`/alerts/channels/${encodeURIComponent(id)}`, channel),
    removeChannel: (id: string) => api.delete<{ ok: true }>(`/alerts/channels/${encodeURIComponent(id)}`),
    testChannel: (id: string) => api.post<{ ok: true; simulated: boolean } | { ok: false; error: string }>(`/alerts/channels/${encodeURIComponent(id)}/test`),
    saveSettings: (settings: { baseUrl: string }) => api.put<{ ok: true }>('/alerts/settings', settings),
  },

  operate: {
    hosts: () => api.get<{ hosts: OperateHost[]; halted: string | null }>('/operate/hosts'),
    services: (host: string) => api.get<{ services: HostService[]; problem: string | null }>(`/operate/services?host=${encodeURIComponent(host)}`),

    preview: (action: ActionRequest) => api.post<ActionPreview>('/operate/actions/preview', action),
    start: (action: ActionRequest) => api.post<{ operation: Operation }>('/operate/actions', action),
    operations: (params: URLSearchParams) => api.get<{ operations: Operation[]; more: boolean }>(`/operate/operations?${params}`),
    operation: (id: string, from: number) => api.get<{ operation: Operation; output: OperationOutput }>(`/operate/operations/${encodeURIComponent(id)}?from=${from}`),

    updates: () => api.get<{ hosts: HostUpdateSummary[] }>('/operate/updates'),
    hostUpdates: (host: string) => api.get<HostUpdates>(`/operate/updates/${encodeURIComponent(host)}`),
    checkUpdates: () => api.post<{ started: number }>('/operate/updates/check'),
    planRollout: (rollout: RolloutInput) => api.post<{ stages: Plan }>('/operate/updates/rollout/plan', rollout),
    startRollout: (rollout: RolloutInput) => api.post<{ id: number }>('/operate/updates/rollout', rollout),

    runbooks: () => api.get<{ runbooks: Runbook[] }>('/operate/runbooks'),
    createRunbook: (book: Book) => api.post<{ runbook: Runbook }>('/operate/runbooks', book),
    updateRunbook: (id: string, book: Book) => api.put<{ runbook: Runbook }>(`/operate/runbooks/${encodeURIComponent(id)}`, book),
    enableRunbook: (id: string, enabled: boolean) => api.put<{ runbook: Runbook }>(`/operate/runbooks/${encodeURIComponent(id)}/enabled`, { enabled }),
    removeRunbook: (id: string) => api.delete<{ ok: true }>(`/operate/runbooks/${encodeURIComponent(id)}`),
    planRunbook: (book: Book, hosts: string[], inputs: Record<string, string>) => api.post<{ stages: Plan }>('/operate/runbooks/plan', { book, hosts, inputs }),
    startRunbook: (id: string, hosts: string[], inputs: Record<string, string>) => api.post<{ id: number }>(`/operate/runbooks/${encodeURIComponent(id)}/run`, { hosts, inputs }),

    runs: (params: URLSearchParams) => api.get<{ runs: Run[]; more: boolean }>(`/operate/runs?${params}`),
    run: (id: number) => api.get<RunDetail>(`/operate/runs/${id}`),
    actOnRun: (id: number, action: 'approve' | 'cancel') => api.post<{ ok: true }>(`/operate/runs/${id}/${action}`),

    terminals: (params: URLSearchParams) => api.get<{ terminals: TerminalSession[]; more: boolean }>(`/operate/terminals?${params}`),
    openTerminal: (body: { host: string; container: string; cols: number; rows: number }) => api.post<{ ticket: string }>('/operate/terminals', body),
    recording: (id: string) => api.text(`/operate/terminals/${encodeURIComponent(id)}/recording`),
  },

  ai: {
    info: () => api.get<CopilotInfo>('/ai'),
    settings: () => api.get<CopilotSettingsResponse>('/ai/settings'),
    saveSettings: (settings: Partial<CopilotSettings>) => api.put<{ ok: true }>('/ai/settings', settings),

    models: (body: Partial<ConnectionInput> & { id?: string }) => api.post<{ models: AiModel[] }>('/ai/models', body),
    createConnection: (body: ConnectionInput) => api.post<{ connection: AiConnection }>('/ai/connections', body),
    updateConnection: (id: string, body: ConnectionInput) => api.put<{ connection: AiConnection }>(`/ai/connections/${encodeURIComponent(id)}`, body),
    removeConnection: (id: string) => api.delete<{ ok: true }>(`/ai/connections/${encodeURIComponent(id)}`),
    testConnection: (id: string) => api.post<{ test: NonNullable<AiConnection['test']>; connection: AiConnection }>(`/ai/connections/${encodeURIComponent(id)}/test`),
    useConnection: (id: string) => api.post<{ ok: true }>(`/ai/connections/${encodeURIComponent(id)}/use`),

    chats: () => api.get<{ chats: ChatSummary[] }>('/ai/chats'),
    chat: (id: string) => api.get<ChatDetail>(`/ai/chats/${encodeURIComponent(id)}`),
    removeChat: (id: string) => api.delete<{ ok: true }>(`/ai/chats/${encodeURIComponent(id)}`),
    ask: (body: { chat?: string; text?: string; page?: PageContext; timeZone: string }, signal: AbortSignal) => api.stream<ChatEvent>('/ai/chat', body, signal),

    suggestions: () => api.get<{ suggestions: Suggestion[] }>('/ai/suggestions'),
    suggestion: (id: string) => api.get<{ suggestion: Suggestion }>(`/ai/suggestions/${encodeURIComponent(id)}`),
    approve: (id: string) => api.post<{ operation?: string; run?: number }>(`/ai/suggestions/${encodeURIComponent(id)}/approve`),
    dismiss: (id: string) => api.post<{ ok: true }>(`/ai/suggestions/${encodeURIComponent(id)}/dismiss`),

    insight: (incident: number) => api.get<IncidentInsight>(`/ai/incidents/${incident}`),
    summarise: (incident: number) => api.post<{ summary: IncidentSummary | null }>(`/ai/incidents/${incident}/summary`),

    digests: () => api.get<{ days: string[]; enabled: boolean; hour: number }>('/ai/digests'),
    digest: (day: string) => api.get<{ digest: Digest }>(`/ai/digests/${encodeURIComponent(day)}`),
    makeDigest: () => api.post<{ digest: Digest }>('/ai/digests'),
  },

  tokens: {
    list: (all = false) => api.get<TokensResponse>(`/tokens${all ? '?all=1' : ''}`),
    create: (body: { name: string; scopes: TokenScope[]; days: number | null }) => api.post<{ token: string; id: ApiToken['id'] }>('/tokens', body),
    remove: (id: string) => api.delete<{ ok: true }>(`/tokens/${encodeURIComponent(id)}`),
  },

  logs: {
    overview: () => api.get<LogOverview>('/logs/overview'),
    search: (params: URLSearchParams) => api.get<LogSearchPage>(`/logs/search?${params}`),
    stats: (params: URLSearchParams) => api.get<LogStats>(`/logs/stats?${params}`),
    context: (params: URLSearchParams) => api.get<{ lines: LogLine[]; degraded: boolean }>(`/logs/context?${params}`),
    saved: () => api.get<{ queries: SavedLogQuery[] }>('/logs/saved'),
    save: (name: string, query: string) => api.post<SavedLogQuery>('/logs/saved', { name, query }),
    removeSaved: (id: string) => api.delete<{ ok: true }>(`/logs/saved/${encodeURIComponent(id)}`),
  },

  notifications: {
    list: (limit = 30) => api.get<Notification[]>(`/notifications?limit=${limit}`),
    unreadCount: () => api.get<{ count: number }>('/notifications/unread-count'),
    read: (ids: string[]) => api.post<{ ok: true; count: number }>('/notifications/read', { ids }),
    readAll: () => api.post<{ ok: true }>('/notifications/read-all'),
    dispatchNote: (body: {
      type: 'note' | 'issue';
      title?: string;
      content: string;
      to: string[];
      severity?: 'info' | 'warning' | 'critical';
    }) => api.post<{ ok: true }>('/notifications/dispatch-note', body),
  },

  boards: {
    list: () => api.get<{ boards: BoardSummary[] }>('/boards'),
    templates: () => api.get<{ templates: BoardTemplate[] }>('/boards/templates'),
    places: () => api.get<{ hosts: PlaceHost[] }>('/boards/places'),
    get: (id: string) => api.get<BoardDetail>(`/boards/${encodeURIComponent(id)}`),
    create: (board: Board, shared: boolean) => api.post<BoardDetail>('/boards', { board, shared }),
    save: (id: string, board: Board, version: number) => api.put<BoardDetail>(`/boards/${encodeURIComponent(id)}`, { board, version }),
    share: (id: string, shared: boolean) => api.put<{ id: string; shared: boolean; mine: boolean }>(`/boards/${encodeURIComponent(id)}/shared`, { shared }),
    remove: (id: string) => api.delete<{ ok: true }>(`/boards/${encodeURIComponent(id)}`),
  },

  walls: {
    list: () => api.get<{ walls: Wall[] }>('/walls'),
    create: (wall: WallInput) => api.post<{ wall: Wall; token: string }>('/walls', wall),
    save: (id: string, wall: WallInput) => api.put<{ wall: Wall }>(`/walls/${encodeURIComponent(id)}`, wall),
    newLink: (id: string) => api.post<{ token: string }>(`/walls/${encodeURIComponent(id)}/token`),
    remove: (id: string) => api.delete<{ ok: true }>(`/walls/${encodeURIComponent(id)}`),
  },

  /** What a screen on the wall asks for. */
  wall: {
    start: (token: string) => api.post<{ ok: true }>('/wall/session', { token }),
    show: () => api.get<WallShow>('/wall'),
    preview: (id: string) => api.get<WallShow>(`/wall/preview/${encodeURIComponent(id)}`),
  },

  statusPage: {
    show: () => api.get<PublicStatusPage>('/status'),
    setup: () => api.get<{ page: StatusPageInput; version: number }>('/status/page'),
    save: (page: StatusPageInput, version: number) => api.put<{ page: StatusPageInput; version: number }>('/status/page', { page, version }),
    preview: (page: StatusPageInput) => api.post<PublicStatusPage>('/status/preview', page),
  },

  users: {
    recipients: () => api.get<{ users: Array<{ id: string; username: string; name: string }> }>('/users/recipients'),
  },

  search: (q: string) => api.get<SearchResults>(`/search?q=${encodeURIComponent(q)}`),

  quickActions: {
    list: () => api.get<QuickAction[]>('/quick-actions'),
  },

  docker: {
    containers: () => api.get<{ containers: Array<{ id: string; name: string; running: boolean; image: string; ports?: string[] }> }>('/docker/containers'),
    hosts: () => api.get<{ profiles: Array<{ hostName: string; hostIp: string; netDownMbps: number; netUpMbps: number; containers: Array<{ id: string; name: string; running: boolean; image: string; ports?: string[] }> }> }>('/docker/hosts'),
  },

  auth: {
    options: () => api.get<SignInOptions>('/auth/options'),
    me: () => api.get<MeResponse>('/auth/me'),
    login: (body: {
      username: string;
      password: string;
      twoFactorToken?: string;
      twoFactorCode?: string;
      twoFactorMethod?: string;
    }) => api.post<LoginResponse>('/auth/login', body),
    logout: () => api.post<{ ok: true }>('/auth/logout'),
    stepUp: () => api.get<StepUpState>('/auth/step-up'),
    confirmStepUp: (body: { code: string } | { password: string }) => api.post<{ until: number }>('/auth/step-up', body),
    changePassword: (body: { currentPassword: string; newPassword: string; /** API tokens and devices with notifications go as well. */ everything?: boolean }) =>
      api.post<{ ok: true }>('/auth/change-password', body),
    sessions: () => api.get<{ sessions: UserSession[] }>('/auth/sessions'),
    terminateSession: (id: string) => api.post<{ ok: true }>(`/auth/sessions/${id}/terminate`),
    terminateAll: () => api.post<{ ok: true; revoked: number }>('/auth/sessions/terminate-all'),
    twoFactorSetup: (body: { password?: string }) =>
      api.post<{ secret: string; recoveryCodes: string[]; otpauth: string }>('/auth/2fa/setup', body),
    twoFactorVerify: (body: { code: string }) => api.post<{ ok: true }>('/auth/2fa/verify-setup', body),
    twoFactorDisable: (body: { password?: string }) => api.post<{ ok: true }>('/auth/2fa/disable', body),
    twoFactorRegenerate: (body: { password?: string }) =>
      api.post<{ recoveryCodes: string[] }>('/auth/2fa/regenerate-recovery', body),

    twoFactorSendEmail: (body: { twoFactorToken: string }) =>
      api.post<{ ok: true; resentAfterSec: number }>('/auth/2fa/email/send', body),

    emailOtpEnable: (body: { password: string; email: string }) => api.post<{ ok: true }>('/auth/2fa/email/enable', body),
    emailOtpDisable: (body: { password: string }) => api.post<{ ok: true }>('/auth/2fa/email/disable', body),

    securityQuestionsSetup: (body: { password: string; questions: Array<{ question: string; answer: string }> }) =>
      api.post<{ ok: true }>('/auth/security-questions/setup', body),
    securityQuestionsClear: (body: { password: string }) => api.post<{ ok: true }>('/auth/security-questions/clear', body),

    recoveryStatus: () => api.get<RecoveryStatus>('/auth/recovery/status'),
    recoveryStart: (body: { username: string }) =>
      api.post<{
        recoveryToken: string | null;
        methods: string[];
        questions: string[];
        emailMasked?: string | null;
      }>('/auth/recovery/start', body),
    recoveryQuestions: (body: { recoveryToken: string; answers: string[] }) =>
      api.post<{ resetToken: string; twoFactorRequired: boolean }>('/auth/recovery/questions', body),
    recoveryEmail: (body: { recoveryToken: string }) =>
      api.post<{ ok: true; resentAfterSec: number }>('/auth/recovery/email', body),
    recoveryEmailVerify: (body: { recoveryToken: string; code: string }) =>
      api.post<{ resetToken: string; twoFactorRequired: boolean }>('/auth/recovery/email-verify', body),
    recoveryReset: (body: { resetToken: string; newPassword: string; code?: string }) =>
      api.post<{ ok: true }>('/auth/recovery/reset', body),

    sso: {
      me: () => api.get<SignInOptions & { identity: { label: string; since: number } | null }>('/auth/sso/me'),
      /** Both answer with the page of the provider to open. */
      link: () => api.post<{ url: string }>('/auth/sso/link'),
      stepUp: () => api.post<{ url: string }>('/auth/sso/step-up'),
      unlink: () => api.delete<{ ok: true }>('/auth/sso/link'),
      settings: () => api.get<SsoSettingsResponse>('/auth/sso/settings'),
      save: (body: SsoConfig & { clientSecret?: string }) => api.put<SsoSettingsResponse>('/auth/sso/settings', body),
    },
  },

  admin: {
    mode: () => api.get<{ readOnly: boolean; emergencyLock: boolean; safeMode: boolean; guest: boolean }>('/admin/mode'),

    settings: {
      get: () => api.get<SettingsResponse>('/admin/settings'),
      update: (settings: Record<string, string | number | boolean | string[]>) =>
        api.put<{ ok: true; applied: string[]; invalid: string[] }>('/admin/settings', { settings }),
    },

    features: {
      list: () => api.get<{ features: FeatureStatus[] }>('/admin/features'),
      set: (id: string, enabled: boolean) =>
        api.put<{ ok: true; feature: { id: string; enabled: boolean } }>(`/admin/features/${id}`, { enabled }),
    },

    quickActions: {
      list: () => api.get<QuickAction[]>('/admin/quick-actions'),
      save: (actions: QuickAction[]) =>
        api.put<{ ok: true; actions: QuickAction[] }>('/admin/quick-actions', { actions }),
    },

    users: {
      list: () => api.get<{ users: PublicUser[]; roles: string[] }>('/admin/users'),
      create: (body: {
        username: string;
        name?: string;
        password: string;
        role: string;
        mustChangePassword?: boolean;
        email?: string;
      }) => api.post<{ user: PublicUser }>('/admin/users', body),
      update: (id: string, body: Record<string, unknown>) =>
        api.put<{ user: PublicUser }>(`/admin/users/${id}`, body),
      remove: (id: string) => api.delete<{ ok: true }>(`/admin/users/${id}`),
    },

    audit: {
      list: (params: { page?: number; perPage?: number; search?: string; action?: string; result?: string } = {}) => {
        const qs = new URLSearchParams();
        if (params.page) qs.set('page', String(params.page));
        if (params.perPage) qs.set('perPage', String(params.perPage));
        if (params.search) qs.set('search', params.search);
        if (params.action) qs.set('action', params.action);
        if (params.result) qs.set('result', params.result);
        const query = qs.toString();
        return api.get<AuditResponse>(`/admin/audit${query ? `?${query}` : ''}`);
      },
      actions: () => api.get<{ actions: string[] }>('/admin/audit/actions'),
    },

    securityHealth: () => api.get<SecurityHealth>('/admin/security-health'),

    snapshots: {
      list: () => api.get<{ snapshots: SnapshotMeta[] }>('/admin/snapshots'),
      create: (body: { name?: string; note?: string }) =>
        api.post<{ snapshot: SnapshotMeta }>('/admin/snapshots', body),
      restore: (id: string) =>
        api.post<{ ok: true; integrationsRestored: number }>(`/admin/snapshots/${id}/restore`),
      remove: (id: string) => api.delete<{ ok: true }>(`/admin/snapshots/${id}`),
    },

    backups: {
      list: () => api.get<{ backups: BackupMeta[]; status: BackupStatus }>('/admin/backups'),
      create: (note?: string) => api.post<{ backup: BackupMeta }>('/admin/backups', { note }),
      remove: (id: string) => api.delete<{ ok: true }>(`/admin/backups/${id}`),
      restore: (id: string) =>
        api.post<{ restored: boolean; message: string }>(`/admin/backups/${id}/restore`),
    },

    emergency: {
      lock: () => api.post<{ ok: true; revoked: number }>('/admin/lock'),
      unlock: (password: string) => api.post<{ ok: true }>('/admin/unlock', { password }),
      safeMode: (enabled: boolean) => api.post<{ ok: true; enabled: boolean }>('/admin/safe-mode', { enabled }),
    },
  },
};
