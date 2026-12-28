import type {
  AddHostInput,
  AppSettings,
  FsUploadBytesInput,
  FsUploadCandidate,
  FileDocumentDto,
  GitStatusInput,
  HistoryEntryDto,
  HistoryRecordInput,
  HostKeyAnswerPayload,
  HostSummary,
  IpcResult,
  KnownHostDto,
  MetricsTarget,
  MetricsUpdateEvent,
  SessionOpenInput,
  SessionOpenLocalInput,
  SessionSnapshot,
  SettingsPatch,
  TextFileFormat,
  UpdateBlockers,
  UpdateState,
  WindowMaximizedEvent,
} from '../../shared/ipc'

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly path?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function unwrap<T>(pending: Promise<IpcResult<T>>): Promise<T> {
  const result = await pending
  if (!result.ok) throw new ApiError(result.code, result.message, result.path)
  return result.value
}

export const api = {
  appInfo: () => unwrap(window.cmdpower.getAppInfo()),
  listHosts: () => unwrap(window.cmdpower.listHosts()),
  addHost: (input: AddHostInput): Promise<HostSummary> => unwrap(window.cmdpower.addHost(input)),
  removeHost: (hostId: string) => unwrap(window.cmdpower.removeHost(hostId)),
  setHostAlias: (hostId: string, name: string) => unwrap(window.cmdpower.setHostAlias({ hostId, name })),
  listDir: (sessionId: string, path: string) => unwrap(window.cmdpower.listDir(sessionId, path)),
  readDocument: (sessionId: string, path: string): Promise<FileDocumentDto> =>
    unwrap(window.cmdpower.readDocument(sessionId, path)),
  saveText: (sessionId: string, path: string, text: string, format: TextFileFormat): Promise<null> =>
    unwrap(window.cmdpower.saveText({ sessionId, path, text, format })),
  mkdir: (sessionId: string, path: string) => unwrap(window.cmdpower.mkdir(sessionId, path)),
  rename: (sessionId: string, from: string, to: string) => unwrap(window.cmdpower.rename(sessionId, from, to)),
  remove: (sessionId: string, path: string, kind: 'dir' | 'file') =>
    unwrap(window.cmdpower.remove(sessionId, path, kind)),
  openSession: (input: SessionOpenInput) => unwrap(window.cmdpower.openSession(input)),
  openLocalSession: (input: SessionOpenLocalInput) => unwrap(window.cmdpower.openLocalSession(input)),
  closeSession: (sessionId: string) => unwrap(window.cmdpower.closeSession(sessionId)),
  answerHostKey: (payload: HostKeyAnswerPayload) => unwrap(window.cmdpower.answerHostKey(payload)),
  listKnownHosts: (): Promise<KnownHostDto[]> => unwrap(window.cmdpower.listKnownHosts()),
  removeKnownHost: (pattern: string) => unwrap(window.cmdpower.removeKnownHost(pattern)),
  settings: {
    get: (): Promise<AppSettings> => unwrap(window.cmdpower.getSettings()),
    update: (patch: SettingsPatch): Promise<AppSettings> => unwrap(window.cmdpower.updateSettings(patch)),
  },
  sessionState: {
    get: (): Promise<SessionSnapshot | null> => unwrap(window.cmdpower.getSessionState()),
    save: (snapshot: SessionSnapshot): Promise<null> => unwrap(window.cmdpower.saveSessionState(snapshot)),
  },
  clipboard: {
    read: (): Promise<string> => unwrap(window.cmdpower.readClipboard()),
    write: (text: string): Promise<null> => unwrap(window.cmdpower.writeClipboard(text)),
  },
  window: {
    minimize: (): Promise<null> => unwrap(window.cmdpower.window.minimize()),
    toggleMaximize: (): Promise<null> => unwrap(window.cmdpower.window.toggleMaximize()),
    close: (): Promise<null> => unwrap(window.cmdpower.window.close()),
    isMaximized: (): Promise<WindowMaximizedEvent> => unwrap(window.cmdpower.window.isMaximized()),
    onMaximized: (handler: Parameters<typeof window.cmdpower.window.onMaximized>[0]): (() => void) =>
      window.cmdpower.window.onMaximized(handler),
  },
  homeDir: (sessionId: string): Promise<string | undefined> =>
    unwrap(window.cmdpower.homeDir(sessionId)).then((result) => result.path),
  localFs: {
    listDir: (path: string) => unwrap(window.cmdpower.localFs.listDir(path)),
    readDocument: (path: string): Promise<FileDocumentDto> => unwrap(window.cmdpower.localFs.readDocument(path)),
    saveText: (path: string, text: string, format: TextFileFormat): Promise<null> =>
      unwrap(window.cmdpower.localFs.saveText({ path, text, format })),
    mkdir: (path: string): Promise<null> => unwrap(window.cmdpower.localFs.mkdir(path)),
    writeFile: (path: string): Promise<null> => unwrap(window.cmdpower.localFs.writeFile(path)),
    rename: (from: string, to: string): Promise<null> => unwrap(window.cmdpower.localFs.rename(from, to)),
    remove: (path: string, kind: 'dir' | 'file'): Promise<null> =>
      unwrap(window.cmdpower.localFs.remove(path, kind)),
    homeDir: (): Promise<string> => unwrap(window.cmdpower.localFs.homeDir()).then((result) => result.path),
  },
  git: {
    status: (input: GitStatusInput) => unwrap(window.cmdpower.git.status(input)),
  },
  metrics: {
    setTarget: (target: MetricsTarget): Promise<null> => unwrap(window.cmdpower.metrics.setTarget(target)),
    onUpdate: (handler: (metrics: MetricsUpdateEvent) => void): (() => void) =>
      window.cmdpower.metrics.onUpdate(handler),
  },
  updates: {
    getState: (): Promise<UpdateState> => unwrap(window.cmdpower.updates.getState()),
    check: (): Promise<null> => unwrap(window.cmdpower.updates.check()),
    confirm: (): Promise<null> => unwrap(window.cmdpower.updates.confirm()),
    confirmSafety: (): Promise<null> => unwrap(window.cmdpower.updates.confirmSafety()),
    later: (): Promise<null> => unwrap(window.cmdpower.updates.later()),
    setBlockers: (blockers: UpdateBlockers): Promise<null> => unwrap(window.cmdpower.updates.setBlockers(blockers)),
    cancelCountdown: (): Promise<null> => unwrap(window.cmdpower.updates.cancelCountdown()),
    installReady: (): Promise<null> => unwrap(window.cmdpower.updates.installReady()),
    retry: (): Promise<null> => unwrap(window.cmdpower.updates.retry()),
    onState: (handler: (state: UpdateState) => void): (() => void) => window.cmdpower.updates.onState(handler),
  },
  hasActiveTransfers: (sessionId: string): Promise<number> =>
    unwrap(window.cmdpower.hasActiveTransfers(sessionId)).then((result) => result.active),
  cancelSessionTransfers: (sessionId: string) => unwrap(window.cmdpower.cancelSessionTransfers(sessionId)),
  history: {
    list: (): Promise<HistoryEntryDto[]> => unwrap(window.cmdpower.listHistory()),
    record: (input: HistoryRecordInput): Promise<HistoryEntryDto[]> => unwrap(window.cmdpower.recordHistory(input)),
    clear: (): Promise<null> => unwrap(window.cmdpower.clearHistory()),
    clearHost: (hostId: string): Promise<null> => unwrap(window.cmdpower.clearHistoryForHost(hostId)),
  },
  onHostKeyPrompt: (handler: Parameters<typeof window.cmdpower.onHostKeyPrompt>[0]) =>
    window.cmdpower.onHostKeyPrompt(handler),
  onSessionCwd: (handler: Parameters<typeof window.cmdpower.onSessionCwd>[0]) =>
    window.cmdpower.onSessionCwd(handler),
}

export const transferApi = {
  pickUploadFiles: () => unwrap(window.cmdpower.pickUploadFiles()),
  pickUploadFolders: () => unwrap(window.cmdpower.pickUploadFolders()),
  getPathForFile: (file: File): string => window.cmdpower.getPathForFile(file),
  pickDownloadDir: () => unwrap(window.cmdpower.pickDownloadDir()),
  checkConflicts: (sessionId: string, remoteDir: string, candidates: FsUploadCandidate[]) =>
    unwrap(window.cmdpower.checkConflicts(sessionId, remoteDir, candidates)),
  upload: (sessionId: string, remoteDir: string, localPaths: string[], conflict: 'overwrite' | 'skip' | 'rename') =>
    unwrap(window.cmdpower.upload(sessionId, remoteDir, localPaths, conflict)),
  uploadBytes: (input: FsUploadBytesInput) => unwrap(window.cmdpower.uploadBytes(input)),
  cancelTransfer: (transferId: string) => unwrap(window.cmdpower.cancelTransfer(transferId)),
  download: (sessionId: string, remotePath: string, localDir: string) =>
    unwrap(window.cmdpower.download(sessionId, remotePath, localDir)),
  onProgress: (handler: Parameters<typeof window.cmdpower.onTransferProgress>[0]) =>
    window.cmdpower.onTransferProgress(handler),
}
