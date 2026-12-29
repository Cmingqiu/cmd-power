import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { app, clipboard, dialog, ipcMain, MessageChannelMain, type BrowserWindow } from 'electron'
import { z } from 'zod'
import {
  IPC,
  TERMINAL_PORT_CHANNEL,
  type AddHostInput,
  type AppSettings,
  type FsCheckConflictsInput,
  type FsCheckConflictsResult,
  type FsDownloadInput,
  type FsHomeDirResult,
  type FsListInput,
  type FsReadDocumentInput,
  type FsMkdirInput,
  type FileDocumentDto,
  type FsPickDownloadDirResult,
  type FsPickUploadResult,
  type FsRemoveInput,
  type FsRenameInput,
  type FsSaveTextInput,
  type FsUploadBytesInput,
  type FsUploadInput,
  type FsUploadResult,
  type HistoryEntryDto,
  type RemoteEntryDto,
  type GitStatusDto,
  type HostKeyAnswerPayload,
  type HostKeyPromptPayload,
  type HostSummary,
  type IpcResult,
  type KnownHostDto,
  type LocalEntryDto,
  type LocalFsHomeDirResult,
  type LocalFsRemoveInput,
  type LocalFsReadDocumentInput,
  type LocalFsSaveTextInput,
  type MetricsTarget,
  type RemoveHostResult,
  type SessionOpenInput,
  type SessionOpenLocalInput,
  type SessionOpenLocalResult,
  type SessionOpenResult,
  type SessionSnapshot,
  type SessionTransfersResult,
  type SettingsPatch,
  type TerminalPortCommand,
  type TerminalPortMessage,
  type TransferProgress,
  type UpdateState,
} from '../shared/ipc'
import { decodeDocument, encodeTextDocument, FILE_DOCUMENT_LIMIT, FileDocumentError } from './fs/document'
import { RemovePathError } from './fs/remove'
import { checkUploadConflicts, uploadLocalPaths, UploadError } from './fs/upload'
import { uniqueName } from './fs/unique-name'
import { gitStatusOf } from './git/status'
import { HostCatalog, type ResolvedHost } from './hosts/catalog'
import {
  homeDir as localHomeDir,
  listDir as localListDir,
  LocalFsError,
  mkdir as localMkdir,
  overwriteRegularFile as localOverwriteRegularFile,
  readRegularFile as localReadRegularFile,
  remove as localRemove,
  rename as localRename,
  writeFile as localWriteFile,
} from './localfs'
import { createMetrics } from './metrics'
import { ConnectError, type ConnectRequest } from './ssh/connect'
import { fingerprintSha256, hostPattern, type KnownHostsFile } from './ssh/known-hosts'
import type { SshPool } from './ssh/pool'
import { SessionManager, type TerminalSink } from './ssh/sessions'
import { SftpError } from './ssh/sftp'
import type { HostsStore } from './store/hosts'
import type { HistoryStore } from './store/history'
import { normalizeSessionSnapshot, type SessionStateStore } from './store/session-state'
import type { SettingsStore } from './store/settings'
import { applyWindowTheme } from './window-theme'
import type { UpdateService } from './updates/service'

export type IpcDependencies = {
  hosts: HostsStore
  history: HistoryStore
  settings: SettingsStore
  catalog: HostCatalog
  knownHosts: KnownHostsFile
  pool: SshPool
  sessionState: SessionStateStore
  updates: UpdateService
  getWindow: () => BrowserWindow | undefined
}

const addHostSchema = z.object({
  name: z.string(),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535).optional(),
  username: z.string().min(1),
  auth: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('password'), password: z.string(), remember: z.boolean() }),
    z.object({
      kind: z.literal('privateKey'),
      privateKeyPath: z.string().min(1),
      passphrase: z.string().optional(),
      remember: z.boolean(),
    }),
    z.object({ kind: z.literal('keyboardInteractive'), password: z.string(), remember: z.boolean() }),
  ]),
})

const sessionOpenSchema = z.object({
  hostId: z.string().min(1),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  password: z.string().optional(),
})

const sessionOpenLocalSchema = z.object({
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
})

const updateBlockersSchema = z.object({
  connectedTerminals: z.number().int().min(0),
  unsavedDrafts: z.number().int().min(0),
})

const setAliasSchema = z.object({
  hostId: z.string().min(1),
  name: z.string(),
})

const historyRecordSchema = z.object({
  command: z.string().min(1),
  hostId: z.string().min(1),
})

const fsListSchema = z.object({ sessionId: z.string().min(1), path: z.string().min(1) })
const fsReadDocumentSchema = z.object({ sessionId: z.string().min(1), path: z.string().min(1) })
const textFormatSchema = z.object({ bom: z.boolean(), eol: z.enum(['crlf', 'lf']) })
const fsSaveTextSchema = z.object({
  sessionId: z.string().min(1),
  path: z.string().min(1),
  text: z.string(),
  format: textFormatSchema,
})
const fsMkdirSchema = z.object({ sessionId: z.string().min(1), path: z.string().min(1) })
const fsRenameSchema = z.object({
  sessionId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
})
const fsRemoveSchema = z.object({
  sessionId: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(['dir', 'file']),
})

const fsConflictsSchema = z.object({
  sessionId: z.string().min(1),
  remoteDir: z.string().min(1),
  candidates: z
    .array(
      z.union([
        z.object({ localPath: z.string().min(1) }).strict(),
        z.object({ name: z.string().min(1) }).strict(),
      ]),
    )
    .min(1),
})

const fsUploadSchema = z.object({
  sessionId: z.string().min(1),
  remoteDir: z.string().min(1),
  localPaths: z.array(z.string().min(1)).min(1),
  conflict: z.enum(['overwrite', 'skip', 'rename']),
})

const fsDownloadSchema = z.object({
  sessionId: z.string().min(1),
  remotePath: z.string().min(1),
  localDir: z.string().min(1),
})

const fsUploadBytesSchema = z.object({
  sessionId: z.string().min(1),
  remoteDir: z.string().min(1),
  name: z.string().min(1),
  data: z.instanceof(ArrayBuffer),
  conflict: z.enum(['overwrite', 'skip', 'rename']),
})

const localFsPathSchema = z.object({ path: z.string().min(1) })
const localFsRenameSchema = z.object({ from: z.string().min(1), to: z.string().min(1) })
const localFsRemoveSchema = z.object({ path: z.string().min(1), kind: z.enum(['dir', 'file']) })
const localFsSaveTextSchema = z.object({ path: z.string().min(1), text: z.string(), format: textFormatSchema })

/** 远端查询必须带会话：没有会话就不是「降级」，而是调用方拼错了参数。 */
const gitStatusSchema = z
  .object({
    source: z.enum(['local', 'remote']),
    path: z.string().min(1),
    sessionId: z.string().min(1).optional(),
  })
  .refine((input) => input.source === 'local' || input.sessionId !== undefined, {
    message: '远端 git 查询缺少会话',
  })

const metricsTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('local') }),
  z.strictObject({ kind: z.literal('ssh'), hostId: z.string().min(1), sessionId: z.string().min(1).nullable() }),
])

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value }
}

function failure(code: string, message: string, path?: string): IpcResult<never> {
  return path === undefined ? { ok: false, code, message } : { ok: false, code, message, path }
}

/** SFTP 失败统一走稳定错误码；未知异常不伪装成某个具体原因。 */
function fsFailure(error: unknown): IpcResult<never> {
  if (error instanceof SftpError) return failure(error.code, error.message)
  const message = error instanceof Error ? error.message : String(error)
  return failure('E_SFTP_UNKNOWN', message)
}

/** 上传的本地读取错误与远端错误分开；类型冲突在覆盖前就被主进程拒绝。 */
function uploadFailure(error: unknown): IpcResult<never> {
  if (error instanceof SftpError) return failure(error.code, error.message)
  if (error instanceof UploadError) return failure(error.code, error.message, error.path)
  const message = error instanceof Error ? error.message : String(error)
  return failure('E_UPLOAD_LOCAL', message)
}

/** 本地文件系统失败同样走稳定错误码；非法参数在 localfs 模块已收敛为 E_LOCALFS_PATH。 */
function localFsFailure(error: unknown): IpcResult<never> {
  if (error instanceof LocalFsError) return failure(error.code, error.message)
  return failure('E_LOCALFS_PATH', error instanceof Error ? error.message : String(error))
}

/** 递归删除保留底层错误码，并把实际出错的条目路径交给界面。 */
function removalFailure(error: unknown, targetPath: string, local: boolean): IpcResult<never> {
  const path = error instanceof RemovePathError ? error.path : targetPath
  const cause = error instanceof RemovePathError ? error.cause : error
  const result = local ? localFsFailure(cause) : fsFailure(cause)
  return result.ok ? failure('E_UNKNOWN', '删除失败', path) : { ...result, path }
}

function documentFailure(error: unknown): IpcResult<never> {
  if (error instanceof FileDocumentError) return failure(error.code, error.message)
  if (error instanceof LocalFsError) return localFsFailure(error)
  return fsFailure(error)
}


const CREDENTIAL_MISSING = failure('E_AUTH_REQUIRED', '该主机没有保存凭据，请重新输入')

/** 端到端测试用：给传输一个可观测的进行中窗口，用来验证「关标签前确认」。 */
async function delayForTestTransfer(): Promise<void> {
  const delayMs = Number(process.env['CMDPOWER_TEST_TRANSFER_DELAY_MS'] ?? 0)
  if (!Number.isFinite(delayMs) || delayMs <= 0) return
  await new Promise((resolve) => setTimeout(resolve, delayMs))
}

/** 端到端测试用：给递归删除一个可观察的进行中窗口。 */
async function delayForTestRemoval(): Promise<void> {
  const delayMs = Number(process.env['CMDPOWER_TEST_REMOVE_DELAY_MS'] ?? 0)
  if (!Number.isFinite(delayMs) || delayMs <= 0) return
  await new Promise((resolve) => setTimeout(resolve, delayMs))
}

export function registerIpc(deps: IpcDependencies): {
  sessions: SessionManager
  flushSessionState: () => Promise<void>
  dispose: () => void
} {
  const sessions = new SessionManager(deps.pool, {
    onCwd: (sessionId, path) => {
      if (process.env['CMDPOWER_DEBUG']) console.log('[ipc] cwd', sessionId, path)
      deps.getWindow()?.webContents.send(IPC.sessionCwd, { sessionId, path })
    },
  })
  // 采样目标由渲染层推送：本地/无会话为 local，SSH 页签带 hostId 与连接后的 sessionId。
  let metricsTarget: MetricsTarget = { kind: 'local' }
  const metrics = createMetrics({
    send: (update) => deps.getWindow()?.webContents.send(IPC.metricsUpdate, update),
    getTarget: () => metricsTarget,
    exec: (sessionId, command, timeoutMs) => sessions.exec(sessionId, command, timeoutMs),
  })
  // 指标 e2e 用假事件注入并自行观测 setTarget，此时不能启动采样器覆盖注入值；setTarget handler 仍注册。
  if (process.env['CMDPOWER_TEST_METRICS'] !== '1') metrics.start()
  const pendingHostKeys = new Map<string, (accepted: boolean) => void>()
  /** 进行中的传输：transferId → 所属会话 + AbortController，用于取消与关标签前确认。 */
  const transfers = new Map<string, { sessionId: string; controller: AbortController }>()

  const activeTransfers = (sessionId: string): number => {
    let count = 0
    for (const entry of transfers.values()) if (entry.sessionId === sessionId) count += 1
    return count
  }

  const emitProgress = (progress: TransferProgress): void => {
    deps.getWindow()?.webContents.send(IPC.fsProgress, progress)
  }

  const askHostKey = (prompt: Omit<HostKeyPromptPayload, 'requestId'>): Promise<boolean> => {
    const window = deps.getWindow()
    if (!window) return Promise.resolve(false)
    const requestId = randomUUID()
    return new Promise<boolean>((resolve) => {
      pendingHostKeys.set(requestId, resolve)
      window.webContents.send(IPC.hostKeyPrompt, { requestId, ...prompt })
    })
  }

  const sinkFor = (mainPort: Electron.MessagePortMain): TerminalSink => {
    const handlers = new Set<(command: TerminalPortCommand) => void>()
    mainPort.on('message', (event) => {
      const command = event.data as TerminalPortCommand
      if (process.env['CMDPOWER_DEBUG']) {
        console.log('[ipc] port command', command.t, command.t === 'resize' ? `${command.cols}x${command.rows}` : '')
      }
      try {
        for (const handler of handlers) handler(command)
      } catch (error) {
        console.log('[ipc] command handler failed', error instanceof Error ? error.message : String(error))
      }
    })
    mainPort.start()

    return {
      post: (message: TerminalPortMessage) => {
        try {
          mainPort.postMessage(message)
        } catch {
          // 渲染进程已销毁，忽略。
        }
      },
      onCommand: (handler) => {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
      close: () => {
        handlers.clear()
        try {
          mainPort.close()
        } catch {
          // 已经关闭。
        }
      },
    }
  }

  const resolveAuthReason = (reason: Extract<ResolvedHost, { ok: false }>['reason']): IpcResult<never> => {
    switch (reason) {
      case 'missing-secret':
        return CREDENTIAL_MISSING
      case 'key-unreadable':
        return failure('E_KEY_UNREADABLE', '私钥不可读：请检查 ~/.ssh/config 里的 IdentityFile 路径')
      case 'missing-username':
        return failure('E_MISSING_USER', '该主机没有配置用户名，且无法推断本机登录名')
      case 'unknown-host':
        return failure('E_UNKNOWN_HOST', '主机不存在')
    }
  }

  const openSession = async (input: SessionOpenInput): Promise<IpcResult<SessionOpenResult>> => {
    const window = deps.getWindow()
    if (!window) return failure('E_NO_WINDOW', '窗口不存在')

    const resolved = await deps.catalog.resolve(input.hostId, input.password)
    if (!resolved.ok) return resolveAuthReason(resolved.reason)
    const settings = await deps.settings.read()

    const sessionId = randomUUID()
    const { port1, port2 } = new MessageChannelMain()
    const sink = sinkFor(port2)

    const request: ConnectRequest = {
      host: resolved.target.host,
      port: resolved.target.port,
      username: resolved.target.username,
      auth: resolved.auth,
      hostKeyPolicy: {
        knownHosts: deps.knownHosts,
        confirmUnknownHost: (prompt) => askHostKey(prompt),
      },
    }

    // 先把端口交给渲染进程，再建会话：输出会先在端口里排队，不会丢首屏。
    window.webContents.postMessage(TERMINAL_PORT_CHANNEL, { type: TERMINAL_PORT_CHANNEL, sessionId }, [port1])

    try {
      await sessions.open({
        connect: request,
        cols: input.cols,
        rows: input.rows,
        sink,
        sessionId,
        initCommand: settings.initCommands[input.hostId],
      })
      return ok({ sessionId })
    } catch (error) {
      const code = error instanceof ConnectError ? error.code : 'E_UNKNOWN'
      const message = error instanceof Error ? error.message : String(error)
      sink.post({ t: 'error', code, message })
      sink.close()
      return failure(code, message)
    }
  }

  /** 本地终端：不连 SSH，直接在本机 PTY 里起 shell；失败码固定 E_LOCAL_SHELL。 */
  const openLocalSession = async (input: SessionOpenLocalInput): Promise<IpcResult<SessionOpenLocalResult>> => {
    const window = deps.getWindow()
    if (!window) return failure('E_NO_WINDOW', '窗口不存在')

    const settings = await deps.settings.read()
    const sessionId = randomUUID()
    const { port1, port2 } = new MessageChannelMain()
    const sink = sinkFor(port2)

    // 先把端口交给渲染进程，再起 shell：输出会先在端口里排队，不会丢首屏。
    window.webContents.postMessage(TERMINAL_PORT_CHANNEL, { type: TERMINAL_PORT_CHANNEL, sessionId }, [port1])

    try {
      const { shellName, cwd } = await sessions.openLocal({
        sessionId,
        sink,
        cols: input.cols,
        rows: input.rows,
        localShell: settings.localShell,
        localShellArgs: settings.localShellArgs,
      })
      return ok({ sessionId, shellName, cwd })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      sink.post({ t: 'error', code: 'E_LOCAL_SHELL', message })
      sink.close()
      return failure('E_LOCAL_SHELL', message)
    }
  }

  ipcMain.handle(IPC.appInfo, () =>
    ok({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      electron: process.versions.electron,
    }),
  )

  ipcMain.handle(IPC.hostsList, async (): Promise<IpcResult<HostSummary[]>> => ok(await deps.catalog.list()))

  ipcMain.handle(IPC.hostsAdd, async (_event, raw: unknown): Promise<IpcResult<HostSummary>> => {
    const parsed = addHostSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    try {
      return ok(await deps.hosts.add(parsed.data as AddHostInput))
    } catch (error) {
      return failure('E_KEYCHAIN', error instanceof Error ? error.message : '保存凭据失败')
    }
  })

  ipcMain.handle(IPC.hostsRemove, async (_event, hostId: unknown): Promise<IpcResult<RemoveHostResult>> => {
    if (typeof hostId !== 'string') return failure('E_BAD_INPUT', '参数不合法')
    // 导入条目来自 ~/.ssh/config，不允许在应用内删除；只允许改显示名。
    if (HostCatalog.isConfigHost(hostId)) {
      return failure('E_READONLY_HOST', '该主机来自 ~/.ssh/config，不能在这里删除')
    }
    return ok({ removed: await deps.hosts.remove(hostId) })
  })

  ipcMain.handle(IPC.hostsSetAlias, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = setAliasSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    const { hostId, name } = parsed.data
    if (!HostCatalog.isConfigHost(hostId)) return failure('E_BAD_INPUT', '只有导入条目支持改显示名')
    await deps.catalog.setAlias(hostId.slice('ssh-config:'.length), name)
    return ok(null)
  })

  ipcMain.handle(IPC.hostKeyAnswer, (_event, raw: unknown): IpcResult<null> => {
    const payload = raw as HostKeyAnswerPayload
    const resolve = pendingHostKeys.get(payload.requestId)
    if (!resolve) return failure('E_STALE_PROMPT', '该指纹确认已失效')
    pendingHostKeys.delete(payload.requestId)
    resolve(payload.accepted)
    return ok(null)
  })

  ipcMain.handle(IPC.knownHostsList, async (): Promise<IpcResult<KnownHostDto[]>> => {
    const entries = await deps.knownHosts.list()
    return ok(
      entries.map((entry) => ({
        host: entry.host,
        keyType: entry.keyType,
        fingerprint: fingerprintSha256(entry.keyBase64),
      })),
    )
  })

  ipcMain.handle(IPC.knownHostsRemove, async (_event, pattern: unknown): Promise<IpcResult<boolean>> => {
    if (typeof pattern !== 'string' || pattern.length === 0) return failure('E_BAD_INPUT', '参数不合法')
    return ok(await deps.knownHosts.remove(pattern))
  })

  ipcMain.handle(IPC.historyList, async (): Promise<IpcResult<HistoryEntryDto[]>> => ok(await deps.history.list()))

  ipcMain.handle(IPC.historyRecord, async (_event, raw: unknown): Promise<IpcResult<HistoryEntryDto[]>> => {
    const parsed = historyRecordSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    return ok(await deps.history.record(parsed.data))
  })

  ipcMain.handle(IPC.historyClear, async (): Promise<IpcResult<null>> => {
    await deps.history.clear()
    return ok(null)
  })

  ipcMain.handle(IPC.historyClearHost, async (_event, hostId: unknown): Promise<IpcResult<null>> => {
    if (typeof hostId !== 'string' || hostId.length === 0) return failure('E_BAD_INPUT', '参数不合法')
    await deps.history.clearForHost(hostId)
    return ok(null)
  })

  ipcMain.handle(IPC.settingsGet, async (): Promise<IpcResult<AppSettings>> => ok(await deps.settings.read()))

  ipcMain.handle(IPC.clipboardRead, async (): Promise<IpcResult<string>> => ok(await clipboard.readText()))

  ipcMain.handle(IPC.clipboardWrite, (_event, text: unknown): IpcResult<null> => {
    if (typeof text !== 'string') return failure('E_BAD_INPUT', '参数不合法')
    clipboard.writeText(text)
    return ok(null)
  })

  ipcMain.handle(IPC.settingsUpdate, async (_event, raw: unknown): Promise<IpcResult<AppSettings>> => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return failure('E_BAD_INPUT', '参数不合法')
    // 字段级校验与回落由 SettingsStore 的 normalize 负责：手改坏的配置不会让应用起不来。
    const updated = await deps.settings.update(raw as SettingsPatch)
    applyWindowTheme(deps.getWindow(), updated.theme)
    // 只有持久化成功后才同步调度：关闭自动更新立即停止后续自动检查，手动检查仍可用。
    deps.updates.setAutoUpdateEnabled(updated.autoUpdate)
    return ok(updated)
  })

  ipcMain.handle(IPC.updatesGetState, (): IpcResult<UpdateState> => ok(deps.updates.getState()))

  ipcMain.handle(IPC.updatesCheck, (): IpcResult<null> => {
    void deps.updates.check()
    return ok(null)
  })

  ipcMain.handle(IPC.updatesConfirm, (): IpcResult<null> => {
    deps.updates.confirm()
    return ok(null)
  })

  ipcMain.handle(IPC.updatesConfirmSafety, (): IpcResult<null> => {
    deps.updates.confirmSafety()
    return ok(null)
  })

  ipcMain.handle(IPC.updatesLater, (): IpcResult<null> => {
    deps.updates.later()
    return ok(null)
  })

  ipcMain.handle(IPC.updatesSetBlockers, (_event, raw: unknown): IpcResult<null> => {
    const parsed = updateBlockersSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    deps.updates.setBlockers(parsed.data)
    return ok(null)
  })

  ipcMain.handle(IPC.updatesCancelCountdown, (): IpcResult<null> => {
    deps.updates.cancelCountdown()
    return ok(null)
  })

  ipcMain.handle(IPC.updatesInstallReady, (): IpcResult<null> => {
    deps.updates.installReady()
    return ok(null)
  })

  ipcMain.handle(IPC.updatesRetry, (): IpcResult<null> => {
    void deps.updates.retry()
    return ok(null)
  })

  ipcMain.handle(IPC.sessionStateGet, async (): Promise<IpcResult<SessionSnapshot | null>> =>
    ok(await deps.sessionState.read()),
  )

  ipcMain.handle(IPC.sessionStateSave, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const snapshot = normalizeSessionSnapshot(raw)
    if (!snapshot) return failure('E_BAD_INPUT', '参数不合法')
    await deps.sessionState.save(snapshot)
    return ok(null)
  })

  ipcMain.handle(IPC.sessionOpen, async (_event, raw: unknown): Promise<IpcResult<SessionOpenResult>> => {
    const parsed = sessionOpenSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    return await openSession(parsed.data)
  })

  ipcMain.handle(
    IPC.sessionOpenLocal,
    async (_event, raw: unknown): Promise<IpcResult<SessionOpenLocalResult>> => {
      const parsed = sessionOpenLocalSchema.safeParse(raw)
      if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
      return await openLocalSession(parsed.data)
    },
  )

  ipcMain.handle(IPC.sessionClose, (_event, sessionId: unknown): IpcResult<boolean> => {
    if (typeof sessionId !== 'string') return failure('E_BAD_INPUT', '参数不合法')
    return ok(sessions.close(sessionId))
  })

  ipcMain.handle(IPC.sessionHasTransfers, (_event, sessionId: unknown): IpcResult<SessionTransfersResult> => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return failure('E_BAD_INPUT', '参数不合法')
    return ok({ active: activeTransfers(sessionId) })
  })

  ipcMain.handle(IPC.sessionCancelTransfers, (_event, sessionId: unknown): IpcResult<boolean> => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return failure('E_BAD_INPUT', '参数不合法')
    let cancelled = false
    for (const entry of transfers.values()) {
      if (entry.sessionId !== sessionId) continue
      entry.controller.abort()
      cancelled = true
    }
    return ok(cancelled)
  })

  ipcMain.handle(IPC.fsHomeDir, async (_event, sessionId: unknown): Promise<IpcResult<FsHomeDirResult>> => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return failure('E_BAD_INPUT', '参数不合法')
    try {
      return ok({ path: await sessions.homeDir(sessionId) })
    } catch {
      // 拿不到家目录只是 `~` 候选不可用，不影响终端与文件面板。
      return ok({})
    }
  })

  ipcMain.handle(IPC.fsListDir, async (_event, raw: unknown): Promise<IpcResult<RemoteEntryDto[]>> => {
    const parsed = fsListSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      const fs = await sessions.remoteFs((parsed.data as FsListInput).sessionId)
      return ok(await fs.listDir((parsed.data as FsListInput).path))
    } catch (error) {
      return fsFailure(error)
    }
  })

  ipcMain.handle(IPC.fsReadDocument, async (_event, raw: unknown): Promise<IpcResult<FileDocumentDto>> => {
    const parsed = fsReadDocumentSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsReadDocumentInput
    try {
      if (!sessions.has(input.sessionId)) throw new FileDocumentError('E_DOCUMENT_NO_SESSION')
      const fs = await sessions.remoteFs(input.sessionId)
      const entry = await fs.stat(input.path)
      if (entry.type !== 'file') throw new FileDocumentError('E_DOCUMENT_NOT_REGULAR')
      if (entry.size > FILE_DOCUMENT_LIMIT) throw new FileDocumentError('E_DOCUMENT_TOO_LARGE')
      return ok(decodeDocument(await fs.readBytes(input.path)))
    } catch (error) {
      return documentFailure(error)
    }
  })

  ipcMain.handle(IPC.fsSaveText, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsSaveTextSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsSaveTextInput
    try {
      const encoded = encodeTextDocument(input.text, input.format)
      if (!sessions.has(input.sessionId)) throw new FileDocumentError('E_DOCUMENT_NO_SESSION')
      const fs = await sessions.remoteFs(input.sessionId)
      const entry = await fs.stat(input.path)
      if (entry.type !== 'file') throw new FileDocumentError('E_DOCUMENT_NOT_REGULAR')
      await fs.writeBytes(input.path, Buffer.from(encoded))
      return ok(null)
    } catch (error) {
      return documentFailure(error)
    }
  })

  ipcMain.handle(IPC.fsMkdir, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsMkdirSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      const fs = await sessions.remoteFs((parsed.data as FsMkdirInput).sessionId)
      await fs.mkdir((parsed.data as FsMkdirInput).path)
      return ok(null)
    } catch (error) {
      return fsFailure(error)
    }
  })

  ipcMain.handle(IPC.fsRename, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsRenameSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      const fs = await sessions.remoteFs((parsed.data as FsRenameInput).sessionId)
      await fs.rename((parsed.data as FsRenameInput).from, (parsed.data as FsRenameInput).to)
      return ok(null)
    } catch (error) {
      return fsFailure(error)
    }
  })

  ipcMain.handle(IPC.fsRemove, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsRemoveSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsRemoveInput
    try {
      const fs = await sessions.remoteFs(input.sessionId)
      await delayForTestRemoval()
      if (input.kind === 'dir') await fs.removeTree(input.path)
      else await fs.remove(input.path)
      return ok(null)
    } catch (error) {
      return removalFailure(error, input.path, false)
    }
  })

  ipcMain.handle(IPC.fsPickUpload, async (): Promise<IpcResult<FsPickUploadResult>> => {
    // 端到端测试用环境变量注入本地路径，绕开原生对话框。
    const seam = process.env['CMDPOWER_TEST_UPLOAD_PATH']
    if (seam) return ok({ paths: seam.split(';').filter((path) => path.length > 0) })
    const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] })
    return ok({ paths: result.canceled ? [] : result.filePaths })
  })

  ipcMain.handle(IPC.fsPickUploadFolders, async (): Promise<IpcResult<FsPickUploadResult>> => {
    const seam = process.env['CMDPOWER_TEST_UPLOAD_FOLDER_PATH']
    if (seam) return ok({ paths: seam.split(';').filter((path) => path.length > 0) })
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'multiSelections'] })
    return ok({ paths: result.canceled ? [] : result.filePaths })
  })

  ipcMain.handle(IPC.fsPickDownloadDir, async (): Promise<IpcResult<FsPickDownloadDirResult>> => {
    const seam = process.env['CMDPOWER_TEST_DOWNLOAD_DIR']
    if (seam) return ok({ path: seam })
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return ok({ path: result.canceled ? undefined : result.filePaths[0] })
  })

  ipcMain.handle(IPC.fsCheckConflicts, async (_event, raw: unknown): Promise<IpcResult<FsCheckConflictsResult>> => {
    const parsed = fsConflictsSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsCheckConflictsInput
    try {
      const fs = await sessions.remoteFs(input.sessionId)
      const conflicts = await checkUploadConflicts(fs, input.remoteDir, input.candidates)
      return ok({ conflicts })
    } catch (error) {
      return uploadFailure(error)
    }
  })

  ipcMain.handle(IPC.fsUpload, async (_event, raw: unknown): Promise<IpcResult<FsUploadResult>> => {
    const parsed = fsUploadSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsUploadInput
    const transferId = randomUUID()
    const controller = new AbortController()
    transfers.set(transferId, { sessionId: input.sessionId, controller })
    try {
      const fs = await sessions.remoteFs(input.sessionId)
      const result = await uploadLocalPaths(fs, input.remoteDir, input.localPaths, input.conflict, {
        onProgress: (name, transferred, total) => {
          emitProgress({
            transferId,
            sessionId: input.sessionId,
            direction: 'upload',
            name,
            transferred,
            total,
          })
        },
        signal: controller.signal,
      })
      return ok(result)
    } catch (error) {
      return uploadFailure(error)
    } finally {
      transfers.delete(transferId)
    }
  })

  ipcMain.handle(IPC.fsUploadBytes, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsUploadBytesSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsUploadBytesInput
    const transferId = randomUUID()
    try {
      const fs = await sessions.remoteFs(input.sessionId)
      const existing = new Map((await fs.listDir(input.remoteDir)).map((entry) => [entry.name, entry.type]))
      let targetName = input.name
      const existingType = existing.get(input.name)
      if (existingType !== undefined) {
        if (input.conflict === 'skip') return ok(null)
        if (input.conflict === 'rename') targetName = uniqueName(input.name, new Set(existing.keys()))
        else if (existingType !== 'file') {
          return failure('E_UPLOAD_TYPE_CONFLICT', 'cannot overwrite a different entry type', input.name)
        }
      }
      const remotePath = input.remoteDir === '/' ? `/${targetName}` : `${input.remoteDir}/${targetName}`
      const data = Buffer.from(input.data)
      emitProgress({
        transferId,
        sessionId: input.sessionId,
        direction: 'upload',
        name: targetName,
        transferred: 0,
        total: data.length,
      })
      await fs.writeBytes(remotePath, data)
      emitProgress({
        transferId,
        sessionId: input.sessionId,
        direction: 'upload',
        name: targetName,
        transferred: data.length,
        total: data.length,
      })
      return ok(null)
    } catch (error) {
      return fsFailure(error)
    }
  })

  ipcMain.handle(IPC.fsCancel, (_event, transferId: unknown): IpcResult<boolean> => {
    if (typeof transferId !== 'string') return failure('E_BAD_INPUT', '参数不合法')
    const entry = transfers.get(transferId)
    if (!entry) return ok(false)
    entry.controller.abort()
    return ok(true)
  })

  ipcMain.handle(IPC.fsDownload, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsDownloadSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsDownloadInput
    const transferId = randomUUID()
    const controller = new AbortController()
    transfers.set(transferId, { sessionId: input.sessionId, controller })
    try {
      await delayForTestTransfer()
      const fs = await sessions.remoteFs(input.sessionId)
      const name = basename(input.remotePath)
      await fs.download(
        input.remotePath,
        join(input.localDir, name),
        (transferred, total) => {
          emitProgress({
            transferId,
            sessionId: input.sessionId,
            direction: 'download',
            name,
            transferred,
            total,
          })
        },
        controller.signal,
      )
      return ok(null)
    } catch (error) {
      return fsFailure(error)
    } finally {
      transfers.delete(transferId)
    }
  })

  // 本地文件系统：与 SFTP 通道并列，语义相同但不做 root jail（设计 D4）。
  ipcMain.handle(IPC.localFsListDir, async (_event, raw: unknown): Promise<IpcResult<LocalEntryDto[]>> => {
    const parsed = localFsPathSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      return ok(await localListDir(parsed.data.path))
    } catch (error) {
      return localFsFailure(error)
    }
  })

  ipcMain.handle(IPC.localFsReadDocument, async (_event, raw: unknown): Promise<IpcResult<FileDocumentDto>> => {
    const parsed = localFsPathSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as LocalFsReadDocumentInput
    try {
      return ok(decodeDocument(await localReadRegularFile(input.path)))
    } catch (error) {
      return documentFailure(error)
    }
  })

  ipcMain.handle(IPC.localFsSaveText, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = localFsSaveTextSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as LocalFsSaveTextInput
    try {
      await localOverwriteRegularFile(input.path, encodeTextDocument(input.text, input.format))
      return ok(null)
    } catch (error) {
      return documentFailure(error)
    }
  })

  ipcMain.handle(IPC.localFsMkdir, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = localFsPathSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      await localMkdir(parsed.data.path)
      return ok(null)
    } catch (error) {
      return localFsFailure(error)
    }
  })

  ipcMain.handle(IPC.localFsWriteFile, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = localFsPathSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      await localWriteFile(parsed.data.path)
      return ok(null)
    } catch (error) {
      return localFsFailure(error)
    }
  })

  ipcMain.handle(IPC.localFsRename, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = localFsRenameSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    try {
      await localRename(parsed.data.from, parsed.data.to)
      return ok(null)
    } catch (error) {
      return localFsFailure(error)
    }
  })

  ipcMain.handle(IPC.localFsRemove, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = localFsRemoveSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as LocalFsRemoveInput
    try {
      await delayForTestRemoval()
      await localRemove(input.path, input.kind)
      return ok(null)
    } catch (error) {
      return removalFailure(error, input.path, true)
    }
  })

  ipcMain.handle(IPC.localFsHomeDir, (): IpcResult<LocalFsHomeDirResult> => ok({ path: localHomeDir() }))

  // git 状态按来源分流：本地走 execFile，远端走该会话的 SSH exec 通道（设计 D5）。
  // 两条分支都已在各自模块里把失败吞成空结果，所以这里不会出现 git 相关错误码。
  ipcMain.handle(IPC.gitStatus, async (_event, raw: unknown): Promise<IpcResult<GitStatusDto>> => {
    const parsed = gitStatusSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    const input = parsed.data
    return ok(await gitStatusOf(sessions, input))
  })

  ipcMain.handle(IPC.metricsSetTarget, (_event, raw: unknown): IpcResult<null> => {
    const parsed = metricsTargetSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    metricsTarget = parsed.data
    // 目标变化时按来源清空或恢复读数并推送（切到本地恢复本机值、切到 SSH 先显示 —）；不采样、不探测。
    metrics.setTarget(metricsTarget)
    return ok(null)
  })

  return {
    sessions,
    flushSessionState: () => deps.sessionState.flush(),
    dispose: () => {
      metrics.stop()
      for (const resolve of pendingHostKeys.values()) resolve(false)
      pendingHostKeys.clear()
      for (const entry of transfers.values()) entry.controller.abort()
      transfers.clear()
      sessions.closeAll()
    },
  }
}

/** 供主进程初始化时使用：known_hosts 固定放在 userData 下。 */
export function knownHostsPath(): string {
  return join(app.getPath('userData'), 'known_hosts')
}

export function hostPatternFor(host: string, port: number): string {
  return hostPattern(host, port)
}
