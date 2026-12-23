import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, SettingsStore } from '../../src/main/store/settings'

async function tempDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'cmdpower-settings-'))
}

describe('SettingsStore', () => {
  it('没有设置文件时返回完整默认值', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      expect(await store.read()).toEqual(DEFAULT_SETTINGS)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('写入后重建实例仍能读到（持久化）', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      await store.update({ fontSize: 16, acceptKey: 'right-arrow', hintsEnabled: false })
      const reopened = new SettingsStore(directory)
      const settings = await reopened.read()
      expect(settings.fontSize).toBe(16)
      expect(settings.acceptKey).toBe('right-arrow')
      expect(settings.hintsEnabled).toBe(false)
      // 未涉及字段保持默认值。
      expect(settings.scrollback).toBe(DEFAULT_SETTINGS.scrollback)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('非法值与超范围值在读取时回落到默认值或安全范围', async () => {
    const directory = await tempDir()
    try {
      await writeFile(
        join(directory, 'settings.json'),
        JSON.stringify({
          schemaVersion: 1,
          fontSize: 999,
          lineHeight: 0.1,
          scrollback: -10,
          acceptKey: 'space',
          cursorStyle: 'beam',
          pasteNewline: 'replace',
          snippets: 'not-an-array',
          initCommands: ['nope'],
          filePanelWidth: 5000,
          sidebarCollapsed: 'yes',
          localShell: 42,
          localShellArgs: ['--login'],
        }),
        'utf8',
      )
      const settings = await new SettingsStore(directory).read()
      expect(settings.fontSize).toBe(DEFAULT_SETTINGS.fontSize)
      expect(settings.lineHeight).toBe(DEFAULT_SETTINGS.lineHeight)
      expect(settings.scrollback).toBe(DEFAULT_SETTINGS.scrollback)
      expect(settings.acceptKey).toBe('tab')
      expect(settings.cursorStyle).toBe('block')
      expect(settings.pasteNewline).toBe('keep')
      expect(settings.snippets).toEqual([])
      expect(settings.initCommands).toEqual({})
      // 越界宽度夹到边界（连续量），而不是整整回落默认值。
      expect(settings.filePanelWidth).toBe(480)
      expect(settings.sidebarCollapsed).toBe(false)
      expect(settings.localShell).toBe('')
      expect(settings.localShellArgs).toBe('')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('面板宽度、会话栏收起与本地 shell 设置能持久化，越界夹到安全范围', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      await store.update({
        filePanelWidth: 420,
        sidebarCollapsed: true,
        localShell: 'C:\\Program Files\\Git\\bin\\bash.exe',
        localShellArgs: '-i --login',
      })
      const reopened = await new SettingsStore(directory).read()
      expect(reopened.filePanelWidth).toBe(420)
      expect(reopened.sidebarCollapsed).toBe(true)
      expect(reopened.localShell).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
      expect(reopened.localShellArgs).toBe('-i --login')

      // 设置框是受控输入：首尾空格必须原样保留，否则用户敲下一段参数时空格会被吃掉。
      await store.update({ localShellArgs: '-NoLogo -NoProfile ' })
      expect((await store.read()).localShellArgs).toBe('-NoLogo -NoProfile ')

      await store.update({ filePanelWidth: 100 })
      expect((await store.read()).filePanelWidth).toBe(220)
      await store.update({ filePanelWidth: 50_000 })
      expect((await store.read()).filePanelWidth).toBe(480)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('字体族清空或仅含空白时原样保留，非字符串才回落默认值', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      for (const fontFamily of ['', '   ']) {
        expect((await store.update({ fontFamily })).fontFamily).toBe(fontFamily)
        expect((await new SettingsStore(directory).read()).fontFamily).toBe(fontFamily)
      }

      await store.update({ fontFamily: '', fontSize: 17 })
      const afterOtherPatch = await new SettingsStore(directory).read()
      expect(afterOtherPatch.fontFamily).toBe('')
      expect(afterOtherPatch.fontSize).toBe(17)

      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, fontFamily: 42 }), 'utf8')
      expect((await new SettingsStore(directory).read()).fontFamily).toBe(DEFAULT_SETTINGS.fontFamily)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('更新只合并给定字段，并原样保存片段与按主机初始化命令', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      const first = await store.update({ snippets: ['git status', 'docker compose up -d'] })
      expect(first.snippets).toEqual(['git status', 'docker compose up -d'])
      const second = await store.update({ initCommands: { 'ssh-config:box': 'export LANG=C.UTF-8' } })
      expect(second.snippets).toEqual(['git status', 'docker compose up -d'])
      expect(second.initCommands['ssh-config:box']).toBe('export LANG=C.UTF-8')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('新增字段有默认值且 patch 合并保留其它字段', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      const loaded = await store.read()
      expect(loaded.railWidth).toBe(252)
      expect(loaded.watermarkEnabled).toBe(true)
      const patched = await store.update({ filesCollapsed: true })
      expect(patched.filesCollapsed).toBe(true)
      expect(patched.fontSize).toBe(loaded.fontSize)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('旧设置文件缺少新字段时补默认值，railWidth 越界夹到安全范围', async () => {
    const directory = await tempDir()
    try {
      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, fontSize: 15 }), 'utf8')
      const store = new SettingsStore(directory)
      const settings = await store.read()
      expect(settings.fontSize).toBe(15)
      expect(settings.railWidth).toBe(252)
      expect(settings.filesCollapsed).toBe(false)
      expect(settings.collapsedGroups).toEqual({})
      expect(settings.watermarkEnabled).toBe(true)

      await store.update({ railWidth: 100 })
      expect((await store.read()).railWidth).toBe(220)
      await store.update({ railWidth: 999 })
      expect((await store.read()).railWidth).toBe(320)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('尺寸大小默认小档、三档都能持久化，缺失或非法值回落小档', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      expect((await store.read()).uiSize).toBe('small')

      for (const uiSize of ['medium', 'large', 'small'] as const) {
        await store.update({ uiSize })
        expect((await new SettingsStore(directory).read()).uiSize).toBe(uiSize)
      }

      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, uiSize: 'huge' }), 'utf8')
      expect((await store.read()).uiSize).toBe('small')

      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, fontSize: 15 }), 'utf8')
      expect((await store.read()).uiSize).toBe('small')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('应用主题沿用原有 theme 字段：默认深色、只有深浅两态、持久化且缺失或非法时回落深色', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      expect((await store.read()).theme).toBe('dark')

      await store.update({ theme: 'light' })
      expect((await new SettingsStore(directory).read()).theme).toBe('light')
      await store.update({ theme: 'dark' })
      expect((await new SettingsStore(directory).read()).theme).toBe('dark')

      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, theme: 'sepia' }), 'utf8')
      expect((await store.read()).theme).toBe('dark')
      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, fontSize: 15 }), 'utf8')
      expect((await store.read()).theme).toBe('dark')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('旧设置文件残留 recentGroups 时被忽略，更新后不再写回', async () => {
    const directory = await tempDir()
    try {
      await writeFile(
        join(directory, 'settings.json'),
        JSON.stringify({ schemaVersion: 1, recentGroups: ['Frontend'] }),
        'utf8',
      )
      const store = new SettingsStore(directory)
      const loaded = await store.read()
      expect('recentGroups' in loaded).toBe(false)

      await store.update({ railWidth: 300 })
      const raw = JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8')) as Record<string, unknown>
      expect('recentGroups' in raw).toBe(false)
      expect(raw.railWidth).toBe(300)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('自动更新默认开启，false 可持久化；旧文件缺字段或非布尔值回落开启', async () => {
    const directory = await tempDir()
    try {
      const store = new SettingsStore(directory)
      expect(DEFAULT_SETTINGS.autoUpdate).toBe(true)
      expect((await store.read()).autoUpdate).toBe(true)

      await store.update({ autoUpdate: false })
      expect((await new SettingsStore(directory).read()).autoUpdate).toBe(false)
      const raw = JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8')) as Record<string, unknown>
      expect(raw.autoUpdate).toBe(false)

      await store.update({ autoUpdate: true })
      expect((await new SettingsStore(directory).read()).autoUpdate).toBe(true)

      // 旧版本写下的设置文件没有 autoUpdate 字段。
      await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: 1, fontSize: 15 }), 'utf8')
      expect((await store.read()).autoUpdate).toBe(true)

      for (const bad of ['false', 0, null, {}, []]) {
        await writeFile(
          join(directory, 'settings.json'),
          JSON.stringify({ schemaVersion: 1, autoUpdate: bad }),
          'utf8',
        )
        expect((await store.read()).autoUpdate).toBe(true)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('配置文件损坏时回到默认值并备份', async () => {
    const directory = await tempDir()
    try {
      await writeFile(join(directory, 'settings.json'), '{broken', 'utf8')
      const settings = await new SettingsStore(directory).read()
      expect(settings).toEqual(DEFAULT_SETTINGS)
      const backup = await readFile(join(directory, 'settings.json.corrupt'), 'utf8').catch(() => '')
      expect(backup).toBe('{broken')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
