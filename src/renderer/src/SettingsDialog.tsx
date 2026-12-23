import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { AppSettings, HostSummary, SettingsPatch, UiSize, UpdateState } from '../../shared/ipc'
import DialogShell from './DialogShell'
import { api } from './api'
import { updateErrorText } from './error-text'
import { LOCAL_HOST_ID } from './tabs'
import { updateActionVisibility } from './updates/actions'
import { confirmUpdateLabel } from './updates/prompt'
import { updateStatusText } from './updates/status'

const OSC7_TEMPLATE = `PROMPT_COMMAND='printf "\\033]7;file://%s%s\\033\\\\" "$HOSTNAME" "$PWD"'`

type SettingsCategory = 'hints' | 'appearance' | 'local' | 'init' | 'about'

const SETTINGS_CATEGORIES: { id: SettingsCategory; label: string }[] = [
  { id: 'hints', label: '输入提示' },
  { id: 'appearance', label: '外观' },
  { id: 'local', label: '本地终端' },
  { id: 'init', label: '初始化命令' },
  { id: 'about', label: '关于CmdPower' },
]

const UI_SIZE_OPTIONS: readonly { value: UiSize; label: string }[] = [
  { value: 'small', label: '小' },
  { value: 'medium', label: '中' },
  { value: 'large', label: '大' },
]

type Props = {
  settings: AppSettings
  hosts: HostSummary[]
  onChange: (patch: SettingsPatch) => void
  onClearHistory: () => void
  onClearHostHistory: (hostId: string) => void
  onKnownHosts: () => void
  onClose: () => void
  updateState: UpdateState
  onCheckUpdate: () => void
  onConfirmUpdate: () => void
  onCancelCountdown: () => void
  onInstallReady: () => void
  onRetryUpdate: () => void
}

export default function SettingsDialog(props: Props) {
  const { settings } = props
  const [category, setCategory] = useState<SettingsCategory>('hints')
  const [fontFamilyDraft, setFontFamilyDraft] = useState(settings.fontFamily)
  const fontFamilyComposingRef = useRef(false)
  const fontFamilyDirtyRef = useRef(false)
  const committedFontFamilyRef = useRef(settings.fontFamily)
  const [snippetDraft, setSnippetDraft] = useState(settings.snippets.join('\n'))
  const [initHostId, setInitHostId] = useState(props.hosts[0]?.id ?? '')
  const [initDraft, setInitDraft] = useState(settings.initCommands[props.hosts[0]?.id ?? ''] ?? '')
  const [clearHostId, setClearHostId] = useState(props.hosts[0]?.id ?? '')
  const [copied, setCopied] = useState(false)
  const [appInfo, setAppInfo] = useState<Awaited<ReturnType<typeof api.appInfo>> | null>(null)
  const uiSizeIndex = Math.max(
    0,
    UI_SIZE_OPTIONS.findIndex((option) => option.value === settings.uiSize),
  )
  const uiSizeLabel = UI_SIZE_OPTIONS[uiSizeIndex]?.label ?? '小'
  const tabRefs = useRef<Record<SettingsCategory, HTMLButtonElement | null>>({
    hints: null,
    appearance: null,
    local: null,
    init: null,
    about: null,
  })

  const commitFontFamily = (fontFamily: string): void => {
    if (fontFamily === committedFontFamilyRef.current) return
    committedFontFamilyRef.current = fontFamily
    props.onChange({ fontFamily })
  }

  useEffect(() => {
    if (!fontFamilyDirtyRef.current) {
      setFontFamilyDraft(settings.fontFamily)
      committedFontFamilyRef.current = settings.fontFamily
    } else if (settings.fontFamily === committedFontFamilyRef.current && !fontFamilyComposingRef.current) {
      fontFamilyDirtyRef.current = false
    }
  }, [settings.fontFamily])

  useEffect(() => {
    let cancelled = false
    api.appInfo().then(
      (info) => {
        if (!cancelled) setAppInfo(info)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [])

  const saveSnippets = (): void => {
    props.onChange({
      snippets: snippetDraft
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    })
  }

  const saveInitCommand = (): void => {
    if (!initHostId) return
    const next = { ...settings.initCommands }
    if (initDraft.trim()) next[initHostId] = initDraft
    else delete next[initHostId]
    props.onChange({ initCommands: next })
  }

  // 切类和关闭会卸载当前面板，不能只依赖失焦事件上报草稿。
  const commitDrafts = (): void => {
    saveSnippets()
    saveInitCommand()
  }

  const selectCategory = (next: SettingsCategory): void => {
    if (next === category) return
    commitDrafts()
    setCategory(next)
  }

  const requestClose = (): void => {
    commitDrafts()
    props.onClose()
  }

  const openKnownHosts = (): void => {
    commitDrafts()
    props.onKnownHosts()
  }

  const onCategoryKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIndex: number | undefined
    if (event.key === 'ArrowDown') nextIndex = (index + 1) % SETTINGS_CATEGORIES.length
    else if (event.key === 'ArrowUp') nextIndex = (index - 1 + SETTINGS_CATEGORIES.length) % SETTINGS_CATEGORIES.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = SETTINGS_CATEGORIES.length - 1
    if (nextIndex === undefined) return
    event.preventDefault()
    const next = SETTINGS_CATEGORIES[nextIndex]
    if (!next) return
    selectCategory(next.id)
    tabRefs.current[next.id]?.focus()
  }

  const hintsSection = (
    <section className="settings-section" aria-label="输入提示">
      <h3>输入提示</h3>
      <div className="settings-grid">
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.hintsEnabled}
            onChange={(event) => props.onChange({ hintsEnabled: event.target.checked })}
          />
          启用输入提示
        </label>
        <label>
          接受键
          <select
            value={settings.acceptKey}
            onChange={(event) => props.onChange({ acceptKey: event.target.value as AppSettings['acceptKey'] })}
          >
            <option value="tab">Tab</option>
            <option value="right-arrow">右方向键</option>
            <option value="ctrl-space">Ctrl+Space</option>
            <option value="off">关闭（只提示不补全）</option>
          </select>
        </label>
        <label>
          候选数量上限
          <input
            type="number"
            min={1}
            max={100}
            value={settings.candidateLimit}
            onChange={(event) => props.onChange({ candidateLimit: Number(event.target.value) || 20 })}
          />
        </label>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.historyPaused}
            onChange={(event) => props.onChange({ historyPaused: event.target.checked })}
          />
          暂停记录命令历史
        </label>
      </div>

      <label className="settings-wide">
        用户片段（每行一条，可作为补全候选）
        <textarea
          rows={3}
          value={snippetDraft}
          onChange={(event) => setSnippetDraft(event.target.value)}
          onBlur={saveSnippets}
        />
      </label>

      <div className="settings-row">
        <button type="button" onClick={props.onClearHistory}>
          清空全部历史
        </button>
        <select value={clearHostId} onChange={(event) => setClearHostId(event.target.value)} aria-label="按主机清空">
          {props.hosts.map((host) => (
            <option key={host.id} value={host.id}>
              {host.name}
            </option>
          ))}
          {/* 本地终端的命令历史也挂在伪主机 id 上，保留它的清空入口。 */}
          <option value={LOCAL_HOST_ID}>本地终端</option>
        </select>
        <button type="button" onClick={() => props.onClearHostHistory(clearHostId)}>
          清空该主机历史
        </button>
      </div>
    </section>
  )

  const appearanceSection = (
    <section className="settings-section" aria-label="外观">
      <h3>外观</h3>
      <div className="settings-grid">
        <label className="settings-wide">
          字体族
          <input
            value={fontFamilyDraft}
            onCompositionStart={() => {
              fontFamilyComposingRef.current = true
              fontFamilyDirtyRef.current = true
            }}
            onChange={(event) => {
              const fontFamily = event.target.value
              fontFamilyDirtyRef.current = true
              setFontFamilyDraft(fontFamily)
              // 组合期间只更新本地草稿；异步设置回包不能反过来覆盖输入法正在替换的文本。
              if (!fontFamilyComposingRef.current) commitFontFamily(fontFamily)
            }}
            onCompositionEnd={(event) => {
              fontFamilyComposingRef.current = false
              fontFamilyDirtyRef.current = true
              const fontFamily = event.currentTarget.value
              setFontFamilyDraft(fontFamily)
              commitFontFamily(fontFamily)
            }}
          />
        </label>
        <label>
          字号
          <input
            type="number"
            min={8}
            max={40}
            value={settings.fontSize}
            onChange={(event) => props.onChange({ fontSize: Number(event.target.value) || 13 })}
          />
        </label>
        <label>
          行高
          <input
            type="number"
            step="0.1"
            min={0.8}
            max={3}
            value={settings.lineHeight}
            onChange={(event) => props.onChange({ lineHeight: Number(event.target.value) || 1.2 })}
          />
        </label>
        <label>
          光标样式
          <select
            value={settings.cursorStyle}
            onChange={(event) => props.onChange({ cursorStyle: event.target.value as AppSettings['cursorStyle'] })}
          >
            <option value="block">方块</option>
            <option value="underline">下划线</option>
            <option value="bar">竖线</option>
          </select>
        </label>
        <label>
          应用主题
          <select
            value={settings.theme}
            onChange={(event) => props.onChange({ theme: event.target.value as AppSettings['theme'] })}
          >
            <option value="dark">深色</option>
            <option value="light">浅色</option>
          </select>
        </label>
        <div className="settings-wide ui-size">
          <div className="ui-size__head">
            <span id="ui-size-label">尺寸大小</span>
            <output className="ui-size__value" data-testid="ui-size-value" htmlFor="ui-size-range">
              {uiSizeLabel}
            </output>
          </div>
          <input
            id="ui-size-range"
            className="ui-size__range"
            type="range"
            min={0}
            max={UI_SIZE_OPTIONS.length - 1}
            step={1}
            value={uiSizeIndex}
            aria-labelledby="ui-size-label"
            aria-valuetext={uiSizeLabel}
            onChange={(event) => {
              const next = UI_SIZE_OPTIONS[Number(event.target.value)]
              if (next) props.onChange({ uiSize: next.value })
            }}
          />
          <div className="ui-size__scale" aria-hidden="true">
            {UI_SIZE_OPTIONS.map((option) => (
              <span key={option.value}>{option.label}</span>
            ))}
          </div>
        </div>
        <label>
          回滚行数上限
          <input
            type="number"
            min={1000}
            max={200000}
            value={settings.scrollback}
            onChange={(event) => props.onChange({ scrollback: Number(event.target.value) || 5000 })}
          />
        </label>
        <label>
          粘贴换行策略
          <select
            value={settings.pasteNewline}
            onChange={(event) =>
              props.onChange({ pasteNewline: event.target.value as AppSettings['pasteNewline'] })
            }
          >
            <option value="keep">保留</option>
            <option value="strip">去除末尾换行</option>
          </select>
        </label>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.followEnabled}
            onChange={(event) => props.onChange({ followEnabled: event.target.checked })}
          />
          文件面板跟随终端目录
        </label>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.watermarkEnabled}
            onChange={(event) => props.onChange({ watermarkEnabled: event.target.checked })}
          />
          显示终端水印
        </label>
      </div>
    </section>
  )

  const localSection = (
    <section className="settings-section" aria-label="本地终端">
      <h3>本地终端</h3>
      <div className="settings-grid">
        <label className="settings-wide">
          本地 shell 路径（留空自动探测 pwsh → powershell → cmd）
          <input
            aria-label="本地 shell 路径"
            value={settings.localShell}
            placeholder="C:\Program Files\PowerShell\7\pwsh.exe"
            onChange={(event) => props.onChange({ localShell: event.target.value })}
          />
        </label>
        <label className="settings-wide">
          本地 shell 参数（空格分隔，支持双引号）
          <input
            aria-label="本地 shell 参数"
            value={settings.localShellArgs}
            placeholder="-NoLogo"
            onChange={(event) => props.onChange({ localShellArgs: event.target.value })}
          />
        </label>
      </div>
    </section>
  )

  const initSection = (
    <section className="settings-section" aria-label="每主机初始化命令">
      <h3>每主机初始化命令（下次连接生效）</h3>
      <div className="settings-row">
        <select
          value={initHostId}
          onChange={(event) => {
            setInitHostId(event.target.value)
            setInitDraft(settings.initCommands[event.target.value] ?? '')
          }}
          aria-label="初始化命令主机"
        >
          {props.hosts.map((host) => (
            <option key={host.id} value={host.id}>
              {host.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            setInitDraft(OSC7_TEMPLATE)
          }}
        >
          填入 OSC 7 钩子模板
        </button>
        <button
          type="button"
          onClick={() => {
            setInitDraft(OSC7_TEMPLATE)
            void api.clipboard.write(OSC7_TEMPLATE)
            setCopied(true)
          }}
        >
          复制模板
        </button>
        {copied && <span className="dialog__hint">已复制</span>}
      </div>
      <textarea
        aria-label="初始化命令"
        rows={2}
        value={initDraft}
        onChange={(event) => setInitDraft(event.target.value)}
        onBlur={saveInitCommand}
        placeholder={OSC7_TEMPLATE}
      />
    </section>
  )

  const updateAction = updateActionVisibility(props.updateState)
  const updateCheckError =
    props.updateState.phase === 'available' || props.updateState.phase === 'ready'
      ? props.updateState.checkError
      : undefined

  const aboutSection = (
    <section className="settings-section" aria-label="关于CmdPower">
      <h3>关于CmdPower</h3>
      <dl className="about-info">
        <div className="about-info__row">
          <dt>应用名称</dt>
          <dd data-testid="about-app-name">{appInfo?.name ?? '—'}</dd>
        </div>
        <div className="about-info__row">
          <dt>当前版本</dt>
          <dd data-testid="about-version">{appInfo?.version ?? '—'}</dd>
        </div>
        <div
          className={`about-info__row${props.updateState.phase === 'error' ? ' about-info__row--error' : ''}`}
          data-phase={props.updateState.phase}
        >
          <dt>更新状态</dt>
          <dd data-testid="about-update-status" aria-live="polite">
            {updateStatusText(props.updateState)}
          </dd>
        </div>
        {updateCheckError && (
          <div className="about-info__row about-info__row--error" data-testid="about-update-check-error">
            <dt>后台检查</dt>
            <dd aria-live="polite">检查更新失败：{updateErrorText(updateCheckError)}</dd>
          </div>
        )}
      </dl>
      {props.updateState.phase === 'downloading' && (
        <div className="about-update-progress">
          <progress
            className="update-progress"
            aria-label="更新下载进度"
            max={100}
            value={props.updateState.percent}
          >
            {props.updateState.percent}%
          </progress>
        </div>
      )}
      <div className="settings-grid">
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.autoUpdate}
            onChange={(event) => props.onChange({ autoUpdate: event.target.checked })}
          />
          自动更新
        </label>
      </div>
      <div className="settings-row about-update-actions">
        <button type="button" onClick={props.onCheckUpdate} disabled={updateAction.busy}>
          检查更新
        </button>
        {updateAction.confirm && (
          <button type="button" className="primary" onClick={props.onConfirmUpdate}>
            {confirmUpdateLabel(settings.autoUpdate)}
          </button>
        )}
        {updateAction.cancelCountdown && (
          <button type="button" className="primary" onClick={props.onCancelCountdown}>
            取消
          </button>
        )}
        {updateAction.installReady && (
          <button type="button" className="primary" onClick={props.onInstallReady}>
            重启并安装
          </button>
        )}
        {updateAction.retry && (
          <button type="button" className="primary" onClick={props.onRetryUpdate}>
            重试
          </button>
        )}
      </div>
    </section>
  )

  return (
    <DialogShell
      title="设置"
      className="dialog--settings"
      bodyClassName="dialog__body--nav"
      onClose={requestClose}
      headerActions={
        <button type="button" onClick={openKnownHosts}>
          已知主机
        </button>
      }
    >
      <div className="settings-layout">
        <div className="settings-nav" role="tablist" aria-label="设置分类" aria-orientation="vertical">
          {SETTINGS_CATEGORIES.map((item, index) => (
            <button
              key={item.id}
              ref={(element) => {
                tabRefs.current[item.id] = element
              }}
              type="button"
              role="tab"
              id={`settings-tab-${item.id}`}
              className="settings-nav__item"
              aria-selected={category === item.id}
              aria-controls={`settings-panel-${item.id}`}
              tabIndex={category === item.id ? 0 : -1}
              onClick={() => selectCategory(item.id)}
              onKeyDown={(event) => onCategoryKeyDown(event, index)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          key={category}
          className="settings-panel"
          role="tabpanel"
          id={`settings-panel-${category}`}
          aria-labelledby={`settings-tab-${category}`}
        >
          {category === 'hints' && hintsSection}
          {category === 'appearance' && appearanceSection}
          {category === 'local' && localSection}
          {category === 'init' && initSection}
          {category === 'about' && aboutSection}
        </div>
      </div>
    </DialogShell>
  )
}
