import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import {
  IPC,
  TERMINAL_PORT_CHANNEL,
  type AddHostInput,
  type AppSettings,
  type AppTheme,
  type ConflictChoice,
  type FsCheckConflictsResult,
  type FsHomeDirResult,
  type FsPickDownloadDirResult,
  type FsPickUploadResult,
  type FsSaveTextInput,
  type FsUploadCandidate,
  type FsUploadResult,
  type FileDocumentDto,
  type FsUploadBytesInput,
  type GitStatusDto,
  type GitStatusInput,
  type HistoryEntryDto,
  type HistoryRecordInput,
  type HostKeyAnswerPayload,
  type HostKeyPromptPayload,
  type HostSummary,
  type IpcResult,
  type KnownHostDto,
  type LocalEntryDto,
  type LocalFsHomeDirResult,
  type LocalFsSaveTextInput,
  type MetricsTarget,
  type MetricsUpdateEvent,
  type RemoteEntryDto,
  type RemoveHostResult,
  type SessionCwdEvent,
  type SessionOpenInput,
  type SessionOpenLocalInput,
  type SessionOpenLocalResult,
  type SessionOpenResult,
  type SessionSnapshot,
  type SessionTransfersResult,
  type SetHostAliasInput,
  type SettingsPatch,
  type TerminalPortHandoff,
  type TransferProgress,
  type UpdateBlockers,
  type UpdateState,
  type WindowMaximizedEvent,
} from '../shared/ipc'

export type AppInfo = {
  name: string
  version: string
  platform: string
  electron: string
}

function readStartupTheme(): AppTheme {
  try {
    return ipcRenderer.sendSync(IPC.startupTheme) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

/**
 * 首帧前根元素就必须带有已保存主题：在主世界任何脚本与样式生效前写入，
 * 不依赖内联脚本，也不放宽生产 CSP。html 尚未插入时等它出现再写。
 */
function applyStartupTheme(theme: AppTheme): boolean {
  const root = document.documentElement
  if (!root) return false
  root.dataset.theme = theme
  return true
}

const startupTheme = readStartupTheme()
if (!applyStartupTheme(startupTheme)) {
  const observer = new MutationObserver(() => {
    if (applyStartupTheme(startupTheme)) observer.disconnect()
  })
  observer.observe(document, { childList: true })
  document.addEventListener(
    'DOMContentLoaded',
    () => {
      applyStartupTheme(startupTheme)
      observer.disconnect()
    },
    { once: true },
  )
}

/**
 * MessagePort 过不了 contextBridge，按 Electron 官方做法转交给页面主世界：
 * ipcRenderer 收到端口 → window.postMessage 带上 transfer。
 * 渲染进程在 window 上监听并用 event.source === window 校验来源。
 */
ipcRenderer.on(TERMINAL_PORT_CHANNEL, (event: IpcRendererEvent, payload: TerminalPortHandoff) => {
  window.postMessage({ type: TERMINAL_PORT_CHANNEL, sessionId: payload.sessionId }, '*', event.ports)
})

const api = {
  getAppInfo: (): Promise<IpcResult<AppInfo>> => ipcRenderer.invoke(IPC.appInfo),
  listHosts: (): Promise<IpcResult<HostSummary[]>> => ipcRenderer.invoke(IPC.hostsList),
  addHost: (input: AddHostInput): Promise<IpcResult<HostSummary>> => ipcRenderer.invoke(IPC.hostsAdd, input),
  removeHost: (hostId: string): Promise<IpcResult<RemoveHostResult>> =>
    ipcRenderer.invoke(IPC.hostsRemove, hostId),
  setHostAlias: (input: SetHostAliasInput): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.hostsSetAlias, input),
  listHistory: (): Promise<IpcResult<HistoryEntryDto[]>> => ipcRenderer.invoke(IPC.historyList),
  recordHistory: (input: HistoryRecordInput): Promise<IpcResult<HistoryEntryDto[]>> =>
    ipcRenderer.invoke(IPC.historyRecord, input),
  clearHistory: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.historyClear),
  clearHistoryForHost: (hostId: string): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.historyClearHost, hostId),
  openSession: (input: SessionOpenInput): Promise<IpcResult<SessionOpenResult>> =>
    ipcRenderer.invoke(IPC.sessionOpen, input),
  openLocalSession: (input: SessionOpenLocalInput): Promise<IpcResult<SessionOpenLocalResult>> =>
    ipcRenderer.invoke(IPC.sessionOpenLocal, input),
  closeSession: (sessionId: string): Promise<IpcResult<boolean>> => ipcRenderer.invoke(IPC.sessionClose, sessionId),
  answerHostKey: (payload: HostKeyAnswerPayload): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.hostKeyAnswer, payload),
  listKnownHosts: (): Promise<IpcResult<KnownHostDto[]>> => ipcRenderer.invoke(IPC.knownHostsList),
  removeKnownHost: (pattern: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.knownHostsRemove, pattern),
  getSettings: (): Promise<IpcResult<AppSettings>> => ipcRenderer.invoke(IPC.settingsGet),
  updateSettings: (patch: SettingsPatch): Promise<IpcResult<AppSettings>> =>
    ipcRenderer.invoke(IPC.settingsUpdate, patch),
  getSessionState: (): Promise<IpcResult<SessionSnapshot | null>> => ipcRenderer.invoke(IPC.sessionStateGet),
  saveSessionState: (snapshot: SessionSnapshot): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.sessionStateSave, snapshot),
  readClipboard: (): Promise<IpcResult<string>> => ipcRenderer.invoke(IPC.clipboardRead),
  writeClipboard: (text: string): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.clipboardWrite, text),
  hasActiveTransfers: (sessionId: string): Promise<IpcResult<SessionTransfersResult>> =>
    ipcRenderer.invoke(IPC.sessionHasTransfers, sessionId),
  cancelSessionTransfers: (sessionId: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.sessionCancelTransfers, sessionId),
  homeDir: (sessionId: string): Promise<IpcResult<FsHomeDirResult>> =>
    ipcRenderer.invoke(IPC.fsHomeDir, sessionId),
  listDir: (sessionId: string, path: string): Promise<IpcResult<RemoteEntryDto[]>> =>
    ipcRenderer.invoke(IPC.fsListDir, { sessionId, path }),
  readDocument: (sessionId: string, path: string): Promise<IpcResult<FileDocumentDto>> =>
    ipcRenderer.invoke(IPC.fsReadDocument, { sessionId, path }),
  saveText: (input: FsSaveTextInput): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.fsSaveText, input),
  mkdir: (sessionId: string, path: string): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.fsMkdir, { sessionId, path }),
  rename: (sessionId: string, from: string, to: string): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.fsRename, { sessionId, from, to }),
  remove: (sessionId: string, path: string, kind: 'dir' | 'file'): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.fsRemove, { sessionId, path, kind }),
  pickUploadFiles: (): Promise<IpcResult<FsPickUploadResult>> => ipcRenderer.invoke(IPC.fsPickUpload),
  pickUploadFolders: (): Promise<IpcResult<FsPickUploadResult>> => ipcRenderer.invoke(IPC.fsPickUploadFolders),
  /** 真实拖入的 File 才能拿到磁盘路径；JS 构造的内存 File 返回空串。 */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  pickDownloadDir: (): Promise<IpcResult<FsPickDownloadDirResult>> => ipcRenderer.invoke(IPC.fsPickDownloadDir),
  checkConflicts: (
    sessionId: string,
    remoteDir: string,
    candidates: FsUploadCandidate[],
  ): Promise<IpcResult<FsCheckConflictsResult>> =>
    ipcRenderer.invoke(IPC.fsCheckConflicts, { sessionId, remoteDir, candidates }),
  upload: (
    sessionId: string,
    remoteDir: string,
    localPaths: string[],
    conflict: ConflictChoice,
  ): Promise<IpcResult<FsUploadResult>> =>
    ipcRenderer.invoke(IPC.fsUpload, { sessionId, remoteDir, localPaths, conflict }),
  uploadBytes: (input: FsUploadBytesInput): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.fsUploadBytes, input),
  cancelTransfer: (transferId: string): Promise<IpcResult<boolean>> => ipcRenderer.invoke(IPC.fsCancel, transferId),
  download: (sessionId: string, remotePath: string, localDir: string): Promise<IpcResult<null>> =>
    ipcRenderer.invoke(IPC.fsDownload, { sessionId, remotePath, localDir }),
  onTransferProgress: (handler: (progress: TransferProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: TransferProgress): void => handler(progress)
    ipcRenderer.on(IPC.fsProgress, listener)
    return () => {
      ipcRenderer.removeListener(IPC.fsProgress, listener)
    }
  },
  onHostKeyPrompt: (handler: (payload: HostKeyPromptPayload) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: HostKeyPromptPayload): void => handler(payload)
    ipcRenderer.on(IPC.hostKeyPrompt, listener)
    return () => {
      ipcRenderer.removeListener(IPC.hostKeyPrompt, listener)
    }
  },
  onSessionCwd: (handler: (event: SessionCwdEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, event: SessionCwdEvent): void => handler(event)
    ipcRenderer.on(IPC.sessionCwd, listener)
    return () => {
      ipcRenderer.removeListener(IPC.sessionCwd, listener)
    }
  },
  localFs: {
    listDir: (path: string): Promise<IpcResult<LocalEntryDto[]>> =>
      ipcRenderer.invoke(IPC.localFsListDir, { path }),
    mkdir: (path: string): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.localFsMkdir, { path }),
    readDocument: (path: string): Promise<IpcResult<FileDocumentDto>> =>
      ipcRenderer.invoke(IPC.localFsReadDocument, { path }),
    saveText: (input: LocalFsSaveTextInput): Promise<IpcResult<null>> =>
      ipcRenderer.invoke(IPC.localFsSaveText, input),
    writeFile: (path: string): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.localFsWriteFile, { path }),
    rename: (from: string, to: string): Promise<IpcResult<null>> =>
      ipcRenderer.invoke(IPC.localFsRename, { from, to }),
    remove: (path: string, kind: 'dir' | 'file'): Promise<IpcResult<null>> =>
      ipcRenderer.invoke(IPC.localFsRemove, { path, kind }),
    homeDir: (): Promise<IpcResult<LocalFsHomeDirResult>> => ipcRenderer.invoke(IPC.localFsHomeDir),
  },
  git: {
    status: (input: GitStatusInput): Promise<IpcResult<GitStatusDto>> => ipcRenderer.invoke(IPC.gitStatus, input),
  },
  metrics: {
    /** 告诉主进程当前活动会话；本地会话与无会话传 null。 */
    setTarget: (target: MetricsTarget): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.metricsSetTarget, target),
    onUpdate: (handler: (metrics: MetricsUpdateEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, metrics: MetricsUpdateEvent): void => handler(metrics)
      ipcRenderer.on(IPC.metricsUpdate, listener)
      return () => {
        ipcRenderer.removeListener(IPC.metricsUpdate, listener)
      }
    },
  },
  updates: {
    getState: (): Promise<IpcResult<UpdateState>> => ipcRenderer.invoke(IPC.updatesGetState),
    check: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesCheck),
    confirm: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesConfirm),
    confirmSafety: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesConfirmSafety),
    later: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesLater),
    setBlockers: (blockers: UpdateBlockers): Promise<IpcResult<null>> =>
      ipcRenderer.invoke(IPC.updatesSetBlockers, blockers),
    cancelCountdown: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesCancelCountdown),
    installReady: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesInstallReady),
    retry: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.updatesRetry),
    onState: (handler: (state: UpdateState) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, state: UpdateState): void => handler(state)
      ipcRenderer.on(IPC.updatesState, listener)
      return () => {
        ipcRenderer.removeListener(IPC.updatesState, listener)
      }
    },
  },
  window: {
    minimize: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: (): Promise<IpcResult<null>> => ipcRenderer.invoke(IPC.windowClose),
    isMaximized: (): Promise<IpcResult<WindowMaximizedEvent>> => ipcRenderer.invoke(IPC.windowIsMaximized),
    onMaximized: (handler: (state: WindowMaximizedEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, state: WindowMaximizedEvent): void => handler(state)
      ipcRenderer.on(IPC.windowMaximized, listener)
      return () => {
        ipcRenderer.removeListener(IPC.windowMaximized, listener)
      }
    },
  },
}

export type CmdpowerApi = typeof api

contextBridge.exposeInMainWorld('cmdpower', api)
