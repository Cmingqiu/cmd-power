import { describe, expect, it } from 'vitest'
import { updateStatusText } from '../../src/renderer/src/updates/status'

describe('关于页更新状态文案', () => {
  it('覆盖检查相关状态：空闲、检查中、已是最新、发现新版本、检查失败', () => {
    expect(updateStatusText({ phase: 'idle' })).toBe('空闲')
    expect(updateStatusText({ phase: 'checking' })).toBe('正在检查更新…')
    expect(updateStatusText({ phase: 'up-to-date' })).toBe('已是最新')
    expect(updateStatusText({ phase: 'available', version: '1.2.3' })).toBe('发现新版本 1.2.3')
    expect(updateStatusText({ phase: 'error', stage: 'check', code: 'E_UPDATE_NETWORK' })).toBe(
      '检查更新失败：无法连接更新服务器，请检查网络后重试',
    )
  })

  it('后续阶段的错误分别标明下载/安装失败', () => {
    expect(
      updateStatusText({ phase: 'error', stage: 'download', code: 'E_UPDATE_NETWORK', version: '1.2.3' })
    ).toBe(
      '下载更新失败：无法连接更新服务器，请检查网络后重试',
    )
    expect(
      updateStatusText({ phase: 'error', stage: 'install', code: 'E_UPDATE_UNKNOWN', version: '1.2.3' })
    ).toBe(
      '安装更新失败：更新服务异常，请稍后重试',
    )
  })

  it('下载进度、倒计时、待安装与安装中有对应的中文状态', () => {
    expect(updateStatusText({ phase: 'downloading', version: '1.2.3', percent: 42 })).toBe('正在下载 1.2.3（42%）')
    expect(updateStatusText({ phase: 'countdown', version: '1.2.3', seconds: 8 })).toBe(
      '将在 8 秒后重启安装 1.2.3',
    )
    expect(updateStatusText({ phase: 'ready', version: '1.2.3' })).toBe('新版本 1.2.3 已下载，等待安装')
    expect(updateStatusText({ phase: 'installing', version: '1.2.3' })).toBe('正在安装 1.2.3')
  })

  it('安全确认状态区分下一步是下载还是安装', () => {
    expect(updateStatusText({ phase: 'safety', version: '1.2.3', next: 'download' })).toBe(
      '新版本 1.2.3 等待确认下载',
    )
    expect(updateStatusText({ phase: 'safety', version: '1.2.3', next: 'install' })).toBe(
      '新版本 1.2.3 等待确认安装',
    )
  })

  it('待处理状态附带的后台检查错误不改变主状态文案，避免进入 toast', () => {
    expect(updateStatusText({ phase: 'available', version: '1.2.3', checkError: 'E_UPDATE_NETWORK' })).toBe(
      '发现新版本 1.2.3',
    )
    expect(updateStatusText({ phase: 'ready', version: '1.2.3', checkError: 'E_UPDATE_NETWORK' })).toBe(
      '新版本 1.2.3 已下载，等待安装',
    )
  })
})
