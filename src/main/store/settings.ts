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

function decimal(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** 文本设置：非字符串或纯空白一律回落默认值，避免把空路径当成"用户选的 shell"。 */
function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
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
    filePanelWidth: integer(
      value.filePanelWidth,
      DEFAULT_SETTINGS.filePanelWidth,
      FILE_PANEL_MIN_WIDTH,
      FILE_PANEL_MAX_WIDTH,
    ),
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
