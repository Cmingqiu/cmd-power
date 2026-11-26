import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * 极简原子 JSON 存储：读 → 迁移 → 写临时文件 → rename。
 * 不引 electron-store（它 v12 起只提供 ESM，CJS 主进程拿不到）。
 */
export class JsonStore<T> {
  private cache: T | undefined

  constructor(
    private readonly filePath: string,
    private readonly createDefault: () => T,
    private readonly migrate?: (raw: unknown) => T,
  ) {}

  async read(): Promise<T> {
    if (this.cache !== undefined) return this.cache
    try {
      const text = await readFile(this.filePath, 'utf8')
      const raw: unknown = JSON.parse(text)
      this.cache = this.migrate ? this.migrate(raw) : (raw as T)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        this.cache = this.createDefault()
      } else if (error instanceof SyntaxError) {
        // 文件损坏时不让应用起不来：备份一份再回到默认值。
        await this.backupCorrupt()
        this.cache = this.createDefault()
      } else {
        throw error
      }
    }
    return this.cache
  }

  async write(next: T): Promise<void> {
    this.cache = next
    await mkdir(dirname(this.filePath), { recursive: true })
    const tempPath = `${this.filePath}.tmp`
    await writeFile(tempPath, JSON.stringify(next, null, 2), 'utf8')
    await rename(tempPath, this.filePath)
  }

  async update(mutate: (current: T) => T): Promise<T> {
    const next = mutate(await this.read())
    await this.write(next)
    return next
  }

  private async backupCorrupt(): Promise<void> {
    try {
      const broken = await readFile(this.filePath, 'utf8')
      await writeFile(`${this.filePath}.corrupt`, broken, 'utf8')
    } catch {
      // 备份失败不影响恢复默认值。
    }
  }
}
