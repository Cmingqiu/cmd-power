import { describe, expect, it } from 'vitest'
import {
  ACTIVE_LINE_BG,
  SEARCH_SELECTION,
  TERMINAL_THEMES,
  themeFor,
} from '../../src/renderer/src/terminal/theme'

const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const

const HEX = /^#[0-9a-f]{6}$/i
const THEMES = ['dark', 'light'] as const

function luminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16)
  const channels = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

describe('终端主题色板', () => {
  it('深色主题的 red/green/yellow 与界面语义令牌等值', () => {
    expect(TERMINAL_THEMES.dark.red).toBe('#e2837a')
    expect(TERMINAL_THEMES.dark.green).toBe('#6fcf9f')
    expect(TERMINAL_THEMES.dark.yellow).toBe('#ddb16e')
  })

  it('浅色主题的 red/green/yellow 用同色相的更深变体，在浅底上可读（≥4:1）', () => {
    for (const key of ['red', 'green', 'yellow'] as const) {
      const light = TERMINAL_THEMES.light[key]
      const dark = TERMINAL_THEMES.dark[key]
      expect(light, `light.${key}`).toMatch(HEX)
      // 浅底不能直接沿用深色令牌（约 2:1），必须换成更深的同色相变体。
      expect(light).not.toBe(dark)
      expect(luminance(light ?? '')).toBeLessThan(luminance(dark ?? ''))
      expect(
        contrastRatio(light ?? '', TERMINAL_THEMES.light.background ?? ''),
        `light.${key} 在浅色背景上的对比度`,
      ).toBeGreaterThanOrEqual(4)
    }
  })

  it('深色背景保持 #0b0f14，光标是青绿', () => {
    expect(TERMINAL_THEMES.dark.background).toBe('#0b0f14')
    expect(TERMINAL_THEMES.light.background).toBe('#f7f8fa')
    for (const theme of THEMES) {
      const cursor = TERMINAL_THEMES[theme].cursor
      expect(cursor, `${theme}.cursor`).toMatch(HEX)
      const value = Number.parseInt((cursor ?? '').slice(1), 16)
      const red = (value >> 16) & 0xff
      const green = (value >> 8) & 0xff
      const blue = value & 0xff
      // 青绿：绿色分量最高、红色分量最低，不是旧主题的蓝/蓝紫。
      expect(green).toBeGreaterThan(red)
      expect(green).toBeGreaterThan(blue)
      expect(blue).toBeGreaterThanOrEqual(red)
    }
    expect(TERMINAL_THEMES.dark.cursor).toBe('#3fbf9a')
    // 浅色背景上光标要换成对比足够的深青绿，不能沿用深色主题的亮青绿。
    expect(TERMINAL_THEMES.light.cursor).not.toBe(TERMINAL_THEMES.dark.cursor)
    expect(luminance(TERMINAL_THEMES.light.cursor ?? '')).toBeLessThan(luminance(TERMINAL_THEMES.dark.cursor ?? ''))
  })

  it('ANSI 键齐全、都是 #RRGGBB，bright* 是各自 base 的稍亮变体', () => {
    for (const theme of THEMES) {
      const palette = TERMINAL_THEMES[theme]
      for (const key of ANSI_KEYS) {
        expect(palette[key], `${theme}.${key}`).toMatch(HEX)
      }
      for (const key of ANSI_KEYS) {
        if (!key.startsWith('bright')) continue
        const baseKey = key.slice('bright'.length).toLowerCase() as (typeof ANSI_KEYS)[number]
        const base: string | undefined = palette[baseKey]
        const bright: string | undefined = palette[key]
        expect(typeof base, `${theme}.${baseKey}`).toBe('string')
        expect(luminance(bright ?? ''), `${theme}.${key} 应比 ${baseKey} 更亮`).toBeGreaterThan(luminance(base ?? ''))
      }
    }
  })

  it('blue/cyan/magenta/white 与语义三色互不相同（克制的独立色相）', () => {
    for (const theme of THEMES) {
      const palette = TERMINAL_THEMES[theme]
      const semantic = [palette.red, palette.green, palette.yellow]
      for (const key of ['blue', 'cyan', 'magenta', 'white'] as const) {
        expect(semantic, `${theme}.${key}`).not.toContain(palette[key])
      }
    }
  })

  it('搜索期只覆盖选区色，不破坏色板和光标', () => {
    for (const theme of THEMES) {
      const base = themeFor(theme, false)
      expect(base).toEqual(TERMINAL_THEMES[theme])
      const searching = themeFor(theme, true)
      expect(searching.selectionBackground).toBe(SEARCH_SELECTION.selectionBackground)
      expect(searching.selectionForeground).toBe(SEARCH_SELECTION.selectionForeground)
      expect(searching.selectionBackground).toBe('#ffd400')
      expect(searching.selectionForeground).toBe('#111318')
      expect({
        ...searching,
        selectionBackground: base.selectionBackground,
        selectionForeground: base.selectionForeground,
      }).toEqual(base)
    }
  })

  it('当前输入行高亮底色是 #RRGGBB 实色（decoration 不接受 rgba）', () => {
    for (const theme of THEMES) {
      expect(ACTIVE_LINE_BG[theme]).toMatch(HEX)
    }
  })
})
