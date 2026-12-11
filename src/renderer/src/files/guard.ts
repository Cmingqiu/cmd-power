/**
 * 数据源令牌（Review Focus 1）：换会话 / 换数据源后旧请求的结果必须被丢弃，
 * 否则上一会话的目录会盖住当前会话的面板。
 */
export type SourceGuard = {
  /** 进入一个新的数据源，返回它的令牌；之后 `isCurrent` 只认这枚令牌。 */
  enter(token: string): symbol
  isCurrent(handle: symbol): boolean
}

export function createSourceGuard(): SourceGuard {
  let current: symbol | undefined
  return {
    enter(token) {
      // 令牌字符串本身不进守卫：调用方只关心「还是不是同一代」，换成新的 symbol 就不可再复活。
      current = Symbol(token)
      return current
    },
    isCurrent(handle) {
      return handle === current
    },
  }
}
