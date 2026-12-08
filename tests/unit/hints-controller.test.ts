import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CandidateSeed } from '../../src/renderer/src/hints/candidates'
import {
  HintsController,
  type CandidateSources,
  type HintDisplay,
} from '../../src/renderer/src/hints/controller'

function seed(text: string): CandidateSeed {
  return { text, source: 'history', lastUsed: 1, useCount: 1 }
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

  it('多候选时 Tab 原样交给终端', () => {
    const harness = make()
    harness.setSources({ seeds: [seed('docker ps'), seed('docker pull')] })
    typeAligned(harness.controller, 'dock')
    expect(harness.controller.keydown(press('Tab'))).toBe(false)
    expect(harness.sent).toEqual([])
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
