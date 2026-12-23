import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PendingUpdateStore } from '../../src/main/updates/pending-store'

const directories: string[] = []

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cmdpower-pending-update-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('待安装记录存储', () => {
  it('独立小 JSON 可写入并读回版本与安装包路径', () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const record = { version: '2.0.0', downloadedFile: 'C:\\cache\\cmdpower-2.0.0.exe' }

    store.write(record)

    expect(new PendingUpdateStore(directory).read()).toEqual(record)
    expect(JSON.parse(readFileSync(join(directory, 'pending-update.json'), 'utf8'))).toEqual(record)
  })

  it('缺失、空文件、损坏 JSON 与字段不完整的记录一律按没有记录处理', () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    expect(store.read()).toBeNull()

    writeFileSync(store.filePath, '', 'utf8')
    expect(store.read()).toBeNull()
    expect(existsSync(store.filePath)).toBe(false)

    writeFileSync(store.filePath, '{not json', 'utf8')
    expect(store.read()).toBeNull()
    expect(existsSync(store.filePath)).toBe(false)

    for (const bad of [
      'null',
      '[]',
      '{}',
      JSON.stringify({ version: '2.0.0' }),
      JSON.stringify({ version: '2.0.0', downloadedFile: '' }),
      JSON.stringify({ version: '', downloadedFile: 'C:\\x.exe' }),
      JSON.stringify({ version: 2, downloadedFile: 'C:\\x.exe' }),
    ]) {
      writeFileSync(store.filePath, bad, 'utf8')
      expect(store.read()).toBeNull()
      expect(existsSync(store.filePath)).toBe(false)
    }
  })

  it('写入失败不抛出，也不留下半截记录；clear 删除记录并容忍文件不存在', () => {
    const directory = tempDir()
    const blockedPath = join(directory, 'not-a-directory')
    writeFileSync(blockedPath, 'file', 'utf8')
    const failing = new PendingUpdateStore(blockedPath)

    expect(() => failing.write({ version: '2.0.0', downloadedFile: 'C:\\x.exe' })).not.toThrow()
    expect(failing.read()).toBeNull()

    const store = new PendingUpdateStore(directory)
    store.write({ version: '2.0.0', downloadedFile: 'C:\\x.exe' })
    store.clear()
    expect(store.read()).toBeNull()
    expect(() => store.clear()).not.toThrow()
  })
})
