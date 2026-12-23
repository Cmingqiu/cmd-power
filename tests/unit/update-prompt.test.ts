import { describe, expect, it } from 'vitest'
import { visibleUpdatePrompt } from '../../src/renderer/src/updates/prompt'
import type { UpdateState } from '../../src/shared/ipc'

describe('应用内更新提示可见性', () => {
  it('发现新版本且未稍后时显示该版本', () => {
    expect(visibleUpdatePrompt({ phase: 'available', version: '1.2.3' }, null)).toBe('1.2.3')
  })

  it('同一版本点稍后后隐藏，版本号变化重新显示', () => {
    expect(visibleUpdatePrompt({ phase: 'available', version: '1.2.3' }, '1.2.3')).toBeNull()
    expect(visibleUpdatePrompt({ phase: 'available', version: '1.3.0' }, '1.2.3')).toBe('1.3.0')
  })

  it('已下载待安装的 ready 同样受稍后约束；其余阶段不弹提示', () => {
    expect(visibleUpdatePrompt({ phase: 'ready', version: '1.3.0' }, null)).toBe('1.3.0')
    expect(visibleUpdatePrompt({ phase: 'ready', version: '1.3.0' }, '1.3.0')).toBeNull()
    const silent: UpdateState[] = [
      { phase: 'idle' },
      { phase: 'checking' },
      { phase: 'up-to-date' },
      { phase: 'downloading', version: '1.3.0', percent: 10 },
      { phase: 'safety', version: '1.3.0', next: 'download' },
      { phase: 'countdown', version: '1.3.0', seconds: 3 },
      { phase: 'installing', version: '1.3.0' },
      { phase: 'error', stage: 'check', message: '网络错误' },
    ]
    for (const state of silent) expect(visibleUpdatePrompt(state, null)).toBeNull()
  })
})
