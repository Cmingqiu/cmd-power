import { describe, expect, it } from 'vitest'
import { updateActionVisibility } from '../../src/renderer/src/updates/actions'

describe('更新动作可见性', () => {
  it('available 可稍后/确认，ready 可稍后/安装，两者都不禁用手动检查', () => {
    expect(updateActionVisibility({ phase: 'available', version: '1.2.3' })).toEqual({
      busy: false,
      later: true,
      confirm: true,
      cancelCountdown: false,
      installReady: false,
      retry: false,
    })
    expect(updateActionVisibility({ phase: 'ready', version: '1.2.3' })).toEqual({
      busy: false,
      later: true,
      confirm: false,
      cancelCountdown: false,
      installReady: true,
      retry: false,
    })
  })

  it('检查/下载/安全确认/倒计时/安装禁用检查更新；error(check) 只走检查更新，下载与安装失败才显示重试', () => {
    const busy: Parameters<typeof updateActionVisibility>[0][] = [
      { phase: 'checking' },
      { phase: 'downloading', version: '1.2.3', percent: 20 },
      { phase: 'safety', version: '1.2.3', next: 'download' },
      { phase: 'countdown', version: '1.2.3', seconds: 5 },
      { phase: 'installing', version: '1.2.3' },
    ]
    for (const state of busy) expect(updateActionVisibility(state).busy).toBe(true)
    expect(updateActionVisibility({ phase: 'error', stage: 'check', code: 'E_UPDATE_NETWORK' }).retry).toBe(false)
    expect(
      updateActionVisibility({ phase: 'error', stage: 'download', code: 'E_UPDATE_NETWORK', version: '1.2.3' }).retry,
    ).toBe(true)
    expect(
      updateActionVisibility({ phase: 'error', stage: 'install', code: 'E_UPDATE_UNKNOWN', version: '1.2.3' }).retry,
    ).toBe(true)
  })
})
