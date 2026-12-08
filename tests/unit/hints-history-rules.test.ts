import { describe, expect, it } from 'vitest'
import {
  addHistoryEntry,
  clearHistory,
  clearHistoryForHost,
  decideRecord,
  historySeeds,
} from '../../src/renderer/src/hints/history-rules'
import type { HistoryEntry } from '../../src/renderer/src/hints/history-rules'

const happened = (command: string, hostId = 'host-a', now = 100): HistoryEntry => ({
  command,
  hostId,
  lastUsed: now,
  useCount: 1,
})

describe('decideRecord（默认不记）', () => {
  it('每个字符都被回显、以回车结束的普通命令才入库', () => {
    expect(decideRecord({ line: 'ls -la', fullyEchoed: true, hostId: 'host-a', paused: false })).toEqual({
      record: true,
      command: 'ls -la',
      hostId: 'host-a',
    })
  })

  it('未被回显的输入一律不入库（密码、sudo -S、mysql -p 等）', () => {
    expect(decideRecord({ line: 'hunter2', fullyEchoed: false, hostId: 'host-a', paused: false })).toEqual({
      record: false,
      reason: 'not-echoed',
    })
  })

  it('以空格开头的命令默认不入库', () => {
    expect(decideRecord({ line: ' rm -rf /tmp/x', fullyEchoed: true, hostId: 'host-a', paused: false })).toEqual({
      record: false,
      reason: 'leading-space',
    })
  })

  it('空行与纯空白不入库', () => {
    expect(decideRecord({ line: '', fullyEchoed: true, hostId: 'host-a', paused: false })).toEqual({
      record: false,
      reason: 'blank',
    })
    expect(decideRecord({ line: '   ', fullyEchoed: true, hostId: 'host-a', paused: false })).toEqual({
      record: false,
      reason: 'blank',
    })
  })

  it('暂停记录期间一律不入库', () => {
    expect(decideRecord({ line: 'ls', fullyEchoed: true, hostId: 'host-a', paused: true })).toEqual({
      record: false,
      reason: 'paused',
    })
  })
})

describe('addHistoryEntry（频次与去重）', () => {
  it('同一主机上重复执行同一命令时累加频次并刷新最近使用时间', () => {
    const once = addHistoryEntry([], { command: 'ls', hostId: 'host-a', now: 100 })
    const twice = addHistoryEntry(once, { command: 'ls', hostId: 'host-a', now: 500 })
    expect(twice).toEqual([{ command: 'ls', hostId: 'host-a', lastUsed: 500, useCount: 2 }])
  })

  it('同一命令在不同主机上分别记录，便于按主机精确清除', () => {
    const entries = addHistoryEntry(addHistoryEntry([], { command: 'ls', hostId: 'host-a', now: 100 }), {
      command: 'ls',
      hostId: 'host-b',
      now: 200,
    })
    expect(entries).toEqual([happened('ls', 'host-a', 100), happened('ls', 'host-b', 200)])
  })

  it('新命令追加到末尾，不改变已有条目的顺序', () => {
    const entries = addHistoryEntry([happened('ls')], { command: 'pwd', hostId: 'host-a', now: 200 })
    expect(entries.map((entry) => entry.command)).toEqual(['ls', 'pwd'])
  })
})

describe('清空（全部 / 按主机）', () => {
  it('清空全部历史后不再有候选来源', () => {
    expect(clearHistory()).toEqual([])
    expect(historySeeds(clearHistory())).toEqual([])
  })

  it('按主机清空只移除该主机的历史', () => {
    const entries = [happened('ls', 'host-a', 100), happened('pwd', 'host-b', 200)]
    const remaining = clearHistoryForHost(entries, 'host-a')
    expect(remaining).toEqual([happened('pwd', 'host-b', 200)])
  })

  it('按主机清空后该主机的候选消失，其他主机不受影响', () => {
    const entries = [
      happened('docker ps', 'host-a', 100),
      happened('kubectl get pods', 'host-b', 200),
      happened('sudo systemctl restart nginx', 'host-a', 300),
    ]
    const remaining = clearHistoryForHost(entries, 'host-a')
    expect(historySeeds(remaining).map((seed) => seed.text)).toEqual(['kubectl get pods'])

    // 未清除时两台主机的命令都参与全局候选。
    expect(historySeeds(entries).map((seed) => seed.text)).toContain('docker ps')
    expect(historySeeds(entries).map((seed) => seed.text)).toContain('kubectl get pods')
  })
})

describe('historySeeds（交给候选合并的形态）', () => {
  it('命令历史是全局的，但每条种子都带来源主机的使用信息', () => {
    const seeds = historySeeds([happened('docker ps', 'host-b', 300)])
    expect(seeds).toEqual([{ text: 'docker ps', source: 'history', lastUsed: 300, useCount: 1 }])
  })
})

describe('隐私回归（回显关闭期间不泄露）', () => {
  it('密码输入流水线：没有可入库行，历史里不会出现任何密码字符', () => {
    // 模型在回显不符/超时后不会交出 submitted 行；这里直接模拟「交给历史规则的行」。
    let entries: HistoryEntry[] = []
    const lines = ['hunter2', 's3cret!', 'otp-123456']
    for (const line of lines) {
      const decision = decideRecord({ line, fullyEchoed: false, hostId: 'host-a', paused: false })
      if (decision.record) entries = addHistoryEntry(entries, { command: decision.command, hostId: decision.hostId, now: 100 })
    }
    expect(entries).toEqual([])
    expect(historySeeds(entries).map((seed) => seed.text)).toEqual([])
  })
})
