import { useState } from 'react'

/**
 * 「只在某个键变化时才重建状态」的 state：键不变就沿用旧实例，变化的那一帧同步拿到新实例。
 * 数据源令牌必须按这个口径取当前代：不能等 effect 后再读 ref，
 * 因为异步读取会在 effect 之前发起、却在该 tick 之后才回写。
 */
export function useDerivedState<T>(create: () => T, key: readonly unknown[]): [T] {
  const [holder, setHolder] = useState<{ key: readonly unknown[]; value: T }>(() => ({ key, value: create() }))
  const same = holder.key.length === key.length && holder.key.every((part, index) => Object.is(part, key[index]))
  if (same) return [holder.value]
  const next = { key, value: create() }
  setHolder(next)
  return [next.value]
}
