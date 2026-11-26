/** 主进程与渲染进程共享的 IPC 契约。类型只描述可序列化的数据，不含任何密钥原文。 */

export const IPC = {
  appInfo: 'app:info',
  hostsList: 'hosts:list',
  hostsAdd: 'hosts:add',
  hostsRemove: 'hosts:remove',
  hostsSetAlias: 'hosts:setAlias',
  hostKeyPrompt: 'hostkey:prompt',
  hostKeyAnswer: 'hostkey:answer',
  sessionOpen: 'session:open',
  sessionClose: 'session:close',
  sessionResize: 'session:resize',
  sessionCwd: 'session:cwd',
  fsListDir: 'fs:listDir',
  fsMkdir: 'fs:mkdir',
  fsRename: 'fs:rename',
  fsRemove: 'fs:remove',
  fsPickUpload: 'fs:pickUpload',
  fsPickDownloadDir: 'fs:pickDownloadDir',
  fsCheckConflicts: 'fs:checkConflicts',
  fsUpload: 'fs:upload',
  fsUploadBytes: 'fs:uploadBytes',
  fsDownload: 'fs:download',
  fsCancel: 'fs:cancel',
  fsProgress: 'fs:progress',
} as const

/** 终端数据面的端口通道名（main → preload → 渲染进程主世界）。 */
export const TERMINAL_PORT_CHANNEL = 'cmdpower:terminal-port'

export type AuthKind = 'password' | 'privateKey' | 'keyboardInteractive'

export type HostSummary = {
  id: string
  name: string
  host: string
  port: number
  username: string
  authKind: AuthKind
  hasStoredSecret: boolean
  source: 'manual' | 'ssh-config'
}

export type AddHostInput = {
  name: string
  host: string
  port?: number
  username: string
  auth:
    | { kind: 'password'; password: string; remember: boolean }
    | { kind: 'privateKey'; privateKeyPath: string; passphrase?: string; remember: boolean }
    | { kind: 'keyboardInteractive'; password: string; remember: boolean }
}

export type SessionOpenInput = {
  hostId: string
  cols: number
  rows: number
  /** 未保存凭据时的一次性口令，用完即弃，不写盘。 */
  password?: string
}

export type SessionOpenResult = {
  sessionId: string
}

export type RemoveHostResult = {
  removed: boolean
}

/** 只允许改导入条目的显示名，连接参数不变。 */
export type SetHostAliasInput = {
  hostId: string
  name: string
}

/** 远端 shell 上报的当前目录（来自 OSC 7）。 */
export type SessionCwdEvent = {
  sessionId: string
  path: string
}

/** 主进程 → 渲染进程：把终端数据面的 MessagePort 交给页面主世界。 */
export type TerminalPortHandoff = {
  type: typeof TERMINAL_PORT_CHANNEL
  sessionId: string
}

export type RemoteEntryDto = {
  name: string
  path: string
  type: 'dir' | 'file' | 'symlink' | 'other'
  size: number
  mode: number
  mtime: number
  isHidden: boolean
}

export type FsListInput = { sessionId: string; path: string }
export type FsMkdirInput = { sessionId: string; path: string }
export type FsRenameInput = { sessionId: string; from: string; to: string }
export type FsRemoveInput = { sessionId: string; path: string; kind: 'dir' | 'file' }

export type ConflictChoice = 'overwrite' | 'skip' | 'rename'

export type FsPickUploadResult = { paths: string[] }
export type FsPickDownloadDirResult = { path?: string }

export type FsCheckConflictsInput = { sessionId: string; remoteDir: string; names: string[] }
export type FsCheckConflictsResult = { conflicts: string[] }

export type FsUploadInput = {
  sessionId: string
  remoteDir: string
  localPaths: string[]
  conflict: ConflictChoice
}
export type FsDownloadInput = { sessionId: string; remotePath: string; localDir: string }

/** 拖拽上传：渲染进程只能拿到文件字节，拿不到真实本地路径。 */
export type FsUploadBytesInput = {
  sessionId: string
  remoteDir: string
  name: string
  data: ArrayBuffer
  conflict: ConflictChoice
}

/** 传输进度事件（主进程 → 渲染进程）。 */
export type TransferProgress = {
  transferId: string
  sessionId: string
  direction: 'upload' | 'download'
  name: string
  transferred: number
  total: number
}

export type HostKeyPromptPayload = {
  requestId: string
  pattern: string
  keyType: string
  fingerprint: string
}

export type HostKeyAnswerPayload = {
  requestId: string
  accepted: boolean
}

/** 数据面消息：输出走 binary，控制事件走 JSON。 */
export type TerminalPortMessage =
  | { t: 'output'; data: ArrayBuffer }
  | { t: 'exit'; code: number | null; signal?: string }
  | { t: 'close'; reason: 'remote-closed' | 'local-closed' | 'connection-lost' }
  | { t: 'error'; code: string; message: string }

/** 渲染进程 → 主进程：输入与尺寸变化。 */
export type TerminalPortCommand =
  | { t: 'input'; data: ArrayBuffer }
  | { t: 'resize'; cols: number; rows: number }

export type IpcResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string }
