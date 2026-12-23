import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => {
  class NotificationMock {
    static supported = true
    static instances: NotificationMock[] = []
    static isSupported = (): boolean => NotificationMock.supported
    readonly options: { title?: string; body?: string }
    readonly handlers = new Map<string, (...args: unknown[]) => void>()
    shown = false

    constructor(options: { title?: string; body?: string }) {
      this.options = options
      NotificationMock.instances.push(this)
    }

    on(event: string, handler: (...args: unknown[]) => void): void {
      this.handlers.set(event, handler)
    }

    show(): void {
      this.shown = true
    }

    click(): void {
      this.handlers.get('click')?.()
    }
  }
  return { NotificationMock }
})

vi.mock('electron', () => ({ Notification: electronMock.NotificationMock }))

import { createUpdateNotifier } from '../../src/main/updates/notifications'

function fakeWindow(minimized: boolean): {
  window: never
  calls: string[]
  setMinimized: (value: boolean) => void
} {
  const calls: string[] = []
  let isMinimized = minimized
  const window = {
    isDestroyed: () => false,
    isMinimized: () => isMinimized,
    restore: () => {
      isMinimized = false
      calls.push('restore')
    },
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
  }
  return { window: window as never, calls, setMinimized: (value) => (isMinimized = value) }
}

describe('更新系统通知', () => {
  beforeEach(() => {
    electronMock.NotificationMock.instances.length = 0
    electronMock.NotificationMock.supported = true
  })

  it('最小化时每个版本每次运行只发一条，点击通知恢复并聚焦窗口', () => {
    const { window, calls } = fakeWindow(true)
    const notify = createUpdateNotifier({ getWindow: () => window, enabled: true })

    notify({ phase: 'available', version: '1.2.3' })
    notify({ phase: 'available', version: '1.2.3' })
    notify({ phase: 'available', version: '1.3.0' })
    const instances = electronMock.NotificationMock.instances
    expect(instances).toHaveLength(2)
    expect(instances[0]?.shown).toBe(true)
    expect(instances[0]?.options.body).toContain('1.2.3')
    expect(instances[1]?.options.body).toContain('1.3.0')

    instances[0]?.click()
    expect(calls).toEqual(['restore', 'show', 'focus'])
  })

  it('非最小化、窗口不存在、系统不支持或假后端禁用模式都不构造真实通知', () => {
    const notifyWindow = fakeWindow(false)
    createUpdateNotifier({ getWindow: () => notifyWindow.window, enabled: true })({
      phase: 'available',
      version: '1.2.3',
    })
    createUpdateNotifier({ getWindow: () => undefined, enabled: true })({
      phase: 'available',
      version: '1.2.3',
    })
    const minimized = fakeWindow(true)
    electronMock.NotificationMock.supported = false
    createUpdateNotifier({ getWindow: () => minimized.window, enabled: true })({
      phase: 'available',
      version: '1.2.3',
    })
    electronMock.NotificationMock.supported = true
    createUpdateNotifier({ getWindow: () => minimized.window, enabled: false })({
      phase: 'available',
      version: '1.2.3',
    })
    expect(electronMock.NotificationMock.instances).toHaveLength(0)
  })
})
