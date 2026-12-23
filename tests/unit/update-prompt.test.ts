import { describe, expect, it } from 'vitest'
import { confirmUpdateLabel, visibleUpdatePrompt } from '../../src/renderer/src/updates/prompt'
import type { UpdateState } from '../../src/shared/ipc'

describe('应用内更新提示可见性', () => {
  it('发现新版本且未稍后时显示该版本', () => {
    expect(visibleUpdatePrompt({ phase: 'available', version: '1.2.3' }, null)).toBe('1.2.3')
  })

  it('同一版本点稍后后隐藏，版本号变化重新显示', () => {
    expect(visibleUpdatePrompt({ phase: 'available', version: '1.2.3' }, '1.2.3')).toBeNull()
    expect(visibleUpdatePrompt({ phase: 'available', version: '1.3.0' }, '1.2.3')).toBe('1.3.0')
  })

  it('已下载待安装的 ready 同样受稍后约束；检查与安全确认阶段不弹提示', () => {
    expect(visibleUpdatePrompt({ phase: 'ready', version: '1.3.0' }, null)).toBe('1.3.0')
    expect(visibleUpdatePrompt({ phase: 'ready', version: '1.3.0' }, '1.3.0')).toBeNull()
    const silent: UpdateState[] = [
      { phase: 'idle' },
      { phase: 'checking' },
      { phase: 'up-to-date' },
      { phase: 'safety', version: '1.3.0', next: 'download' },
      { phase: 'safety', version: '1.3.0', next: 'install' },
      { phase: 'error', stage: 'check', code: 'E_UPDATE_NETWORK' },
    ]
    for (const state of silent) expect(visibleUpdatePrompt(state, null)).toBeNull()
  })

  it('下载进度、倒计时、安装中与下载/安装失败始终可见，不受稍后版本影响', () => {
    const active: UpdateState[] = [
      { phase: 'downloading', version: '1.3.0', percent: 10 },
      { phase: 'countdown', version: '1.3.0', seconds: 3 },
      { phase: 'installing', version: '1.3.0' },
      { phase: 'error', stage: 'download', code: 'E_UPDATE_NETWORK', version: '1.3.0' },
      { phase: 'error', stage: 'install', code: 'E_UPDATE_UNKNOWN', version: '1.3.0' },
    ]
    for (const state of active) expect(visibleUpdatePrompt(state, '1.3.0')).toBe('1.3.0')
    expect(visibleUpdatePrompt({ phase: 'error', stage: 'download', code: 'E_UPDATE_UNKNOWN' }, null)).toBe('')
  })

  it('确认按钮随自动更新开关给出确认更新或下载并更新', () => {
    expect(confirmUpdateLabel(true)).toBe('确认更新')
    expect(confirmUpdateLabel(false)).toBe('下载并更新')
  })
})
