import { describe, expect, it } from 'vitest'
import { updateStatusText } from '../../src/renderer/src/updates/status'

describe('关于页更新状态文案', () => {
  it('覆盖检查相关状态：空闲、检查中、已是最新、发现新版本、检查失败', () => {
    expect(updateStatusText({ phase: 'idle' })).toBe('空闲')
    expect(updateStatusText({ phase: 'checking' })).toBe('正在检查更新…')
    expect(updateStatusText({ phase: 'up-to-date' })).toBe('已是最新')
    expect(updateStatusText({ phase: 'available', version: '1.2.3' })).toBe('发现新版本 1.2.3')
    expect(updateStatusText({ phase: 'error', stage: 'check', message: '无法连接更新服务器' })).toBe(
      '检查更新失败：无法连接更新服务器',
    )
  })

  it('后续阶段的错误分别标明下载/安装失败', () => {
    expect(updateStatusText({ phase: 'error', stage: 'download', message: '网络中断', version: '1.2.3' })).toBe(
      '下载更新失败：网络中断',
    )
    expect(updateStatusText({ phase: 'error', stage: 'install', message: '安装器启动失败', version: '1.2.3' })).toBe(
      '安装更新失败：安装器启动失败',
    )
  })
})
