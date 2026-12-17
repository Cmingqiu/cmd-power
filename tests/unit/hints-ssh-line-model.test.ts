import { describe, expect, it } from 'vitest'
import {
  createSshLineState,
  reduceSshLine,
  sshCanShowHints,
  type SshLineEvent,
  type SshLineState,
} from '../../src/renderer/src/hints/line-model'

function feed(
  events: readonly SshLineEvent[],
  from: SshLineState = createSshLineState(),
): { state: SshLineState; committed: string[] } {
  const committed: string[] = []
  let state = from
  for (const event of events) {
    const transition = reduceSshLine(state, event)
    state = transition.state
    if (transition.committed !== undefined) committed.push(transition.committed)
  }
  return { state, committed }
}

function aligned(line: string): SshLineState {
  return feed([
    { t: 'send', text: line },
    { t: 'output', text: line },
  ]).state
}

describe('SSH 可信行预测', () => {
  it('新行第一次非空回显确认前不显示提示', () => {
    const initial = createSshLineState()
    expect(sshCanShowHints(initial)).toBe(false)

    const waiting = feed([{ t: 'send', text: 'echo o' }], initial).state
    expect(waiting.predictedLine).toBe('')
    expect(waiting.trusted).toBe(false)
    expect(sshCanShowHints(waiting)).toBe(false)

    const confirmed = feed([{ t: 'output', text: 'echo o' }], waiting).state
    expect(confirmed.trusted).toBe(true)
    expect(confirmed.predictedLine).toBe('echo o')
    expect(confirmed.confirmedLine).toBe('echo o')
    expect(sshCanShowHints(confirmed)).toBe(true)
  })

  it('已对齐行继续键入后立即使用预测行提示，不等回显', () => {
    const started = aligned('echo o')
    const predicted = feed([{ t: 'send', text: 'n' }], started).state

    expect(predicted.predictedLine).toBe('echo on')
    expect(predicted.confirmedLine).toBe('echo o')
    expect(predicted.pendingEcho).toBe('n')
    expect(sshCanShowHints(predicted)).toBe(true)

    const confirmed = feed([{ t: 'output', text: 'n' }], predicted).state
    expect(confirmed.predictedLine).toBe('echo on')
    expect(confirmed.confirmedLine).toBe('echo on')
    expect(confirmed.pendingEcho).toBe('')
    expect(sshCanShowHints(confirmed)).toBe(true)
  })

  it('部分回显只推进确认进度，预测行和提示保持不变', () => {
    const started = aligned('echo o')
    const typing = feed([{ t: 'send', text: 'ne' }], started).state
    const partial = feed([{ t: 'output', text: 'n' }], typing).state

    expect(partial.predictedLine).toBe('echo one')
    expect(partial.confirmedLine).toBe('echo on')
    expect(partial.pendingEcho).toBe('e')
    expect(sshCanShowHints(partial)).toBe(true)

    const complete = feed([{ t: 'output', text: 'e' }], partial).state
    expect(complete.confirmedLine).toBe('echo one')
    expect(complete.predictedLine).toBe('echo one')
    expect(sshCanShowHints(complete)).toBe(true)
  })

  it('回显不符、额外插入或超时都会丢弃预测并停止提示', () => {
    const started = aligned('echo o')
    const typing = feed([{ t: 'send', text: 'n' }], started).state

    for (const event of [{ t: 'output', text: 'x' }, { t: 'output', text: 'nX' }, { t: 'timeout' }] as const) {
      const result = feed([event], typing).state
      expect(result.phase).toBe('unknown')
      expect(sshCanShowHints(result)).toBe(false)
      expect(result.predictedLine).toBe('')
    }
  })

  it('等待回显时退格立即更新预测行并转交屏幕校验', () => {
    const started = aligned('echo o')
    const typing = feed([{ t: 'send', text: 'n' }], started).state
    const erased = feed([{ t: 'erase' }], typing).state

    expect(erased.predictedLine).toBe('echo o')
    expect(erased.confirmedLine).toBe('echo o')
    expect(erased.pendingEcho).toBe('')
    expect(erased.screenCheck).toBe(true)
    expect(sshCanShowHints(erased)).toBe(true)

    const checked = feed([{ t: 'snapshot', snapshot: { line: 'echo o', cursorAtEnd: true } }], erased).state
    expect(checked.screenCheck).toBe(false)
    expect(checked.predictedLine).toBe('echo o')
    expect(sshCanShowHints(checked)).toBe(true)
  })

  it('可信行的退格按码点删除，已确认前缀继续可提示', () => {
    const started = aligned('echo on')
    const erased = feed([{ t: 'erase' }], started).state

    expect(erased.predictedLine).toBe('echo o')
    expect(erased.confirmedLine).toBe('echo o')
    expect(erased.cursorAtEnd).toBe(true)
    expect(erased.screenCheck).toBe(true)
    expect(sshCanShowHints(erased)).toBe(true)
  })

  it('屏幕校验不符时隐藏，不用旧预测继续提示', () => {
    const started = aligned('echo on')
    const erased = feed([{ t: 'erase' }], started).state
    const failed = feed([{ t: 'snapshot', snapshot: { line: 'different', cursorAtEnd: true } }], erased).state

    expect(sshCanShowHints(failed)).toBe(false)
    expect(failed.phase).toBe('unknown')
  })
})

describe('SSH 历史提交与恢复', () => {
  it('回车后等最后键入的字符确认完整才提交预测行', () => {
    const started = aligned('echo o')
    const pending = feed([{ t: 'send', text: 'n' }, { t: 'enter' }], started)
    expect(pending.committed).toEqual([])
    expect(pending.state.submitted).toBe(true)
    expect(sshCanShowHints(pending.state)).toBe(false)

    const confirmed = feed([{ t: 'output', text: 'n' }], pending.state)
    expect(confirmed.committed).toEqual(['echo on'])
    expect(confirmed.state.predictedLine).toBe('')
  })

  it('回车时尚未回显的预测不会入库，超时只回到新行', () => {
    const started = aligned('echo o')
    const pending = feed([{ t: 'send', text: 'n' }, { t: 'enter' }], started)
    const timedOut = feed([{ t: 'timeout' }], pending.state)
    expect(timedOut.committed).toEqual([])
    expect(timedOut.state.predictedLine).toBe('')
    expect(timedOut.state.phase).toBe('editing')
  })

  it('控制键进入 resyncing 并隐藏，不把旧行继续当可信提示', () => {
    const started = aligned('git co')
    const resyncing = feed([{ t: 'control' }], started).state

    expect(resyncing.phase).toBe('resyncing')
    expect(sshCanShowHints(resyncing)).toBe(false)
  })

  it('空提示符还没确认过输入行时，历史翻动后的快照也能建立可信行', () => {
    const resyncing = feed([{ t: 'control' }], createSshLineState()).state
    expect(resyncing.phase).toBe('resyncing')

    const recalled = feed(
      [{ t: 'snapshot', snapshot: { line: 'deploy prod', cursorAtEnd: true } }],
      resyncing,
    ).state
    expect(recalled.trusted).toBe(true)
    expect(recalled.predictedLine).toBe('deploy prod')
    expect(sshCanShowHints(recalled)).toBe(true)
  })

  it('有效快照恢复行；光标在行中间仍隐藏，但不影响后续快照恢复', () => {
    const resyncing = feed([{ t: 'control' }], aligned('git co')).state
    const middle = feed([{ t: 'snapshot', snapshot: { line: 'git commit', cursorAtEnd: false } }], resyncing).state
    expect(middle.phase).toBe('editing')
    expect(middle.predictedLine).toBe('git commit')
    expect(middle.cursorAtEnd).toBe(false)
    expect(sshCanShowHints(middle)).toBe(false)

    const backAtEnd = feed(
      [{ t: 'control' }, { t: 'snapshot', snapshot: { line: 'git commit', cursorAtEnd: true } }],
      middle,
    ).state
    expect(backAtEnd.cursorAtEnd).toBe(true)
    expect(backAtEnd.predictedLine).toBe('git commit')
    expect(sshCanShowHints(backAtEnd)).toBe(true)
  })

  it('恢复后新键入的可打印文本必须出现在快照里，旧行快照不能确认它', () => {
    const resyncing = feed([{ t: 'control' }], aligned('git ')).state
    const typed = feed([{ t: 'send', text: 'st' }], resyncing).state
    const stale = feed([{ t: 'snapshot', snapshot: { line: 'git ', cursorAtEnd: true } }], typed).state
    expect(stale.phase).toBe('resyncing')
    expect(sshCanShowHints(stale)).toBe(false)

    const reflected = feed([{ t: 'snapshot', snapshot: { line: 'git st', cursorAtEnd: true } }], typed).state
    expect(reflected.phase).toBe('editing')
    expect(reflected.predictedLine).toBe('git st')
    expect(sshCanShowHints(reflected)).toBe(true)
  })

  it('快照缺失或无法确认时保持隐藏，并从后续有效快照恢复', () => {
    const resyncing = feed([{ t: 'control' }], aligned('git co')).state
    const invalid = feed([{ t: 'snapshot', snapshot: null }], resyncing).state
    expect(invalid.phase).toBe('resyncing')
    expect(sshCanShowHints(invalid)).toBe(false)

    const recovered = feed(
      [{ t: 'snapshot', snapshot: { line: 'git commit', cursorAtEnd: true } }],
      invalid,
    ).state
    expect(recovered.phase).toBe('editing')
    expect(sshCanShowHints(recovered)).toBe(true)
  })

  it('屏幕恢复的行仅供显示，回车不提交历史', () => {
    const resyncing = feed([{ t: 'control' }], aligned('git co')).state
    const recovered = feed(
      [{ t: 'snapshot', snapshot: { line: 'git commit', cursorAtEnd: true } }],
      resyncing,
    ).state
    expect(recovered.historyEligible).toBe(false)

    const entered = feed([{ t: 'enter' }], recovered)
    expect(entered.committed).toEqual([])
    expect(entered.state.predictedLine).toBe('')
  })

  it('全屏挂起/reset 回到不可信新行', () => {
    const started = aligned('git co')
    const reset = feed([{ t: 'reset' }], started).state
    expect(reset.trusted).toBe(false)
    expect(sshCanShowHints(reset)).toBe(false)
  })
})
