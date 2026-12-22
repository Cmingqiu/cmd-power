import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CandidateSeed } from '../../src/renderer/src/hints/candidates'
import {
  HintsController,
  type CandidateSources,
  type HintDisplay,
} from '../../src/renderer/src/hints/controller'

function seed(text: string, lastUsed = 1): CandidateSeed {
  return { text, source: 'history', lastUsed, useCount: 1 }
}

function press(key: string, extra: Partial<Parameters<HintsController['keydown']>[0]> = {}) {
  return { key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...extra }
}

function make(controllerOptions: Partial<ConstructorParameters<typeof HintsController>[0]> = {}) {
  const sent: string[] = []
  const commits: string[] = []
  const displays: HintDisplay[] = []
  let sources: CandidateSources = { seeds: [] }
  const controller = new HintsController({
    send: (data) => sent.push(data),
    sources: () => sources,
    echoTimeoutMs: 300,
    ...controllerOptions,
  })
  controller.onCommit((line) => commits.push(line))
  controller.onDisplay((display) => displays.push(display))
  return {
    controller,
    sent,
    commits,
    displays,
    setSources(next: CandidateSources) {
      sources = next
    },
  }
}

/** 输入并让远端原样回显，模拟「已对齐」的稳定状态。 */
function typeAligned(controller: HintsController, text: string): void {
  controller.input(text)
  controller.output(text)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('HintsController 回显对齐与显示', () => {
  it('回显确认之前不生成虚影', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    harness.controller.input('dock')
    expect(harness.controller.display.ghostText).toBeNull()
    harness.controller.output('dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
    expect(harness.controller.display.candidateCount).toBe(1)
  })

  it('回显不符时进入未知态，不显示提示', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    harness.controller.input('dock')
    harness.controller.output('docX')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(0)
  })

  it('多候选只计数、不画虚影', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps'), seed('docker pull')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(2)
  })

  it('没有任何匹配时不产生提示元素', () => {
    const harness = make()
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(0)
  })

  it('全屏程序（alternate buffer）里挂起提示，退出后恢复', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    harness.controller.setAlternate(true)
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.setAlternate(false)
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
  })
})

describe('HintsController focus 报告', () => {
  it('focus in/out 报告不破坏回显对齐，之后仍显示虚影', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')

    // 本地 shell 的 focus reporting 经 onData 送来的 ESC[I / ESC[O 不是键入。
    harness.controller.input('\x1b[I')
    harness.controller.input('\x1b[O')
    expect(harness.controller.display.ghostText).toBe('er ps')
    expect(harness.controller.display.candidateCount).toBe(1)
    expect(harness.sent).toEqual([])

    harness.controller.input('e')
    harness.controller.output('e')
    expect(harness.controller.display.line).toBe('docke')
    expect(harness.controller.display.ghostText).toBe('r ps')
  })

  it('回显未到齐时收到 focus 报告也不算失配', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    harness.controller.input('dock')
    harness.controller.input('\x1b[I')
    harness.controller.output('dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
  })

  it('多候选时 focus 报告不拦住浮层候选', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('git commit'), seed('git checkout')] })
    harness.controller.input('\x1b[I')
    typeAligned(harness.controller, 'git c')
    expect(harness.controller.display.candidateCount).toBe(2)
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['git commit', 'git checkout'])
  })

  it('方向键等其他 ESC 序列仍按 control 进入未知态', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')

    harness.controller.input('\x1b[A')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.input('e')
    harness.controller.output('e')
    expect(harness.controller.display.ghostText).toBeNull()
  })
})

describe('HintsController 按键决策', () => {
  it('唯一候选时 Tab 接受并只发送补全文本（没有 \\t）', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')

    const consumed = harness.controller.keydown(press('Tab'))
    expect(consumed).toBe(true)
    expect(harness.sent).toEqual(['er ps'])
    expect(harness.sent.join('')).not.toContain('\t')
    harness.controller.output('er ps')
    expect(harness.controller.display.line).toBe('docker ps')
  })

  it('多候选时 Tab 接受当前高亮项（候选列表已展开），不发送 Tab 字节', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps'), seed('docker pull')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['docker ps', 'docker pull'])
    expect(harness.controller.keydown(press('Tab'))).toBe(true)
    expect(harness.sent).toEqual(['er ps'])
    expect(harness.sent.join('')).not.toContain('\t')
  })

  it('Esc 关闭提示且不发送任何字节，后续输入重新计算', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.keydown(press('Escape'))).toBe(true)
    expect(harness.sent).toEqual([])
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.input('e')
    harness.controller.output('e')
    expect(harness.controller.display.ghostText).toBe('r ps')
  })

  it('Enter 不隐式接受候选，只发送回车并提交整行', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')

    expect(harness.controller.keydown(press('Enter'))).toBe(true)
    expect(harness.sent).toEqual(['\r'])
    expect(harness.commits).toEqual(['dock'])
    expect(harness.controller.display.candidateCount).toBe(0)
  })

  it('接受键可完全关闭：提示仍显示但 Tab 透传', () => {
    const harness = make({ acceptKey: 'off' })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
    expect(harness.controller.keydown(press('Tab'))).toBe(false)
  })

  it('提示总开关关闭时不介入任何按键', () => {
    const harness = make({ enabled: false })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.candidateCount).toBe(0)
    expect(harness.controller.keydown(press('Tab'))).toBe(false)
    expect(harness.controller.keydown(press('Escape'))).toBe(false)
  })

  it('Esc 的抑制只作用于当前行，回车后同样的文本重新出现提示', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
    expect(harness.controller.keydown(press('Escape'))).toBe(true)
    expect(harness.controller.display.candidateCount).toBe(0)

    // 回车结束这一行；下一行重新输入相同前缀时不应被上一行的抑制影响。
    harness.controller.input('\r')
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
  })

  it('输入法组合输入期间不拦截按键', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.keydown(press('Tab', { isComposing: true } as never))).toBe(false)
  })
})

describe('HintsController 候选视图与浮层', () => {
  it('多候选时暴露带命中区间的候选视图，顺序与虚影候选一致，且不画虚影', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('git config', 10), seed('git commit', 20)] })
    typeAligned(harness.controller, 'git co')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(2)
    const views = harness.controller.candidates()
    expect(views).toEqual([
      { text: 'git commit', source: 'history', ranges: [[4, 6]] },
      { text: 'git config', source: 'history', ranges: [[4, 6]] },
    ])
    for (const view of views) {
      expect(view.ranges.length).toBeGreaterThan(0)
      for (const [start, end] of view.ranges) {
        expect(view.text.slice(start, end)).toBe('co')
      }
    }
    expect(harness.controller.selectedIndex).toBe(0)
  })

  it('唯一候选仍只按原行为显示虚影', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.display.ghostText).toBe('er ps')
    expect(harness.controller.display.candidateCount).toBe(1)
    // 候选视图保留这一项，但浮层是否展开由显示的候选数（>1）决定，见 TerminalView。
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['docker ps'])
  })

  it('关闭提示时没有候选视图', () => {
    const harness = make({ enabled: false })
    harness.setSources({ seeds: [seed('docker ps'), seed('docker pull')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
  })

  it('全屏程序挂起与回显未对齐时没有候选视图，恢复后重新出现', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 2), seed('alpha two', 1)] })

    // 输入尚未被远端回显：仍在等回显，不能展示过期候选。
    harness.controller.input('alpha ')
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display.candidateCount).toBe(0)
    harness.controller.output('alpha ')
    expect(harness.controller.candidates()).toHaveLength(2)

    harness.controller.setAlternate(true)
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.setAlternate(false)
    typeAligned(harness.controller, 'alpha ')
    expect(harness.controller.candidates()).toHaveLength(2)
  })

  it('浮层展开时 ↑↓ 循环移动高亮，消费按键且不漏方向键字节', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2), seed('alpha three', 1)] })
    typeAligned(harness.controller, 'alpha ')
    expect(harness.controller.selectedIndex).toBe(0)

    for (const expected of [1, 2, 0]) {
      expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
      expect(harness.controller.selectedIndex).toBe(expected)
    }
    expect(harness.controller.keydown(press('ArrowUp'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(2)
    expect(harness.sent).toEqual([])
    expect(harness.sent.join('')).not.toContain('\x1b')
  })

  it('↓ 选中第二项后 Tab 接受该项，发送内容只有补全文本、没有 Tab', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(1)
    expect(harness.controller.keydown(press('Tab'))).toBe(true)
    expect(harness.sent).toEqual(['two'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.controller.candidates()).toEqual([])

    harness.controller.output('two')
    expect(harness.controller.display.line).toBe('alpha two')
    expect(harness.controller.display.candidateCount).toBe(0)
  })

  it('浮层展开时 Enter 原样发送回车并关闭，不接受任何候选', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('Enter'))).toBe(true)
    expect(harness.sent).toEqual(['\r'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.commits).toEqual(['alpha '])
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display.candidateCount).toBe(0)
  })

  it('浮层展开时 Esc 关闭且不发送字节，输入保持不变；继续输入后按原规则提示', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 2), seed('alpha two', 1)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('Escape'))).toBe(true)
    expect(harness.sent).toEqual([])
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display).toMatchObject({ line: 'alpha ', ghostText: null, candidateCount: 0 })

    // Esc 只抑制当前行；新输入的字符让模型重新计算，唯一候选重新显示为虚影。
    harness.controller.input('o')
    harness.controller.output('o')
    expect(harness.controller.display.line).toBe('alpha o')
    expect(harness.controller.display.ghostText).toBe('ne')
    expect(harness.controller.display.candidateCount).toBe(1)
  })

  it('点击候选走同一接受路径并关闭浮层；越界或没有候选时无副作用', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.acceptCandidate(5)).toBe(false)
    expect(harness.sent).toEqual([])
    expect(harness.controller.acceptCandidate(1)).toBe(true)
    expect(harness.sent).toEqual(['two'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display.candidateCount).toBe(0)
    expect(harness.controller.acceptCandidate(0)).toBe(false)
  })

  it('带引号的重写型路径候选与普通候选同列排序、可点击接受', () => {
    const harness = make()
    harness.setSources({
      seeds: [seed('cd /var/mysql', 5)],
      paths: [{ text: 'cd "/var/my app/"', eraseCount: 4, insertText: '"/var/my app/"', lastUsed: 10, useCount: 1 }],
    })
    typeAligned(harness.controller, 'cd /var/my')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(2)

    const views = harness.controller.candidates()
    expect(views.map((view) => [view.text, view.source])).toEqual([
      ['cd "/var/my app/"', 'path'],
      ['cd /var/mysql', 'history'],
    ])
    expect(views[0]?.ranges).toEqual([[4, 11]])

    expect(harness.controller.acceptCandidate(0)).toBe(true)
    expect(harness.sent).toEqual(['\x7f'.repeat(4), '"/var/my app/"'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.controller.candidates()).toEqual([])
  })

  it('多候选含重写型时 Tab 接受当前高亮的普通候选，不漏 Tab', () => {
    const harness = make()
    harness.setSources({
      seeds: [seed('cd /var/mysql', 5)],
      paths: [{ text: 'cd "/var/my app/"', eraseCount: 4, insertText: '"/var/my app/"', lastUsed: 10, useCount: 1 }],
    })
    typeAligned(harness.controller, 'cd /var/my')
    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(1)
    expect(harness.controller.keydown(press('Tab'))).toBe(true)
    expect(harness.sent).toEqual(['sql'])
    expect(harness.sent.join('')).not.toContain('\t')
  })

  it('候选上限作用于合并后的全部候选（含重写型），排序在截断前完成', () => {
    const harness = make({ candidateLimit: 2 })
    harness.setSources({
      seeds: [seed('cd /var/mysql', 30), seed('cd /var/myz', 20)],
      paths: [{ text: 'cd "/var/my app/"', eraseCount: 4, insertText: '"/var/my app/"', lastUsed: 25, useCount: 1 }],
    })
    typeAligned(harness.controller, 'cd /var/my')
    expect(harness.controller.display.candidateCount).toBe(3)
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.candidates().map((view) => view.text)).toEqual([
      'cd /var/mysql',
      'cd "/var/my app/"',
    ])
  })

  it('上限截到 1 条时仍按多候选处理（不画虚影），Tab 接受唯一可见项', () => {
    const harness = make({ candidateLimit: 1 })
    harness.setSources({ seeds: [seed('alpha one', 2), seed('alpha two', 1)] })
    typeAligned(harness.controller, 'alpha ')
    expect(harness.controller.display.candidateCount).toBe(2)
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.candidates()).toHaveLength(1)
    expect(harness.controller.keydown(press('Tab'))).toBe(true)
    expect(harness.sent).toEqual(['one'])
    expect(harness.sent.join('')).not.toContain('\t')
  })

  it('输入变化后候选重算，高亮回到第一项', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2), seed('alpha three', 1)] })
    typeAligned(harness.controller, 'alpha ')
    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(1)

    harness.controller.input('t')
    harness.controller.output('t')
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['alpha two', 'alpha three'])
    expect(harness.controller.selectedIndex).toBe(0)
  })

  it('接受键改为右方向键时，浮层里右方向键接受高亮项且不漏方向键字节', () => {
    const harness = make({ acceptKey: 'right-arrow' })
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')
    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.keydown(press('ArrowRight'))).toBe(true)
    expect(harness.sent).toEqual(['two'])
    expect(harness.sent.join('')).not.toContain('\x1b')
  })

  it('接受键配成右方向键或 Ctrl+Space 时，浮层里 Tab 仍接受高亮项', () => {
    for (const acceptKey of ['right-arrow', 'ctrl-space'] as const) {
      const harness = make({ acceptKey })
      harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
      typeAligned(harness.controller, 'alpha ')
      expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
      expect(harness.controller.keydown(press('Tab'))).toBe(true)
      expect(harness.sent).toEqual(['two'])
      expect(harness.sent.join('')).not.toContain('\t')
      expect(harness.sent.join('')).not.toContain('\x1b')
    }
  })

  it('接受键关闭时 Tab 不自动接受，浮层仍可浏览，点击仍可显式接受', () => {
    const harness = make({ acceptKey: 'off' })
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('Tab'))).toBe(false)
    expect(harness.sent).toEqual([])
    expect(harness.controller.candidates()).toHaveLength(2)

    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(1)
    expect(harness.controller.acceptCandidate(0)).toBe(true)
    expect(harness.sent).toEqual(['one'])
  })

  it('Shift+Tab / Ctrl+Tab 不触发接受', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('Tab', { shiftKey: true }))).toBe(false)
    expect(harness.controller.keydown(press('Tab', { ctrlKey: true }))).toBe(false)
    expect(harness.sent).toEqual([])
    expect(harness.controller.candidates()).toHaveLength(2)
  })
})

describe('HintsController 退格与继续输入', () => {
  it('SSH 显示虚影后按退格，虚影按截短后的输入更新', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    expect(harness.controller.display.ghostText).toBe('ker ps')

    harness.controller.input('\x7f')
    expect(harness.controller.display).toMatchObject({ line: 'do', ghostText: 'cker ps' })

    harness.controller.input('c')
    harness.controller.output('c')
    expect(harness.controller.display).toMatchObject({ line: 'doc', ghostText: 'ker ps' })
  })

  it('Delete 键不让提示消失，继续输入仍按行尾对齐', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')

    harness.controller.input('\x1b[3~')
    expect(harness.controller.display).toMatchObject({ line: 'doc', ghostText: 'ker ps' })

    harness.controller.input('k')
    harness.controller.output('k')
    expect(harness.controller.display).toMatchObject({ line: 'dock', ghostText: 'er ps' })
  })
})

describe('HintsController SSH 候选浮层', () => {
  it('多候选时暴露与本地相同的候选视图并隐藏虚影', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('git config', 10), seed('git commit', 20)] })
    typeAligned(harness.controller, 'git co')

    expect(harness.controller.display).toMatchObject({ line: 'git co', ghostText: null, candidateCount: 2 })
    expect(harness.controller.candidates()).toEqual([
      { text: 'git commit', source: 'history', ranges: [[4, 6]] },
      { text: 'git config', source: 'history', ranges: [[4, 6]] },
    ])
    expect(harness.controller.selectedIndex).toBe(0)
  })

  it('多候选浮层在已对齐行上随预测更新，回显不符或超时后立即隐藏', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker pull', 20), seed('docker push', 10)] })
    typeAligned(harness.controller, 'docker p')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 2 })
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['docker pull', 'docker push'])

    harness.controller.input('u')
    expect(harness.controller.display).toMatchObject({ line: 'docker pu', ghostText: null, candidateCount: 2 })
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['docker pull', 'docker push'])
    harness.controller.output('u')
    expect(harness.controller.candidates()).toHaveLength(2)

    harness.controller.input('s')
    expect(harness.controller.display).toMatchObject({ line: 'docker pus', ghostText: 'h', candidateCount: 1 })
    harness.controller.output('x')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    expect(harness.controller.candidates()).toEqual([])

    vi.useFakeTimers()
    const timed = make({ sshSession: true })
    timed.setSources({ seeds: [seed('docker pull', 20), seed('docker push', 10)] })
    typeAligned(timed.controller, 'docker p')
    timed.controller.input('u')
    expect(timed.controller.candidates()).toHaveLength(2)
    vi.advanceTimersByTime(300)
    expect(timed.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    expect(timed.controller.candidates()).toEqual([])
  })

  it('多候选时 ↑↓ 在本地循环移动高亮，不发送方向键', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('git config', 10), seed('git commit', 20), seed('git checkout', 30)] })
    typeAligned(harness.controller, 'git c')

    for (const expected of [1, 2, 0]) {
      expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
      expect(harness.controller.selectedIndex).toBe(expected)
    }
    expect(harness.controller.keydown(press('ArrowUp'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(2)
    expect(harness.sent).toEqual([])
    expect(harness.sent.join('')).not.toContain('\x1b')
  })

  it('↓ 选中第二项后 Tab 只把候选剩余文本发给远端，随后回显确认整行', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.keydown(press('Tab'))).toBe(true)
    expect(harness.sent).toEqual(['two'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.controller.candidates()).toEqual([])

    harness.controller.output('two')
    expect(harness.controller.display).toMatchObject({ line: 'alpha two', ghostText: null, candidateCount: 0 })
  })

  it('多候选含重写型路径时展示在同一浮层，点击可走 SSH 重写输入路径', () => {
    const harness = make({ sshSession: true })
    harness.setSources({
      seeds: [seed('cd /var/mysql', 5)],
      paths: [{ text: 'cd "/var/my app/"', eraseCount: 4, insertText: '"/var/my app/"', lastUsed: 10, useCount: 1 }],
    })
    typeAligned(harness.controller, 'cd /var/my')

    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 2 })
    expect(harness.controller.candidates().map((view) => [view.text, view.source])).toEqual([
      ['cd "/var/my app/"', 'path'],
      ['cd /var/mysql', 'history'],
    ])
    expect(harness.controller.acceptCandidate(0)).toBe(true)
    expect(harness.sent).toEqual(['\x7f'.repeat(4), '"/var/my app/"'])
    expect(harness.sent.join('')).not.toContain('\t')
  })

  it('多候选时 Esc 只关闭本地浮层，之后方向键与 Tab 交还远端；唯一候选仍可用 Tab 接受', () => {
    const multi = make({ sshSession: true })
    multi.setSources({ seeds: [seed('docker ps', 20), seed('docker pull', 10)] })
    typeAligned(multi.controller, 'dock')
    expect(multi.controller.display).toMatchObject({ ghostText: null, candidateCount: 2 })

    expect(multi.controller.keydown(press('Escape'))).toBe(true)
    expect(multi.controller.display.candidateCount).toBe(0)
    expect(multi.controller.keydown(press('ArrowDown'))).toBe(false)
    expect(multi.controller.keydown(press('ArrowUp'))).toBe(false)
    expect(multi.controller.keydown(press('Tab'))).toBe(false)
    expect(multi.sent).toEqual([])

    const single = make({ sshSession: true })
    single.setSources({ seeds: [seed('docker ps')] })
    typeAligned(single.controller, 'dock')
    expect(single.controller.keydown(press('Tab'))).toBe(true)
    expect(single.sent).toEqual(['er ps'])
    expect(single.sent.join('')).not.toContain('\t')
  })

  it('多候选浮层展开时 Enter 原样回车，不接受候选', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('Enter'))).toBe(true)
    expect(harness.sent).toEqual(['\r'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.controller.candidates()).toEqual([])
    expect(harness.controller.display.candidateCount).toBe(0)
  })

  it('接受键关闭时 SSH 浮层只读，方向键仍由本地浏览，鼠标仍可显式接受', () => {
    const harness = make({ sshSession: true, acceptKey: 'off' })
    harness.setSources({ seeds: [seed('alpha one', 3), seed('alpha two', 2)] })
    typeAligned(harness.controller, 'alpha ')

    expect(harness.controller.keydown(press('Tab'))).toBe(false)
    expect(harness.controller.keydown(press('ArrowDown'))).toBe(true)
    expect(harness.controller.selectedIndex).toBe(1)
    expect(harness.sent).toEqual([])
    expect(harness.controller.acceptCandidate(0)).toBe(true)
    expect(harness.sent).toEqual(['one'])
  })
})

describe('HintsController 回车与历史提交', () => {
  it('回车后最后几个字符的回显到齐才提交整行', () => {
    const harness = make()
    harness.controller.input('echo one\r')
    expect(harness.commits).toEqual([])
    harness.controller.output('echo one')
    expect(harness.commits).toEqual(['echo one'])
  })

  it('未知态下回车视为新行的起点', () => {
    vi.useFakeTimers()
    const harness = make()
    harness.controller.input('secret')
    vi.advanceTimersByTime(300)
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.input('\r')
    expect(harness.commits).toEqual([])
    harness.setSources({ seeds: [seed('sudo ps')] })
    typeAligned(harness.controller, 'sudo p')
    expect(harness.controller.display.ghostText).toBe('s')
  })
})

describe('HintsController 异步候选', () => {
  it('丢弃过期的候选结果，绝不用旧结果覆盖当前输入', async () => {
    const resolvers: ((value: CandidateSources) => void)[] = []
    const harness = make()
    harness.controller.dispose()
    const controller = new HintsController({
      send: () => {},
      sources: () => new Promise<CandidateSources>((resolve) => resolvers.push(resolve)),
      echoTimeoutMs: 300,
    })

    controller.input('do')
    controller.output('do')
    controller.input('c')
    controller.output('c')

    resolvers[1]?.({ seeds: [seed('docker ps')] })
    await Promise.resolve()
    await Promise.resolve()
    expect(controller.display.ghostText).toBe('ker ps')

    resolvers[0]?.({ seeds: [seed('docker old')] })
    await Promise.resolve()
    await Promise.resolve()
    expect(controller.display.ghostText).toBe('ker ps')
  })

  it('关闭提示清空候选后，清空前发出的异步结果不会回填', async () => {
    const resolvers: ((value: CandidateSources) => void)[] = []
    const controller = new HintsController({
      send: () => {},
      sources: () => new Promise<CandidateSources>((resolve) => resolvers.push(resolve)),
      echoTimeoutMs: 300,
    })
    controller.input('do')
    controller.output('do')
    expect(controller.candidates()).toEqual([])

    controller.setEnabled(false)
    controller.setEnabled(true)
    resolvers[0]?.({ seeds: [seed('docker ps'), seed('docker pull')] })
    await Promise.resolve()
    await Promise.resolve()
    expect(controller.candidates()).toEqual([])
    expect(controller.display.candidateCount).toBe(0)
  })
})

describe('HintsController 路径补全', () => {
  it('加引号的路径候选没有虚影，但可被 Tab 接受为重写后的整行', () => {
    const harness = make()
    harness.setSources({
      seeds: [],
      paths: [
        {
          text: 'cd "/var/my app/"',
          eraseCount: 4,
          insertText: '"/var/my app/"',
          lastUsed: 1,
          useCount: 1,
        },
      ],
    })
    typeAligned(harness.controller, 'cd /var/my')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.display.candidateCount).toBe(1)

    expect(harness.controller.keydown(press('Tab'))).toBe(true)
    expect(harness.sent).toEqual(['\x7f'.repeat(4), '"/var/my app/"'])
    expect(harness.sent.join('')).not.toContain('\t')
    expect(harness.controller.display.candidateCount).toBe(0)
  })
})

describe('HintsController SSH 持续提示与行恢复', () => {
  it('已对齐行继续键入时按预测行立即更新虚影，不等远端回显', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    expect(harness.controller.display.ghostText).toBe('ker ps')

    harness.controller.input('k')
    expect(harness.controller.display).toMatchObject({ line: 'dock', ghostText: 'er ps' })
    expect(harness.controller.display.candidateCount).toBe(1)

    harness.controller.output('k')
    expect(harness.controller.display).toMatchObject({ line: 'dock', ghostText: 'er ps' })
  })

  it('等待回显时退格立即更新提示，并暴露需要屏幕校验的修订号', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    harness.controller.input('k')
    expect(harness.controller.display.ghostText).toBe('er ps')

    harness.controller.input('\x7f')
    expect(harness.controller.display).toMatchObject({ line: 'doc', ghostText: 'ker ps' })
    expect(harness.controller.needsTerminalSnapshot).toBe(true)

    harness.controller.syncTerminalSnapshot(
      { line: 'doc', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.needsTerminalSnapshot).toBe(false)
    expect(harness.controller.display.ghostText).toBe('ker ps')
  })

  it('SSH 预测遇到回显不符或超时后立即隐藏', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')

    harness.controller.input('k')
    expect(harness.controller.display.ghostText).toBe('er ps')
    harness.controller.output('x')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })

    vi.useFakeTimers()
    typeAligned(harness.controller, 'doc')
    harness.controller.input('k')
    vi.advanceTimersByTime(300)
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
  })

  it('本地终端等待回显期间仍不显示提示，旧语义不被 SSH 预测影响', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    harness.controller.input('k')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    harness.controller.output('k')
    expect(harness.controller.display.ghostText).toBe('er ps')
  })

  it('光标左右移动后先隐藏，行尾快照自动恢复提示无需回车', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    expect(harness.controller.display.ghostText).toBe('ker ps')

    harness.controller.input('\x1b[D')
    expect(harness.controller.display.ghostText).toBeNull()
    expect(harness.controller.needsTerminalSnapshot).toBe(true)

    harness.controller.syncTerminalSnapshot(
      { line: 'doc', cursorAtEnd: false },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display).toMatchObject({ line: 'doc', ghostText: null, candidateCount: 0 })

    harness.controller.input('\x1b[C')
    harness.controller.syncTerminalSnapshot(
      { line: 'doc', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display).toMatchObject({ line: 'doc', ghostText: 'ker ps', candidateCount: 1 })
  })

  it('空提示符翻看历史后从快照恢复当前行的最佳候选', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('deploy production')] })

    harness.controller.input('\x1b[A')
    expect(harness.controller.display.candidateCount).toBe(0)
    harness.controller.syncTerminalSnapshot(
      { line: 'deploy prod', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display).toMatchObject({ line: 'deploy prod', ghostText: 'uction' })
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['deploy production'])
  })

  it('Ctrl+U 后继续键入，快照必须反映新键入文本才恢复提示', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('git status')] })
    typeAligned(harness.controller, 'git statux')
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.input('\x15')
    harness.controller.input('git st')
    harness.controller.syncTerminalSnapshot(
      { line: 'git ', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display.candidateCount).toBe(0)

    harness.controller.syncTerminalSnapshot(
      { line: 'git st', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display).toMatchObject({ line: 'git st', ghostText: 'atus' })
  })

  it('Esc 后交给远端的 Tab 先隐藏，补全行快照返回后按新行恢复最佳虚影', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('git config'), seed('git commit --amend')] })
    typeAligned(harness.controller, 'git co')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 2 })

    expect(harness.controller.keydown(press('Escape'))).toBe(true)
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    expect(harness.controller.keydown(press('Tab'))).toBe(false)
    harness.controller.input('\t')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })

    harness.controller.syncTerminalSnapshot(
      { line: 'git commit', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display).toMatchObject({ line: 'git commit', ghostText: ' --amend' })
    expect(harness.controller.candidates().map((view) => view.text)).toEqual(['git commit --amend'])
    expect(harness.sent).toEqual([])
  })

  it('迟到修订号的快照被丢弃，不能覆盖之后的新输入', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    harness.controller.input('\x1b[D')
    const oldRevision = harness.controller.terminalRevision
    harness.controller.input('k')

    harness.controller.syncTerminalSnapshot({ line: 'dock', cursorAtEnd: true }, oldRevision)
    expect(harness.controller.display.ghostText).toBeNull()

    harness.controller.syncTerminalSnapshot(
      { line: 'dock', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display).toMatchObject({ line: 'dock', ghostText: 'er ps' })
  })

  it('行中间隐藏提示时 Esc/Enter/Tab 不被当作候选按键消费，回到行尾才恢复按键语义', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    harness.controller.input('\x1b[D')
    harness.controller.syncTerminalSnapshot(
      { line: 'doc', cursorAtEnd: false },
      harness.controller.terminalRevision,
    )

    expect(harness.controller.keydown(press('Escape'))).toBe(false)
    expect(harness.controller.keydown(press('Enter'))).toBe(false)
    expect(harness.controller.keydown(press('Tab'))).toBe(false)
    expect(harness.sent).toEqual([])

    harness.controller.input('\x1b[C')
    harness.controller.syncTerminalSnapshot(
      { line: 'doc', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.keydown(press('Escape'))).toBe(true)
    expect(harness.controller.display.ghostText).toBeNull()
  })

  it('预测的尾字符未回显前回车不提交，确认完整后才提交整行', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('echo one')] })
    typeAligned(harness.controller, 'echo o')
    harness.controller.input('n')
    harness.controller.input('\r')
    expect(harness.commits).toEqual([])

    harness.controller.output('n')
    expect(harness.commits).toEqual(['echo on'])
  })

  it('屏幕恢复的行只用于显示，回车不写入历史', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('echo one')] })
    typeAligned(harness.controller, 'echo o')
    harness.controller.input('\x1b[D')
    harness.controller.syncTerminalSnapshot(
      { line: 'echo on', cursorAtEnd: true },
      harness.controller.terminalRevision,
    )
    expect(harness.controller.display.ghostText).toBe('e')

    harness.controller.input('\r')
    expect(harness.commits).toEqual([])
  })

  it('新行首次回显确认前不乐观提示，避免密码/回显关闭时泄露候选', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('secret command')] })
    harness.controller.input('sec')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })

    harness.controller.output('x')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    expect(harness.commits).toEqual([])
  })

  it('SSH 全屏程序期间不提示也不提交，退出后等待新的回显再恢复', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')
    expect(harness.controller.display.ghostText).toBe('ker ps')

    harness.controller.setAlternate(true)
    harness.controller.input('k')
    harness.controller.output('k')
    harness.controller.input('\r')
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    expect(harness.commits).toEqual([])

    harness.controller.setAlternate(false)
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })
    typeAligned(harness.controller, 'doc')
    expect(harness.controller.display.ghostText).toBe('ker ps')
  })

  it('提示关闭期间不跟踪 SSH 命令，重新开启后从新的可信回显开始', () => {
    const harness = make({ sshSession: true })
    harness.setSources({ seeds: [seed('docker ps')] })
    typeAligned(harness.controller, 'doc')

    harness.controller.setEnabled(false)
    harness.controller.input('k')
    harness.controller.output('k')
    harness.controller.setEnabled(true)
    expect(harness.controller.display).toMatchObject({ ghostText: null, candidateCount: 0 })

    harness.controller.input('doc')
    harness.controller.output('doc')
    expect(harness.controller.display.ghostText).toBe('ker ps')
  })
})
