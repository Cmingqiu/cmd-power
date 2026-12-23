import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronUpdaterMock = vi.hoisted(() => {
  class MockUpdater {
    autoDownload = true
    autoInstallOnAppQuit = true
    allowPrerelease = true
    allowDowngrade = true
    downloadCalls = 0
    installCalls: [boolean | undefined, boolean | undefined][] = []
    checkResult: { isUpdateAvailable: boolean; updateInfo: { version: string } } = {
      isUpdateAvailable: false,
      updateInfo: { version: '1.0.0' },
    }
    private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()

    on(event: string, handler: (...args: unknown[]) => void): this {
      const handlers = this.listeners.get(event) ?? new Set<(...args: unknown[]) => void>()
      handlers.add(handler)
      this.listeners.set(event, handlers)
      return this
    }

    emit(event: string, ...args: unknown[]): void {
      for (const handler of [...(this.listeners.get(event) ?? [])]) handler(...args)
    }

    removeAllListeners(): void {
      this.listeners.clear()
    }

    async checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } }> {
      return this.checkResult
    }

    async downloadUpdate(): Promise<string[]> {
      this.downloadCalls += 1
      return []
    }

    quitAndInstall(silent?: boolean, runAfter?: boolean): void {
      this.installCalls.push([silent, runAfter])
    }
  }
  return { updater: new MockUpdater() }
})

vi.mock('electron-updater', () => ({ autoUpdater: electronUpdaterMock.updater }))

import { createElectronUpdateBackend } from '../../src/main/updates/electron-backend'

describe('真实 electron-updater 适配器', () => {
  beforeEach(() => {
    const updater = electronUpdaterMock.updater
    updater.autoDownload = true
    updater.autoInstallOnAppQuit = true
    updater.allowPrerelease = true
    updater.allowDowngrade = true
    updater.downloadCalls = 0
    updater.installCalls = []
    updater.removeAllListeners()
  })

  it('禁止自动下载、普通退出自动安装、预发布与降级，并映射检查结果', async () => {
    const updater = electronUpdaterMock.updater
    const backend = createElectronUpdateBackend()
    expect(updater.autoDownload).toBe(false)
    expect(updater.autoInstallOnAppQuit).toBe(false)
    expect(updater.allowPrerelease).toBe(false)
    expect(updater.allowDowngrade).toBe(false)

    updater.checkResult = { isUpdateAvailable: true, updateInfo: { version: '2.0.0' } }
    await expect(backend.checkForUpdates()).resolves.toEqual({ kind: 'available', version: '2.0.0' })
    updater.checkResult = { isUpdateAvailable: false, updateInfo: { version: '0.1.0' } }
    await expect(backend.checkForUpdates()).resolves.toEqual({ kind: 'not-available' })
  })

  it('转发进度、下载完成与错误事件；下载走 autoUpdater，安装透传静默与自启参数', async () => {
    const updater = electronUpdaterMock.updater
    const backend = createElectronUpdateBackend()
    const percents: number[] = []
    const downloaded: { version: string; downloadedFile: string }[] = []
    const errors: unknown[] = []
    const offProgress = backend.onProgress((percent) => percents.push(percent))
    backend.onDownloaded((info) => downloaded.push(info))
    backend.onError((error) => errors.push(error))

    updater.emit('download-progress', { percent: 37.5 })
    updater.emit('update-downloaded', { version: '2.0.0', downloadedFile: 'C:\\tmp\\installer.exe' })
    const failure = new Error('下载中断')
    updater.emit('error', failure)
    expect(percents).toEqual([37.5])
    expect(downloaded).toEqual([{ version: '2.0.0', downloadedFile: 'C:\\tmp\\installer.exe' }])
    expect(errors).toEqual([failure])

    offProgress()
    updater.emit('download-progress', { percent: 80 })
    expect(percents).toEqual([37.5])
    await backend.downloadUpdate()
    expect(updater.downloadCalls).toBe(1)
    backend.quitAndInstall(true, true)
    expect(updater.installCalls).toEqual([[true, true]])

    updater.emit('error', new Error('没有订阅者也不应成为未捕获异常'))
  })
})
