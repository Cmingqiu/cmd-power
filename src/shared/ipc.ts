/** 主进程与渲染进程共享的 IPC 契约。类型只描述可序列化的数据，不含任何密钥原文。 */

import type { SystemMetrics } from './metrics'

export type { MetricSource, MetricsTarget, SystemMetrics } from './metrics'

export const IPC = {
  appInfo: 'app:info',
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggleMaximize',
  windowClose: 'window:close',
  windowIsMaximized: 'window:isMaximized',
  windowMaximized: 'window:maximized',
  hostsList: 'hosts:list',
  hostsAdd: 'hosts:add',
  hostsRemove: 'hosts:remove',
  hostsSetAlias: 'hosts:setAlias',
  hostKeyPrompt: 'hostkey:prompt',
  hostKeyAnswer: 'hostkey:answer',
  knownHostsList: 'knownhosts:list',
  knownHostsRemove: 'knownhosts:remove',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  startupTheme: 'theme:startup',
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',
  sessionOpen: 'session:open',
  sessionOpenLocal: 'session:openLocal',
  sessionClose: 'session:close',
  sessionResize: 'session:resize',
  sessionCwd: 'session:cwd',
  sessionHasTransfers: 'session:hasTransfers',
  sessionCancelTransfers: 'session:cancelTransfers',
  sessionStateGet: 'sessionState:get',
  sessionStateSave: 'sessionState:save',
  fsListDir: 'fs:listDir',
  fsReadDocument: 'fs:readDocument',
  fsSaveText: 'fs:saveText',
  fsMkdir: 'fs:mkdir',
  fsRename: 'fs:rename',
  fsRemove: 'fs:remove',
  fsHomeDir: 'fs:homeDir',
  fsPickUpload: 'fs:pickUpload',
  fsPickUploadFolders: 'fs:pickUploadFolders',
  fsPickDownloadDir: 'fs:pickDownloadDir',
  fsCheckConflicts: 'fs:checkConflicts',
  fsUpload: 'fs:upload',
  fsUploadBytes: 'fs:uploadBytes',
  fsDownload: 'fs:download',
  fsCancel: 'fs:cancel',
  fsProgress: 'fs:progress',
  localFsListDir: 'localfs:listDir',
  localFsReadDocument: 'localfs:readDocument',
  localFsSaveText: 'localfs:saveText',
  localFsMkdir: 'localfs:mkdir',
  localFsRename: 'localfs:rename',
  localFsRemove: 'localfs:remove',
  localFsWriteFile: 'localfs:writeFile',
  localFsHomeDir: 'localfs:homeDir',
  historyList: 'history:list',
  historyRecord: 'history:record',
  historyClear: 'history:clear',
  historyClearHost: 'history:clear-host',
  gitStatus: 'git:status',
  metricsSetTarget: 'metrics:setTarget',
  metricsUpdate: 'metrics:update',
  updatesGetState: 'updates:getState',
  updatesCheck: 'updates:check',
  updatesConfirm: 'updates:confirm',
  updatesConfirmSafety: 'updates:confirmSafety',
  updatesLater: 'updates:later',
  updatesSetBlockers: 'updates:setBlockers',
  updatesCancelCountdown: 'updates:cancelCountdown',
  updatesInstallReady: 'updates:installReady',
  updatesRetry: 'updates:retry',
  updatesState: 'updates:state',
} as const

/** 终端数据面的端口通道名（main → preload → 渲染进程主世界）。 */
export const TERMINAL_PORT_CHANNEL = 'cmdpower:terminal-port'

/** `metrics:update` 事件的载荷。 */
export type MetricsUpdateEvent = SystemMetrics

/** 窗口最大化状态：`window:maximized` 事件的载荷，也是 `window:isMaximized` 的返回值。 */
export type WindowMaximizedEvent = {
  maximized: boolean
}

/** 主进程持有的唯一更新状态；跨进程每次都发完整快照。 */
export type UpdateErrorCode =
  | 'E_UPDATE_NETWORK'
  | 'E_UPDATE_NOT_FOUND'
  | 'E_UPDATE_FORBIDDEN'
  | 'E_UPDATE_RATE_LIMITED'
  | 'E_UPDATE_NO_RELEASE'
  | 'E_UPDATE_RELEASE_INCOMPLETE'
  | 'E_UPDATE_UNKNOWN'

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'up-to-date' }
  /** 待处理状态下的后台检查失败：只附加稳定错误码，不改变阶段/版本，也不触发 toast。 */
  | { phase: 'available'; version: string; checkError?: UpdateErrorCode }
  | { phase: 'downloading'; version: string; percent: number }
  | { phase: 'safety'; version: string; next: 'download' | 'install' }
  | { phase: 'countdown'; version: string; seconds: number }
  | { phase: 'ready'; version: string; checkError?: UpdateErrorCode }
  | { phase: 'installing'; version: string }
  | { phase: 'error'; stage: 'check' | 'download' | 'install'; code: UpdateErrorCode; version?: string }

/** 渲染层持续上报的安全计数；任一大于零即视为 blocked。 */
export type UpdateBlockers = { connectedTerminals: number; unsavedDrafts: number }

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

/** 会话清单快照：只保存重建标签所需的结构字段，不含连接状态、终端输出或凭据。 */
export type SessionTabSnapshot = {
  id: string
  kind: 'ssh' | 'local'
  /** 仅 SSH 标签：主机元数据快照，主机已从主机清单消失时仍可显示标签。 */
  host?: HostSummary
  title: string
  group: string
}

export type SessionSnapshot = {
  /** 数组顺序即会话顺序；分组顺序由分组名首次出现推导。 */
  tabs: SessionTabSnapshot[]
  activeId: string | null
}

/** 本地终端：不连 SSH，直接在本机 PTY 里起 shell。 */
export type SessionOpenLocalInput = {
  cols: number
  rows: number
}

export type SessionOpenLocalResult = {
  sessionId: string
  /** 实际运行的 shell 名（pwsh / powershell / cmd / 自定义文件名）。 */
  shellName: string
  /** 会话启动时的工作目录（设置未指定时为主目录）。 */
  cwd: string
}

export type RemoveHostResult = {
  removed: boolean
}

/** 只允许改导入条目的显示名，连接参数不变。 */
export type SetHostAliasInput = {
  hostId: string
  name: string
}

/** 命令历史全局共享，每条带来源主机标记；只在本机保存，不上传。 */
export type HistoryEntryDto = {
  command: string
  hostId: string
  lastUsed: number
  useCount: number
}

export type HistoryRecordInput = {
  command: string
  hostId: string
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
export type FsReadDocumentInput = { sessionId: string; path: string }
export type FsMkdirInput = { sessionId: string; path: string }
export type FsRenameInput = { sessionId: string; from: string; to: string }
export type FsRemoveInput = { sessionId: string; path: string; kind: 'dir' | 'file' }

/** 本机目录项：只区分目录/文件/其他，符号链接归到 other；mtime 为毫秒时间戳。 */
export type LocalEntryDto = {
  name: string
  path: string
  type: 'dir' | 'file' | 'other'
  size: number
  mtime: number
  isHidden: boolean
}

export type LocalFsRemoveInput = { path: string; kind: 'dir' | 'file' }
export type LocalFsReadDocumentInput = { path: string }

/** 文本文档的保存元数据；界面用 LF 编辑，主进程按原风格重新编码。 */
export type TextFileFormat = {
  bom: boolean
  eol: 'crlf' | 'lf'
}

export type ImageDocumentMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/bmp'

/** 文件弹框的读取结果：文本可继续编辑，图片只读，其余由失败码说明原因。 */
export type FileDocumentDto =
  | { kind: 'text'; text: string; format: TextFileFormat }
  | { kind: 'image'; mime: ImageDocumentMime; data: ArrayBuffer }

export type FsSaveTextInput = { sessionId: string; path: string; text: string; format: TextFileFormat }
export type LocalFsSaveTextInput = { path: string; text: string; format: TextFileFormat }

/** git 行的单字符标记，与 spec 的 M/A/D/U/R 一一对应。 */
export type GitMark = 'M' | 'A' | 'D' | 'U' | 'R'

/**
 * git 状态：`branch` 为 null 表示不是仓库或查询失败，渲染层据此整块隐藏。
 * `changes` 的键是**相对查询路径（面板根）**的正斜杠路径 —— 主进程已按面板根换算好，
 * 渲染层直接按相对路径查表，不再比较绝对路径（Windows 的短/长路径会让前缀比较失效）。
 */
export type GitStatusDto = {
  branch: string | null
  changes: Record<string, GitMark> | null
}

/** 本机家目录：本地文件面板的初始根。 */
export type LocalFsHomeDirResult = { path: string }

/** 本地路径走主进程 execFile，远端路径走该会话的 SSH exec（sessionId 必填）。 */
export type GitStatusInput = {
  source: 'local' | 'remote'
  path: string
  sessionId?: string
}

export type ConflictChoice = 'overwrite' | 'skip' | 'rename'

export type FsPickUploadResult = { paths: string[] }
export type FsPickDownloadDirResult = { path?: string }

/** 待上传的顶层项：来自本机路径的由主进程 lstat 判类型，无路径的字节文件按普通文件。 */
export type FsUploadCandidate = { localPath: string } | { name: string }
export type FsConflict = { name: string; mismatch: boolean }

export type FsCheckConflictsInput = { sessionId: string; remoteDir: string; candidates: FsUploadCandidate[] }
export type FsCheckConflictsResult = { conflicts: FsConflict[] }

export type FsUploadInput = {
  sessionId: string
  remoteDir: string
  localPaths: string[]
  conflict: ConflictChoice
}
export type FsUploadResult = { skipped: string[] }
export type FsDownloadInput = { sessionId: string; remotePath: string; localDir: string }

/** 拿不到磁盘路径的拖拽 File（如脚本构造的内存文件）退回字节上传。 */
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

/** 已知主机记录的管理视图：只暴露主机标识、算法与指纹，不回传公钥原文。 */
export type KnownHostDto = {
  host: string
  keyType: string
  fingerprint: string
}

export type AcceptKeySetting = 'tab' | 'right-arrow' | 'ctrl-space' | 'off'
export type PasteNewlinePolicy = 'keep' | 'strip'
export type TerminalCursorStyle = 'block' | 'underline' | 'bar'
/** 应用主题：同时决定工作台外壳与终端配色，仍是唯一的主题字段。 */
export type AppTheme = 'dark' | 'light'
/** 界面尺寸档位：只缩放外壳的界面文字与图标，终端字符仍由 fontSize 控制。 */
export type UiSize = 'small' | 'medium' | 'large'

/** 应用设置：除初始化命令在下次连接生效外，其余均可热生效。 */
export type AppSettings = {
  hintsEnabled: boolean
  acceptKey: AcceptKeySetting
  candidateLimit: number
  scrollback: number
  pasteNewline: PasteNewlinePolicy
  followEnabled: boolean
  historyPaused: boolean
  fontFamily: string
  fontSize: number
  lineHeight: number
  cursorStyle: TerminalCursorStyle
  theme: AppTheme
  /** 界面尺寸档位；出厂默认小档，即原有尺寸。 */
  uiSize: UiSize
  /** 用户片段：每行一条补全命令。 */
  snippets: string[]
  /** 每主机连接后执行的初始化命令（登录脚本）。 */
  initCommands: Record<string, string>
  /** 文件面板宽度（像素），拖动分隔条后写入。 */
  filePanelWidth: number
  /** 文件面板是否收起。 */
  filesCollapsed: boolean
  /** 左侧会话栏宽度（像素）。 */
  railWidth: number
  /** 会话分组是否收起；按分组记录，未出现的分组视为展开。 */
  collapsedGroups: Record<string, boolean>
  /** 终端是否显示水印。 */
  watermarkEnabled: boolean
  /** 左侧会话栏是否收起；收起后会话列表隐藏，终端占满工作区。 */
  sidebarCollapsed: boolean
  /** 本地终端的 shell 路径；留空按 pwsh → powershell → cmd 自动探测。 */
  localShell: string
  /** 本地终端的 shell 参数；空格分隔，支持双引号包裹。 */
  localShellArgs: string
  /** 自动更新是否开启；旧设置缺字段时按开启处理。 */
  autoUpdate: boolean
}

/** 文件面板宽度：上下限与默认值。主进程校验与渲染层夹取共用同一组常量。 */
export const FILE_PANEL_MIN_WIDTH = 220
export const FILE_PANEL_MAX_WIDTH = 480
export const FILE_PANEL_DEFAULT_WIDTH = 292

/** 会话栏宽度：上下限与默认值。主进程校验与渲染层夹取共用同一组常量。 */
export const RAIL_MIN_WIDTH = 220
export const RAIL_MAX_WIDTH = 320
export const RAIL_DEFAULT_WIDTH = 252

export type SettingsPatch = Partial<AppSettings>

/** 设置的出厂值：主进程与渲染层共用，避免两边默认值漂移。 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  hintsEnabled: true,
  acceptKey: 'tab',
  candidateLimit: 20,
  scrollback: 5000,
  pasteNewline: 'keep',
  followEnabled: true,
  historyPaused: false,
  fontFamily: 'JetBrains Mono, Cascadia Mono, Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.2,
  cursorStyle: 'block',
  theme: 'dark',
  uiSize: 'small',
  snippets: [],
  initCommands: {},
  filePanelWidth: FILE_PANEL_DEFAULT_WIDTH,
  filesCollapsed: false,
  railWidth: RAIL_DEFAULT_WIDTH,
  collapsedGroups: {},
  watermarkEnabled: true,
  sidebarCollapsed: false,
  localShell: '',
  localShellArgs: '',
  autoUpdate: true,
}

/** 远端家目录：用于 `~` 路径候选，拿不到时为空。 */
export type FsHomeDirResult = { path?: string }

/** 某会话上进行中的上传/下载数量。 */
export type SessionTransfersResult = { active: number }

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

/** 失败可附带与语言无关的定位信息（上传时为目标相对路径），文案仍只由 code 决定。 */
export type IpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string; path?: string }
