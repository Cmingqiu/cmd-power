/**
 * 同名冲突选择「重命名」时生成一个不冲突的名字：name.txt → name-1.txt。
 * 抽成纯函数便于单测，避免把命名规则埋在 IPC 处理器里。
 */
export function uniqueName(name: string, existing: ReadonlySet<string>, limit = 1000): string {
  if (!existing.has(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const suffix = dot > 0 ? name.slice(dot) : ''
  for (let index = 1; index < limit; index += 1) {
    const candidate = `${stem}-${index}${suffix}`
    if (!existing.has(candidate)) return candidate
  }
  return `${stem}-${Date.now()}${suffix}`
}
