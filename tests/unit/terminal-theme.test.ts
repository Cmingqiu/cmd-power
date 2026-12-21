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

const LIGHT_ANSI = {
  black: '#1f2328',
  red: '#a84237',
  green: '#166f50',
  yellow: '#825410',
  blue: '#26587f',
  magenta: '#7a4489',
  cyan: '#17657a',
  white: '#5a6671',
  brightBlack: '#3f4c57',
  brightRed: '#b84f45',
  brightGreen: '#237a59',
  brightYellow: '#93651c',
  brightBlue: '#3a7098',
  brightMagenta: '#93569f',
  brightCyan: '#22788d',
  brightWhite: '#65727d',
} as const

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function luminance(hex: string): number {
  const linear = channels(hex).map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0)
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

function hue(hex: string): number {
  const [red = 0, green = 0, blue = 0] = channels(hex).map((channel) => channel / 255)
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  if (max === min) return 0
  const delta = max - min
  const raw =
    max === red ? ((green - blue) / delta + (green < blue ? 6 : 0)) : max === green ? (blue - red) / delta + 2 : (red - green) / delta + 4
  return raw * 60
}

function hueDistance(a: number, b: number): number {
  const distance = Math.abs(a - b) % 360
  return Math.min(distance, 360 - distance)
}

function inHueFamily(hex: string, family: string): boolean {
  const value = hue(hex)
  if (family === 'red') return value <= 20 || value >= 340
  if (family === 'yellow') return value >= 28 && value <= 55
  if (family === 'green') return value >= 140 && value <= 175
  if (family === 'cyan') return value >= 180 && value <= 199
  if (family === 'blue') return value >= 200 && value <= 230
  return value >= 270 && value <= 310
}

describe('终端色板与搜索不变量', () => {
  it('深色色板与当前输入行底色保持原样（回归基线）', () => {
    expect(TERMINAL_THEMES.dark).toEqual({
      background: '#0b0f14',
      foreground: '#d8dce3',
      cursor: '#3fbf9a',
      cursorAccent: '#0b0f14',
      selectionBackground: '#2a3a52',
      black: '#3a4350',
      red: '#e2837a',
      green: '#6fcf9f',
      yellow: '#ddb16e',
      blue: '#7fa6c9',
      magenta: '#b69bc9',
      cyan: '#7fc0da',
      white: '#b9c5d1',
      brightBlack: '#6a7784',
      brightRed: '#f0a39b',
      brightGreen: '#93e2bd',
      brightYellow: '#eccb90',
      brightBlue: '#a3c4e0',
      brightMagenta: '#cfb9df',
      brightCyan: '#a6dbee',
      brightWhite: '#e4ecf2',
    })
    expect(ACTIVE_LINE_BG.dark).toBe('#12161b')
  })

  it('深色主题的 red/green/yellow 与界面语义令牌等值', () => {
    expect(TERMINAL_THEMES.dark.red).toBe('#e2837a')
    expect(TERMINAL_THEMES.dark.green).toBe('#6fcf9f')
    expect(TERMINAL_THEMES.dark.yellow).toBe('#ddb16e')
  })

  it('浅色背景与默认前景保持冷灰白 / 深墨身份，正文对比 ≥4.5:1', () => {
    expect(TERMINAL_THEMES.light.background).toBe('#f7f8fa')
    expect(TERMINAL_THEMES.light.foreground).toBe('#1f2328')
    expect(
      contrastRatio(TERMINAL_THEMES.light.foreground ?? '', TERMINAL_THEMES.light.background ?? ''),
    ).toBeGreaterThanOrEqual(4.5)
  })

  it('浅色 ANSI 取调校后的可读色值，全部在 #f7f8fa 上达到 ≥4.5:1', () => {
    const light = TERMINAL_THEMES.light
    expect(Object.fromEntries(ANSI_KEYS.map((key) => [key, light[key]]))).toEqual(LIGHT_ANSI)
    for (const key of ANSI_KEYS) {
      expect(
        contrastRatio(light[key] ?? '', light.background ?? ''),
        `light.${key} 在浅色背景上的对比度`,
      ).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('浅色 red/green/yellow 与浅色界面语义令牌等值并保持各自色相，对比高于既有 4:1 底线', () => {
    expect(TERMINAL_THEMES.light.red).toBe('#a84237')
    expect(TERMINAL_THEMES.light.green).toBe('#166f50')
    expect(TERMINAL_THEMES.light.yellow).toBe('#825410')
    for (const key of ['red', 'green', 'yellow'] as const) {
      const light = TERMINAL_THEMES.light[key]
      const dark = TERMINAL_THEMES.dark[key]
      expect(light, `light.${key}`).toMatch(HEX)
      // 浅底不能直接沿用深色令牌（约 2:1），必须换成更深的同色相变体。
      expect(light).not.toBe(dark)
      expect(luminance(light ?? '')).toBeLessThan(luminance(dark ?? ''))
      expect(inHueFamily(light ?? '', key), `light.${key} 保留 ${key} 色相`).toBe(true)
      expect(contrastRatio(light ?? '', TERMINAL_THEMES.light.background ?? '')).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('ANSI 键齐全、都是 #RRGGBB，bright* 是各自 base 的更亮变体且保持同色相', () => {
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
        if (!['black', 'white'].includes(baseKey)) {
          expect(hueDistance(hue(bright ?? ''), hue(base ?? '')), `${theme}.${key} 保持 ${baseKey} 色相`).toBeLessThanOrEqual(20)
        }
      }
    }
    for (const key of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'] as const) {
      expect(inHueFamily(TERMINAL_THEMES.light[key] ?? '', key), `light.${key} 保留 ${key} 色相`).toBe(true)
      const brightKey = `bright${key.charAt(0).toUpperCase()}${key.slice(1)}` as keyof typeof LIGHT_ANSI
      expect(inHueFamily(TERMINAL_THEMES.light[brightKey] ?? '', key), `light.${brightKey} 保留 ${key} 色相`).toBe(true)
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

  it('光标是青绿：深色保持原值，浅色用对比足够的深青绿且光标内文字清晰', () => {
    for (const theme of THEMES) {
      const cursor = TERMINAL_THEMES[theme].cursor
      const [red = 0, green = 0, blue = 0] = channels(cursor ?? '')
      // 青绿：绿色分量最高、红色分量最低，不是旧主题的蓝/蓝紫。
      expect(green).toBeGreaterThan(red)
      expect(green).toBeGreaterThan(blue)
      expect(blue).toBeGreaterThanOrEqual(red)
    }
    expect(TERMINAL_THEMES.dark.background).toBe('#0b0f14')
    expect(TERMINAL_THEMES.dark.cursor).toBe('#3fbf9a')
    expect(TERMINAL_THEMES.light.cursor).toBe('#14735f')
    expect(TERMINAL_THEMES.light.cursorAccent).toBe('#f7f8fa')
    expect(
      contrastRatio(TERMINAL_THEMES.light.cursor ?? '', TERMINAL_THEMES.light.background ?? ''),
    ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrastRatio(TERMINAL_THEMES.light.cursorAccent ?? '', TERMINAL_THEMES.light.cursor ?? ''),
    ).toBeGreaterThanOrEqual(4.5)
  })

  it('浅色文本选择是柔和的冷蓝实色，选中文字保持可读；深色文本选择不变', () => {
    const light = TERMINAL_THEMES.light
    expect(light.selectionBackground).toBe('#cbdcee')
    expect(light.selectionBackground).toMatch(HEX)
    const [red = 0, green = 0, blue = 0] = channels(light.selectionBackground ?? '')
    expect(blue).toBeGreaterThan(green)
    expect(green).toBeGreaterThan(red)
    expect(light.selectionForeground).toBeUndefined()
    expect(contrastRatio(light.foreground ?? '', light.selectionBackground ?? '')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(light.selectionBackground ?? '', light.background ?? '')).toBeGreaterThanOrEqual(1.25)
    expect(TERMINAL_THEMES.dark.selectionBackground).toBe('#2a3a52')
  })

  it('当前输入行底色仍是 #RRGGBB 实色：浅色用与背景、文本选择都可区分的冷色', () => {
    for (const theme of THEMES) {
      expect(ACTIVE_LINE_BG[theme]).toMatch(HEX)
    }
    expect(ACTIVE_LINE_BG.light).toBe('#eaf0f5')
    const light = TERMINAL_THEMES.light
    expect(contrastRatio(ACTIVE_LINE_BG.light, light.background ?? '')).toBeGreaterThanOrEqual(1.07)
    expect(contrastRatio(light.foreground ?? '', ACTIVE_LINE_BG.light)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(light.selectionBackground ?? '', ACTIVE_LINE_BG.light)).toBeGreaterThanOrEqual(1.15)
  })

  it('搜索期只覆盖选区色：黄底深字满足对比，色板、光标与背景保持不变', () => {
    expect(Object.keys(SEARCH_SELECTION).sort()).toEqual(['selectionBackground', 'selectionForeground'])
    for (const theme of THEMES) {
      const base = themeFor(theme, false)
      expect(base).toEqual(TERMINAL_THEMES[theme])
      const searching = themeFor(theme, true)
      expect(searching.selectionBackground).toBe(SEARCH_SELECTION.selectionBackground)
      expect(searching.selectionForeground).toBe(SEARCH_SELECTION.selectionForeground)
      expect(searching.selectionBackground).toBe('#ffd400')
      expect(searching.selectionForeground).toBe('#111318')
      expect(contrastRatio(searching.selectionForeground ?? '', searching.selectionBackground ?? '')).toBeGreaterThanOrEqual(4.5)
      expect(searching.selectionBackground).not.toBe(base.selectionBackground)
      expect({
        ...searching,
        selectionBackground: base.selectionBackground,
        selectionForeground: base.selectionForeground,
      }).toEqual(base)
    }
  })
})
