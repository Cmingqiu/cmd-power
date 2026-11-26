/**
 * 把绝对路径拆成需要展开的祖先链：`/var/log` → ['/', '/var', '/var/log']。
 * 跟随目录时用它一次性把路径链展开，避免逐层猜测。
 */
export function cwdChain(path: string): string[] {
  if (!path.startsWith('/')) return []
  const parts = path.split('/').filter((part) => part.length > 0)
  const chain = ['/']
  let current = ''
  for (const part of parts) {
    current += `/${part}`
    chain.push(current)
  }
  return chain
}
