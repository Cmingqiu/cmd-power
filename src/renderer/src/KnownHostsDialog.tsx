import { useCallback, useEffect, useState } from 'react'
import type { KnownHostDto } from '../../shared/ipc'
import { api } from './api'
import { ConfirmDialog } from './dialogs'
import { describeFailure } from './error-text'

/** 已知主机记录：只读展示主机标识、算法与 SHA256 指纹；删除需二次确认。 */
export default function KnownHostsDialog({ onClose }: { onClose: () => void }) {
  const [entries, setEntries] = useState<KnownHostDto[] | null>(null)
  const [pending, setPending] = useState<KnownHostDto | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      setEntries(await api.listKnownHosts())
    } catch (caught) {
      setError(describeFailure(caught))
    }
  }, [])

  // 放定时器里执行，避免在 effect 体内同步触发 setState。
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0)
    return () => clearTimeout(timer)
  }, [load])

  const remove = async (host: string): Promise<void> => {
    setError(null)
    try {
      await api.removeKnownHost(host)
      await load()
    } catch (caught) {
      setError(describeFailure(caught))
    }
  }

  return (
    <div className="dialog-backdrop" role="dialog" aria-label="已知主机">
      <div className="dialog">
        <header className="dialog__header">
          <h2>已知主机</h2>
          <button type="button" onClick={onClose}>
            关闭
          </button>
        </header>
        <p className="dialog__hint">
          连接时用这些记录核对服务器公钥。删除后该主机下次连接会重新要求确认指纹；公钥不一致时不会自动放行。
        </p>

        {error && <div className="file-panel__error">{error}</div>}
        {entries === null && <div className="host-list__empty">加载中…</div>}
        {entries?.length === 0 && (
          <div className="host-list__empty">还没有记录。首次连接并信任一台服务器后会写在这里。</div>
        )}
        {entries && entries.length > 0 && (
          <ul className="host-list">
            {entries.map((entry) => (
              <li key={entry.host} className="host-list__item">
                <div className="host-list__connect known-hosts__entry">
                  <strong>{entry.host}</strong>
                  <span>{entry.keyType}</span>
                  <span className="known-hosts__fingerprint">{entry.fingerprint}</span>
                </div>
                <button type="button" className="host-list__remove" onClick={() => setPending(entry)}>
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}

        {pending && (
          <ConfirmDialog
            title="删除已知主机"
            message={`将删除 ${pending.host} 的公钥记录（${pending.fingerprint}）。下次连接这台主机会重新要求确认指纹。`}
            confirmText="删除"
            onCancel={() => setPending(null)}
            onConfirm={() => {
              const target = pending
              setPending(null)
              void remove(target.host)
            }}
          />
        )}
      </div>
    </div>
  )
}
