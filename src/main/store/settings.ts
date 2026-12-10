import { join } from 'node:path'
import {
  DEFAULT_APP_SETTINGS,
  FILE_PANEL_MAX_WIDTH,
  FILE_PANEL_MIN_WIDTH,
  type AcceptKeySetting,
  type AppSettings,
  type PasteNewlinePolicy,
  type SettingsPatch,
  type TerminalCursorStyle,
  type TerminalTheme,
} from '../../shared/ipc'
import { JsonStore } from './json-store'

export const DEFAULT_SETTINGS: AppSettings = DEFAULT_APP_SETTINGS

type SettingsFile = AppSettings & { schemaVersion: number }

const SCHEMA_VERSION = 1

const RAIL_MIN_WIDTH = 220
const RAIL_MAX_WIDTH = 320

const ACCEPT_KEYS: readonly AcceptKeySetting[] = ['tab', 'right-arrow', 'ctrl-space', 'off']
const PASTE_POLICIES: readonly PasteNewlinePolicy[] = ['keep', 'strip']
const CURSOR_STYLES: readonly TerminalCursorStyle[] = ['block', 'underline', 'bar']
const THEMES: readonly TerminalTheme[] = ['dark', 'light']

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? Math.round(value)
    : fallback
}

/** 连续量（如面板宽度）：非法回落默认值，越界夹到范围内——手改文件写出 5000 时用 1200 而不是默认值。 */
function clampedInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.round(value), min), max)
}

function decimal(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 文本设置：非字符串回落默认值，不做 trim——设置框是受控输入，落盘即 trim 会把用户正在敲的
 * 首尾空格吃掉（例如参数 `-NoLogo -NoProfile` 敲到一半空格就消失）；去空白由使用方在读时做。
 */
function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

/** 设置文件可能被手改或来自旧版本：任何字段坏了都回落默认值，不让应用起不来。 */
export function normalizeSettings(raw: unknown): AppSettings {
  const value = (raw ?? {}) as Partial<Record<keyof AppSettings, unknown>>
  const snippets = Array.isArray(value.snippets)
    ? value.snippets.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : DEFAULT_SETTINGS.snippets
  const initCommands =
    value.initCommands && typeof value.initCommands === 'object' && !Array.isArray(value.initCommands)
      ? Object.fromEntries(
          Object.entries(value.initCommands).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : DEFAULT_SETTINGS.initCommands
  const collapsedGroups =
    value.collapsedGroups && typeof value.collapsedGroups === 'object' && !Array.isArray(value.collapsedGroups)
      ? Object.fromEntries(
          Object.entries(value.collapsedGroups).filter(
            (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
          ),
        )
      : DEFAULT_SETTINGS.collapsedGroups
  // 只做类型收敛；去重与截断由渲染层归约器负责，主进程不重复该策略。
  const recentGroups = Array.isArray(value.recentGroups)
    ? value.recentGroups.filter((item): item is string => typeof item === 'string')
    : DEFAULT_SETTINGS.recentGroups
  return {
    hintsEnabled: bool(value.hintsEnabled, DEFAULT_SETTINGS.hintsEnabled),
    acceptKey: pick(value.acceptKey, ACCEPT_KEYS, DEFAULT_SETTINGS.acceptKey),
    candidateLimit: integer(value.candidateLimit, DEFAULT_SETTINGS.candidateLimit, 1, 100),
    scrollback: integer(value.scrollback, DEFAULT_SETTINGS.scrollback, 1000, 200_000),
    pasteNewline: pick(value.pasteNewline, PASTE_POLICIES, DEFAULT_SETTINGS.pasteNewline),
    followEnabled: bool(value.followEnabled, DEFAULT_SETTINGS.followEnabled),
    historyPaused: bool(value.historyPaused, DEFAULT_SETTINGS.historyPaused),
    fontFamily:
      typeof value.fontFamily === 'string' && value.fontFamily.trim().length > 0
        ? value.fontFamily
        : DEFAULT_SETTINGS.fontFamily,
    fontSize: integer(value.fontSize, DEFAULT_SETTINGS.fontSize, 8, 40),
    lineHeight: decimal(value.lineHeight, DEFAULT_SETTINGS.lineHeight, 0.8, 3),
    cursorStyle: pick(value.cursorStyle, CURSOR_STYLES, DEFAULT_SETTINGS.cursorStyle),
    theme: pick(value.theme, THEMES, DEFAULT_SETTINGS.theme),
    snippets,
    initCommands,
    filePanelWidth: clampedInteger(
      value.filePanelWidth,
      DEFAULT_SETTINGS.filePanelWidth,
      FILE_PANEL_MIN_WIDTH,
      FILE_PANEL_MAX_WIDTH,
    ),
    filesCollapsed: bool(value.filesCollapsed, DEFAULT_SETTINGS.filesCollapsed),
    railWidth: clampedInteger(value.railWidth, DEFAULT_SETTINGS.railWidth, RAIL_MIN_WIDTH, RAIL_MAX_WIDTH),
    collapsedGroups,
    recentGroups,
    watermarkEnabled: bool(value.watermarkEnabled, DEFAULT_SETTINGS.watermarkEnabled),
    sidebarCollapsed: bool(value.sidebarCollapsed, DEFAULT_SETTINGS.sidebarCollapsed),
    localShell: text(value.localShell, DEFAULT_SETTINGS.localShell),
    localShellArgs: text(value.localShellArgs, DEFAULT_SETTINGS.localShellArgs),
  }
}

/** settings.json 独立于主机清单：便于备份与排障；schemaVersion 驱动迁移。 */
export class SettingsStore {
  private readonly store: JsonStore<SettingsFile>

  constructor(directory: string) {
    this.store = new JsonStore<SettingsFile>(
      join(directory, 'settings.json'),
      () => ({ schemaVersion: SCHEMA_VERSION, ...DEFAULT_SETTINGS }),
      (raw) => ({ schemaVersion: SCHEMA_VERSION, ...normalizeSettings(raw) }),
    )
  }

  async read(): Promise<AppSettings> {
    const { schemaVersion: _schemaVersion, ...settings } = await this.store.read()
    return normalizeSettings(settings)
  }

  async update(patch: SettingsPatch): Promise<AppSettings> {
    const next = await this.store.update((current) => {
      const { schemaVersion: _schemaVersion, ...settings } = current
      return { schemaVersion: SCHEMA_VERSION, ...normalizeSettings({ ...settings, ...patch }) }
    })
    const { schemaVersion: _schemaVersion, ...settings } = next
    return settings
  }
}
