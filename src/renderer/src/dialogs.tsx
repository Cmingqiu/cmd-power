import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { AddHostInput, HostKeyPromptPayload, HostSummary } from '../../shared/ipc'
import { describeFailure } from './error-text'

export function HostsDialog(props: {
  hosts: HostSummary[]
  onAdd: (input: AddHostInput) => Promise<void>
  onRemove: (hostId: string) => Promise<void>
  onRename: (hostId: string, name: string) => Promise<void>
  onConnect: (host: HostSummary, group: string) => void
  onLocal: (group: string) => void
  onKnownHosts: () => void
  onClose: () => void
}) {
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [username, setUsername] = useState('')
  const [authKind, setAuthKind] = useState<'password' | 'privateKey'>('password')
  const [password, setPassword] = useState('')
  const [privateKeyPath, setPrivateKeyPath] = useState('')
  const [remember, setRemember] = useState(true)
  /** 新建会话的分组：留空按自动规则（本地 → Local，SSH → SSH）；不预填旧分组。 */
  const [group, setGroup] = useState('')
  const [busy, setBusy] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renamingValue, setRenamingValue] = useState('')
  /** 弹窗是全屏遮罩，全局错误条被它盖住；失败原因必须在弹窗内就地显示。 */
  const [failure, setFailure] = useState<string | null>(null)

  /** 删除/重命名同样只在弹窗里发生，失败也要落在弹窗内。 */
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setFailure(null)
    try {
      await action()
      return true
    } catch (caught) {
      setFailure(describeFailure(caught))
      return false
    }
  }

  const submit = async (): Promise<void> => {
    if (!host.trim() || !username.trim()) {
      setFailure('请填写地址和用户')
      return
    }
    if (authKind === 'privateKey' && !privateKeyPath.trim()) {
      setFailure('请填写私钥路径')
      return
    }
    setFailure(null)
    setBusy(true)
    try {
      const auth: AddHostInput['auth'] =
        authKind === 'password'
          ? { kind: 'password', password, remember }
          : { kind: 'privateKey', privateKeyPath, remember }
      await props.onAdd({
        name: name.trim() || host.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim(),
        auth,
      })
      setHost('')
      setUsername('')
      setPassword('')
      setPrivateKeyPath('')
    } catch (caught) {
      setFailure(describeFailure(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dialog-backdrop" role="dialog" aria-label="主机管理">
      <div className="dialog">
        <header className="dialog__header">
          <h2>主机</h2>
          <div className="dialog__actions">
            <button type="button" onClick={() => props.onLocal(group)}>
              本地终端
            </button>
            <button type="button" onClick={props.onKnownHosts}>
              已知主机
            </button>
            <button type="button" onClick={props.onClose}>
              关闭
            </button>
          </div>
        </header>

        <div className="host-form__row">
          <label className="host-form__grow">
            分组
            <input
              value={group}
              onChange={(event) => setGroup(event.target.value)}
              placeholder="留空自动归组：本地终端 → Local，SSH → SSH"
            />
          </label>
        </div>

        <ul className="host-list">
          {props.hosts.length === 0 && <li className="host-list__empty">还没有主机，先在下面添加一台。</li>}
          {props.hosts.map((item) => (
            <li key={item.id} className="host-list__item">
              {renamingId === item.id ? (
                <form
                  className="host-list__rename"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void run(() => props.onRename(item.id, renamingValue)).then((saved) => {
                      if (saved) setRenamingId(null)
                    })
                  }}
                >
                  <input
                    autoFocus
                    value={renamingValue}
                    onChange={(event) => setRenamingValue(event.target.value)}
                    aria-label="显示名"
                  />
                  <button type="submit">保存</button>
                </form>
              ) : (
                <button type="button" className="host-list__connect" onClick={() => props.onConnect(item, group)}>
                  <strong>{item.name}</strong>
                  <span>
                    {item.username}@{item.host}:{item.port} · {item.authKind}
                    {item.hasStoredSecret ? ' · 已保存凭据' : ''}
                    {item.source === 'ssh-config' ? ' · 来自 ~/.ssh/config' : ''}
                  </span>
                </button>
              )}
              {item.source === 'ssh-config' ? (
                <button
                  type="button"
                  className="host-list__remove"
                  onClick={() => {
                    setRenamingId(item.id)
                    setRenamingValue(item.name)
                  }}
                >
                  重命名
                </button>
              ) : (
                <button type="button" className="host-list__remove" onClick={() => void run(() => props.onRemove(item.id))}>
                  删除
                </button>
              )}
            </li>
          ))}
        </ul>

        <form
          className="host-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          // 开始改动输入就收起上一条提示，避免提示和当前输入对不上。
          onInput={() => setFailure(null)}
        >
          <div className="host-form__row">
            <label>
              名称
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="可留空" />
            </label>
            <label>
              地址
              <input value={host} onChange={(event) => setHost(event.target.value)} placeholder="127.0.0.1" />
            </label>
            <label>
              端口
              <input value={port} onChange={(event) => setPort(event.target.value)} inputMode="numeric" />
            </label>
            <label>
              用户
              <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="root" />
            </label>
          </div>

          <div className="host-form__row">
            <label>
              认证
              <select value={authKind} onChange={(event) => setAuthKind(event.target.value as 'password' | 'privateKey')}>
                <option value="password">密码</option>
                <option value="privateKey">私钥</option>
              </select>
            </label>
            {authKind === 'password' ? (
              <label className="host-form__grow">
                密码
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="不填则连接时再输入"
                />
              </label>
            ) : (
              <label className="host-form__grow">
                私钥路径
                <input
                  value={privateKeyPath}
                  onChange={(event) => setPrivateKeyPath(event.target.value)}
                  placeholder="C:\Users\you\.ssh\id_rsa"
                />
              </label>
            )}
            <label className="host-form__checkbox">
              <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
              记住凭据（系统密钥库）
            </label>
          </div>

          {failure && (
            <div className="host-form__error" role="alert">
              {failure}
            </div>
          )}

          <div className="dialog__actions">
            <button type="submit" disabled={busy}>
              {busy ? '保存中…' : '添加主机'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function HostKeyDialog(props: {
  prompt: HostKeyPromptPayload
  onAnswer: (accepted: boolean) => void
}) {
  return (
    <div className="dialog-backdrop" role="dialog" aria-label="确认服务器指纹">
      <div className="dialog dialog--narrow">
        <h2>未知服务器</h2>
        <p>
          首次连接 <code>{props.prompt.pattern}</code>，请核对指纹：
        </p>
        <p className="fingerprint">
          {props.prompt.keyType} {props.prompt.fingerprint}
        </p>
        <p className="dialog__hint">确认后会写入 known_hosts；指纹变化将被直接阻断。</p>
        <div className="dialog__actions">
          <button type="button" onClick={() => props.onAnswer(false)}>
            取消
          </button>
          <button type="button" className="primary" onClick={() => props.onAnswer(true)}>
            信任并继续
          </button>
        </div>
      </div>
    </div>
  )
}

export function PasswordDialog(props: {
  hostName: string
  onSubmit: (password: string) => void
  onCancel: () => void
}) {
  const [password, setPassword] = useState('')
  return (
    <div className="dialog-backdrop" role="dialog" aria-label="输入密码">
      <div className="dialog dialog--narrow">
        <h2>需要凭据</h2>
        <p>
          <strong>{props.hostName}</strong> 没有保存密码，请输入本次连接使用的密码。
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            props.onSubmit(password)
          }}
        >
          <label className="host-form__grow">
            密码
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <div className="dialog__actions">
            <button type="button" onClick={props.onCancel}>
              取消
            </button>
            <button type="submit" className="primary">
              连接
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function PromptDialog(props: {
  title: string
  label: string
  initialValue?: string
  confirmText: string
  onSubmit: (value: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(props.initialValue ?? '')
  // 模态层挂到 body：调用方可能位于带 backdrop-filter/transform 的容器内，
  // 那会为 position: fixed 后代创建包含块和层叠上下文，把弹框裁进容器并压到其它区域之下。
  return createPortal(
    <div className="dialog-backdrop" role="dialog" aria-label={props.title}>
      <div className="dialog dialog--narrow">
        <h2>{props.title}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            props.onSubmit(value)
          }}
        >
          <label className="host-form__grow">
            {props.label}
            <input autoFocus value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
          <div className="dialog__actions">
            <button type="button" onClick={props.onCancel}>
              取消
            </button>
            <button type="submit" className="primary">
              {props.confirmText}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}

export function ConfirmDialog(props: {
  title: string
  message: string
  confirmText: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="dialog-backdrop" role="dialog" aria-label={props.title}>
      <div className="dialog dialog--narrow">
        <h2>{props.title}</h2>
        <p>{props.message}</p>
        <div className="dialog__actions">
          <button type="button" onClick={props.onCancel}>
            取消
          </button>
          <button type="button" className="primary" onClick={props.onConfirm}>
            {props.confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ConflictDialog(props: {
  names: string[]
  onChoose: (choice: 'overwrite' | 'skip' | 'rename') => void
  onCancel: () => void
}) {
  return (
    <div className="dialog-backdrop" role="dialog" aria-label="同名文件">
      <div className="dialog dialog--narrow">
        <h2>目标目录已有同名文件</h2>
        <p className="dialog__hint">{props.names.join('、')}</p>
        <div className="dialog__actions">
          <button type="button" onClick={props.onCancel}>
            取消
          </button>
          <button type="button" onClick={() => props.onChoose('skip')}>
            跳过
          </button>
          <button type="button" onClick={() => props.onChoose('rename')}>
            重命名
          </button>
          <button type="button" className="primary" onClick={() => props.onChoose('overwrite')}>
            覆盖
          </button>
        </div>
      </div>
    </div>
  )
}
