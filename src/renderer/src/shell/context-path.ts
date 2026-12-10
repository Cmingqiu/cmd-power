import type { Tab } from '../tabs'

/**
 * 上下文栏的路径降级链：OSC 7 上报目录 → 会话初始目录 → `~`。
 * 空白串按缺失处理，保证任何标签（包括没有 OSC 7 的 SSH 标签）都有可读路径。
 */
export function contextPath(tab: Pick<Tab, 'cwd' | 'initialCwd'> | undefined): string {
  return meaningful(tab?.cwd) ?? meaningful(tab?.initialCwd) ?? '~'
}

function meaningful(value: string | undefined): string | undefined {
  const path = value?.trim()
  return path ? path : undefined
}
