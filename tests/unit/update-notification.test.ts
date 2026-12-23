import { describe, expect, it } from 'vitest'
import { shouldNotifyUpdate } from '../../src/main/updates/notification-policy'
import type { UpdateState } from '../../src/shared/ipc'

const available: UpdateState = { phase: 'available', version: '1.2.3' }

describe('更新系统通知策略', () => {
  it('仅当窗口最小化、系统支持通知且未发送过该版本时通知一次', () => {
    const notified = new Set<string>()
    const context = { enabled: true, minimized: true, supported: true, notified }
    expect(shouldNotifyUpdate(available, context)).toBe('1.2.3')
    notified.add('1.2.3')
    expect(shouldNotifyUpdate(available, context)).toBeNull()
    expect(shouldNotifyUpdate({ phase: 'available', version: '1.3.0' }, context)).toBe('1.3.0')
  })

  it('非最小化、系统不支持或测试假后端禁用时不发通知', () => {
    const base = { enabled: true, minimized: false, supported: true, notified: new Set<string>() }
    expect(shouldNotifyUpdate(available, base)).toBeNull()
    expect(shouldNotifyUpdate(available, { ...base, minimized: true, supported: false })).toBeNull()
    expect(shouldNotifyUpdate(available, { ...base, minimized: true, enabled: false })).toBeNull()
  })

  it('只有 available 与 ready 才触发通知；其它阶段不弹系统通知', () => {
    const context = { enabled: true, minimized: true, supported: true, notified: new Set<string>() }
    expect(shouldNotifyUpdate({ phase: 'ready', version: '1.2.3' }, context)).toBe('1.2.3')
    const silent: UpdateState[] = [
      { phase: 'idle' },
      { phase: 'checking' },
      { phase: 'up-to-date' },
      { phase: 'error', stage: 'check', code: 'E_UPDATE_NETWORK' },
      { phase: 'downloading', version: '1.2.3', percent: 20 },
      { phase: 'safety', version: '1.2.3', next: 'install' },
      { phase: 'countdown', version: '1.2.3', seconds: 5 },
      { phase: 'installing', version: '1.2.3' },
    ]
    for (const state of silent) expect(shouldNotifyUpdate(state, context)).toBeNull()
  })
})
