import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerIpc, type IpcDependencies } from '../../src/main/ipc'
import { HistoryStore } from '../../src/main/store/history'
import { IPC } from '../../src/shared/ipc'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

/** registerIpc 只在调用时注册 handler，这里用假的 ipcMain 收集它们。 */
const { ipcHandlers } = vi.hoisted(() => ({ ipcHandlers: new Map<string, IpcHandler>() }))

vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '0.0.0' },
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      ipcHandlers.set(channel, handler)
    },
  },
  MessageChannelMain: class {},
}))

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-history-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function historyFile(dir: string): string {
  return join(dir, 'history.jsonl')
}

/** 直接写 JSONL 构造历史，避免为造大数据跑几千次 IPC。 */
async function seed(dir: string, lines: readonly unknown[]): Promise<void> {
  const text = lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')
  await writeFile(historyFile(dir), `${text}\n`, 'utf8')
}

async function fileLines(dir: string): Promise<string[]> {
  const text = await readFile(historyFile(dir), 'utf8')
  return text.split('\n').filter((line) => line.length > 0)
}

describe('HistoryStore', () => {
  it('记录后重建实例仍能读到，每行带主机标记', async () => {
    const dir = await tempDir()
    const store = new HistoryStore(dir)

    await store.record({ command: 'docker ps', hostId: 'host-a' })

    const lines = await fileLines(dir)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] as string)).toEqual({
      command: 'docker ps',
      hostId: 'host-a',
      lastUsed: expect.any(Number),
      useCount: 1,
    })

    const reopened = new HistoryStore(dir)
    await expect(reopened.list()).resolves.toEqual([
      { command: 'docker ps', hostId: 'host-a', lastUsed: expect.any(Number), useCount: 1 },
    ])
  })

  it('同一主机同一命令记录两次只保留一条：频次累加、最近使用时间刷新', async () => {
    const dir = await tempDir()
    await seed(dir, [{ command: 'ls -la', hostId: 'host-a', lastUsed: 100, useCount: 1 }])
    const store = new HistoryStore(dir)

    const entries = await store.record({ command: 'ls -la', hostId: 'host-a' })

    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ command: 'ls -la', hostId: 'host-a', useCount: 2 })
    expect(entries[0]?.lastUsed).toBeGreaterThan(100)
    // 去重结果必须落盘，而不是只留在内存里。
    await expect(new HistoryStore(dir).list()).resolves.toMatchObject([
      { command: 'ls -la', hostId: 'host-a', useCount: 2 },
    ])
  })

  it('不同主机的同名命令各自一条', async () => {
    const dir = await tempDir()
    const store = new HistoryStore(dir)

    await store.record({ command: 'ls', hostId: 'host-a' })
    const entries = await store.record({ command: 'ls', hostId: 'host-b' })

    expect(entries.map((entry) => entry.hostId).sort()).toEqual(['host-a', 'host-b'])
    expect(entries.every((entry) => entry.useCount === 1)).toBe(true)
    await expect(new HistoryStore(dir).list()).resolves.toHaveLength(2)
  })

  it('clear 清空全部历史并落盘', async () => {
    const dir = await tempDir()
    const store = new HistoryStore(dir)
    await store.record({ command: 'docker ps', hostId: 'host-a' })
    await store.record({ command: 'kubectl get pods', hostId: 'host-b' })

    await store.clear()

    await expect(store.list()).resolves.toEqual([])
    await expect(new HistoryStore(dir).list()).resolves.toEqual([])
    await expect(readFile(historyFile(dir), 'utf8')).resolves.toBe('')
  })

  it('clearForHost 只删该主机的行，其他主机的保留', async () => {
    const dir = await tempDir()
    const store = new HistoryStore(dir)
    await store.record({ command: 'docker ps', hostId: 'host-a' })
    await store.record({ command: 'kubectl get pods', hostId: 'host-b' })
    await store.record({ command: 'sudo systemctl restart nginx', hostId: 'host-a' })

    await store.clearForHost('host-a')

    const expected = [{ command: 'kubectl get pods', hostId: 'host-b', useCount: 1 }]
    await expect(store.list()).resolves.toMatchObject(expected)
    await expect(new HistoryStore(dir).list()).resolves.toMatchObject(expected)
  })

  it('超过 5000 行时按行数轮转：只保留最近使用的 2500 条并重写文件', async () => {
    const dir = await tempDir()
    await seed(
      dir,
      Array.from({ length: 6000 }, (_, index) => ({
        command: `cmd-${index}`,
        hostId: 'host-a',
        lastUsed: index,
        useCount: 1,
      })),
    )

    const entries = await new HistoryStore(dir).list()

    expect(entries).toHaveLength(2500)
    expect(entries[0]?.command).toBe('cmd-5999')
    expect(entries.at(-1)?.command).toBe('cmd-3500')
    await expect(fileLines(dir)).resolves.toHaveLength(2500)
  })

  it('已满 5000 行时再记录一条触发轮转，新记录一定保留', async () => {
    const dir = await tempDir()
    await seed(
      dir,
      Array.from({ length: 5000 }, (_, index) => ({
        command: `cmd-${index}`,
        hostId: 'host-a',
        lastUsed: 1000 + index,
        useCount: 1,
      })),
    )
    const store = new HistoryStore(dir)

    const entries = await store.record({ command: 'fresh', hostId: 'host-b' })

    expect(entries).toHaveLength(2500)
    expect(entries[0]).toMatchObject({ command: 'fresh', hostId: 'host-b', useCount: 1 })
    expect(entries.some((entry) => entry.command === 'cmd-0')).toBe(false)
    await expect(fileLines(dir)).resolves.toHaveLength(2500)
  })

  it('读取时忽略坏行，只保留合法条目', async () => {
    const dir = await tempDir()
    await seed(dir, [
      { command: 'ls', hostId: 'host-a', lastUsed: 200, useCount: 1 },
      '{ not json',
      '',
      '{"command":123,"hostId":"host-a","lastUsed":1,"useCount":1}',
      '{"command":"pwd"}',
      { command: 'pwd', hostId: 'host-b', lastUsed: 100, useCount: 1 },
    ])

    await expect(new HistoryStore(dir).list()).resolves.toMatchObject([
      { command: 'ls', hostId: 'host-a' },
      { command: 'pwd', hostId: 'host-b' },
    ])
  })

  it('历史文件不存在时返回空列表', async () => {
    const dir = await tempDir()
    await expect(new HistoryStore(dir).list()).resolves.toEqual([])
  })
})

type HandlerResult = { ok: boolean; code?: string; value?: unknown }

function registerHistoryIpc(history: HistoryStore): void {
  registerIpc({
    hosts: undefined as unknown as IpcDependencies['hosts'],
    catalog: undefined as unknown as IpcDependencies['catalog'],
    knownHosts: undefined as unknown as IpcDependencies['knownHosts'],
    pool: undefined as unknown as IpcDependencies['pool'],
    settings: undefined as unknown as IpcDependencies['settings'],
    sessionState: undefined as unknown as IpcDependencies['sessionState'],
    updates: undefined as unknown as IpcDependencies['updates'],
    history,
    getWindow: () => undefined,
  })
}

async function invoke(channel: string, raw?: unknown): Promise<HandlerResult> {
  const handler = ipcHandlers.get(channel)
  if (!handler) throw new Error(`未注册的 IPC handler: ${channel}`)
  return (await handler({}, raw)) as HandlerResult
}

describe('history IPC 入参校验', () => {
  it('record 的 command/hostId 不合法时返回 E_BAD_INPUT', async () => {
    const dir = await tempDir()
    registerHistoryIpc(new HistoryStore(dir))

    await expect(invoke(IPC.historyRecord, { command: '', hostId: 'host-a' })).resolves.toMatchObject({
      ok: false,
      code: 'E_BAD_INPUT',
    })
    await expect(invoke(IPC.historyRecord, { command: 'ls' })).resolves.toMatchObject({
      ok: false,
      code: 'E_BAD_INPUT',
    })
    await expect(invoke(IPC.historyRecord, { command: 'ls', hostId: '' })).resolves.toMatchObject({
      ok: false,
      code: 'E_BAD_INPUT',
    })
    await expect(invoke(IPC.historyRecord, null)).resolves.toMatchObject({ ok: false, code: 'E_BAD_INPUT' })
  })

  it('record 合法时写入并返回写入后的完整列表', async () => {
    const dir = await tempDir()
    registerHistoryIpc(new HistoryStore(dir))

    await expect(invoke(IPC.historyRecord, { command: 'docker ps', hostId: 'host-a' })).resolves.toMatchObject({
      ok: true,
      value: [{ command: 'docker ps', hostId: 'host-a', useCount: 1 }],
    })
    await expect(invoke(IPC.historyList)).resolves.toMatchObject({
      ok: true,
      value: [{ command: 'docker ps', hostId: 'host-a' }],
    })
  })

  it('clear 清空历史并返回 null', async () => {
    const dir = await tempDir()
    const history = new HistoryStore(dir)
    registerHistoryIpc(history)
    await invoke(IPC.historyRecord, { command: 'ls', hostId: 'host-a' })

    await expect(invoke(IPC.historyClear)).resolves.toEqual({ ok: true, value: null })
    await expect(history.list()).resolves.toEqual([])
  })

  it('clearHost 的 hostId 不合法时返回 E_BAD_INPUT', async () => {
    const dir = await tempDir()
    registerHistoryIpc(new HistoryStore(dir))

    await expect(invoke(IPC.historyClearHost, '')).resolves.toMatchObject({ ok: false, code: 'E_BAD_INPUT' })
    await expect(invoke(IPC.historyClearHost, 42)).resolves.toMatchObject({ ok: false, code: 'E_BAD_INPUT' })
  })

  it('clearHost 只清该主机并返回 null', async () => {
    const dir = await tempDir()
    const history = new HistoryStore(dir)
    registerHistoryIpc(history)
    await invoke(IPC.historyRecord, { command: 'ls', hostId: 'host-a' })
    await invoke(IPC.historyRecord, { command: 'pwd', hostId: 'host-b' })

    await expect(invoke(IPC.historyClearHost, 'host-a')).resolves.toEqual({ ok: true, value: null })
    await expect(history.list()).resolves.toMatchObject([{ command: 'pwd', hostId: 'host-b' }])
  })
})
