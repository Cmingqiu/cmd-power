import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { app, dialog, ipcMain, MessageChannelMain, type BrowserWindow } from 'electron'
import { z } from 'zod'
import {
  IPC,
  TERMINAL_PORT_CHANNEL,
  type AddHostInput,
  type FsCheckConflictsInput,
  type FsCheckConflictsResult,
  type FsDownloadInput,
  type FsListInput,
  type FsMkdirInput,
  type FsPickDownloadDirResult,
  type FsPickUploadResult,
  type FsRemoveInput,
  type FsRenameInput,
  type FsUploadBytesInput,
  type FsUploadInput,
  type RemoteEntryDto,
  type HostKeyAnswerPayload,
  type HostKeyPromptPayload,
  type HostSummary,
  type IpcResult,
  type RemoveHostResult,
  type SessionOpenInput,
  type SessionOpenResult,
  type TerminalPortCommand,
  type TerminalPortMessage,
  type TransferProgress,
} from '../shared/ipc'
import { uniqueName } from './fs/unique-name'
import { HostCatalog, type ResolvedHost } from './hosts/catalog'
import { ConnectError, type ConnectRequest } from './ssh/connect'
import { hostPattern, type KnownHostsFile } from './ssh/known-hosts'
import type { SshPool } from './ssh/pool'
import { SessionManager, type TerminalSink } from './ssh/sessions'
import { SftpError } from './ssh/sftp'
import type { HostsStore } from './store/hosts'

export type IpcDependencies = {
  hosts: HostsStore
  catalog: HostCatalog
  knownHosts: KnownHostsFile
  pool: SshPool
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

const setAliasSchema = z.object({
  hostId: z.string().min(1),
  name: z.string(),
})

const fsListSchema = z.object({ sessionId: z.string().min(1), path: z.string().min(1) })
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
  names: z.array(z.string()),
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

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value }
}

function failure(code: string, message: string): IpcResult<never> {
  return { ok: false, code, message }
}

/** SFTP 失败统一走稳定错误码；未知异常不伪装成某个具体原因。 */
function fsFailure(error: unknown): IpcResult<never> {
  if (error instanceof SftpError) return failure(error.code, error.message)
  const message = error instanceof Error ? error.message : String(error)
  return failure('E_SFTP_UNKNOWN', message)
}


const CREDENTIAL_MISSING = failure('E_AUTH_REQUIRED', '该主机没有保存凭据，请重新输入')

export function registerIpc(deps: IpcDependencies): { sessions: SessionManager; dispose: () => void } {
  const sessions = new SessionManager(deps.pool, {
    onCwd: (sessionId, path) => {
      if (process.env['CMDPOWER_DEBUG']) console.log('[ipc] cwd', sessionId, path)
      deps.getWindow()?.webContents.send(IPC.sessionCwd, { sessionId, path })
    },
  })
  const pendingHostKeys = new Map<string, (accepted: boolean) => void>()
  /** 进行中的传输：transferId → AbortController，用于「取消」。 */
  const transfers = new Map<string, AbortController>()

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

  ipcMain.handle(IPC.appInfo, () =>
    ok({ version: app.getVersion(), platform: process.platform, electron: process.versions.electron }),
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

  ipcMain.handle(IPC.sessionOpen, async (_event, raw: unknown): Promise<IpcResult<SessionOpenResult>> => {
    const parsed = sessionOpenSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', parsed.error.issues[0]?.message ?? '参数不合法')
    return await openSession(parsed.data)
  })

  ipcMain.handle(IPC.sessionClose, (_event, sessionId: unknown): IpcResult<boolean> => {
    if (typeof sessionId !== 'string') return failure('E_BAD_INPUT', '参数不合法')
    return ok(sessions.close(sessionId))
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
    try {
      const fs = await sessions.remoteFs((parsed.data as FsRemoveInput).sessionId)
      const input = parsed.data as FsRemoveInput
      if (input.kind === 'dir') await fs.removeDir(input.path)
      else await fs.remove(input.path)
      return ok(null)
    } catch (error) {
      return fsFailure(error)
    }
  })

  ipcMain.handle(IPC.fsPickUpload, async (): Promise<IpcResult<FsPickUploadResult>> => {
    // 端到端测试用环境变量注入本地路径，绕开原生对话框。
    const seam = process.env['CMDPOWER_TEST_UPLOAD_PATH']
    if (seam) return ok({ paths: seam.split(';').filter((path) => path.length > 0) })
    const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] })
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
      const existing = new Set((await fs.listDir(input.remoteDir)).map((entry) => entry.name))
      return ok({ conflicts: input.names.filter((name) => existing.has(name)) })
    } catch (error) {
      return fsFailure(error)
    }
  })

  ipcMain.handle(IPC.fsUpload, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsUploadSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsUploadInput
    const transferId = randomUUID()
    const controller = new AbortController()
    transfers.set(transferId, controller)
    try {
      const fs = await sessions.remoteFs(input.sessionId)
      const existing = new Set((await fs.listDir(input.remoteDir)).map((entry) => entry.name))
      for (const localPath of input.localPaths) {
        const name = basename(localPath)
        let targetName = name
        if (existing.has(name)) {
          if (input.conflict === 'skip') continue
          if (input.conflict === 'rename') targetName = uniqueName(name, existing)
        }
        const remotePath = input.remoteDir === '/' ? `/${targetName}` : `${input.remoteDir}/${targetName}`
        await fs.upload(
          localPath,
          remotePath,
          (transferred, total) => {
            emitProgress({
              transferId,
              sessionId: input.sessionId,
              direction: 'upload',
              name: targetName,
              transferred,
              total,
            })
          },
          controller.signal,
        )
        existing.add(targetName)
      }
      return ok(null)
    } catch (error) {
      return fsFailure(error)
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
      const existing = new Set((await fs.listDir(input.remoteDir)).map((entry) => entry.name))
      let targetName = input.name
      if (existing.has(input.name)) {
        if (input.conflict === 'skip') return ok(null)
        if (input.conflict === 'rename') targetName = uniqueName(input.name, existing)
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
    const controller = transfers.get(transferId)
    if (!controller) return ok(false)
    controller.abort()
    return ok(true)
  })

  ipcMain.handle(IPC.fsDownload, async (_event, raw: unknown): Promise<IpcResult<null>> => {
    const parsed = fsDownloadSchema.safeParse(raw)
    if (!parsed.success) return failure('E_BAD_INPUT', '参数不合法')
    const input = parsed.data as FsDownloadInput
    const transferId = randomUUID()
    const controller = new AbortController()
    transfers.set(transferId, controller)
    try {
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

  return {
    sessions,
    dispose: () => {
      for (const resolve of pendingHostKeys.values()) resolve(false)
      pendingHostKeys.clear()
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

