import { useEffect, useRef, useState } from 'react'
import type { FileDocumentDto } from '../../../shared/ipc'
import DialogShell from '../DialogShell'
import { describeFailure } from '../error-text'
import type { FileSource, TreeEntry } from './source'

type Props = {
  file: TreeEntry
  /** 读取与保存都锁定在打开时的面板数据源，重连后的新会话不能接收这份草稿。 */
  source: FileSource | undefined
  onClose: () => void
  onSaved?: () => void
  /** 草稿是否偏离已保存内容；App 用它汇总全局未保存草稿数量。 */
  onDirtyChange?: (dirty: boolean) => void
}

type DiscardAction = 'close' | 'preview'

/** 文件弹框：默认只读预览；可编辑文本通过显式动作进入编辑，草稿只存在组件内存。 */
export default function FileDialog({ file, source, onClose, onSaved, onDirtyChange }: Props) {
  const sourceRef = useRef(source)
  const [doc, setDoc] = useState<FileDocumentDto>()
  const [loadError, setLoadError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [imageUrl, setImageUrl] = useState<string>()
  const [failedImageUrl, setFailedImageUrl] = useState<string>()
  const [mode, setMode] = useState<'preview' | 'edit'>('preview')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [savedNotice, setSavedNotice] = useState(false)
  const [discardAction, setDiscardAction] = useState<DiscardAction | null>(null)

  useEffect(() => {
    let active = true
    void Promise.resolve()
      .then(async () => {
        const current = sourceRef.current
        if (!current) throw new Error('当前连接不可用，无法读取文件')
        return await current.readDocument(file.path)
      })
      .then((result) => {
        if (!active) return
        setImageUrl(
          result.kind === 'image' ? URL.createObjectURL(new Blob([result.data], { type: result.mime })) : undefined,
        )
        setDoc(result)
        setDraft(result.kind === 'text' ? result.text : '')
      })
      .catch((caught: unknown) => {
        if (active) setLoadError(describeFailure(caught))
      })
    return () => {
      active = false
    }
  }, [file.path, attempt])

  useEffect(() => () => {
    if (imageUrl) URL.revokeObjectURL(imageUrl)
  }, [imageUrl])

  const dirty = doc?.kind === 'text' && draft !== doc.text
  const onDirtyChangeRef = useRef(onDirtyChange)

  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])

  useEffect(() => {
    onDirtyChangeRef.current?.(dirty)
    return () => {
      onDirtyChangeRef.current?.(false)
    }
  }, [dirty])

  const retry = (): void => {
    setDoc(undefined)
    setLoadError(undefined)
    setMode('preview')
    setDraft('')
    setSaveError(undefined)
    setSavedNotice(false)
    setAttempt((value) => value + 1)
  }

  const requestClose = (): void => {
    if (saving) return
    if (dirty) setDiscardAction('close')
    else onClose()
  }

  const startEdit = (): void => {
    if (doc?.kind !== 'text' || saving) return
    setDraft(doc.text)
    setSaveError(undefined)
    setSavedNotice(false)
    setMode('edit')
  }

  const requestPreview = (): void => {
    if (saving) return
    if (dirty) setDiscardAction('preview')
    else {
      setSaveError(undefined)
      setMode('preview')
    }
  }

  const discard = (): void => {
    const action = discardAction
    setDiscardAction(null)
    if (action === 'close') {
      onClose()
      return
    }
    if (doc?.kind === 'text') setDraft(doc.text)
    setSaveError(undefined)
    setSavedNotice(false)
    setMode('preview')
  }

  const save = async (): Promise<void> => {
    if (doc?.kind !== 'text' || !dirty || saving) return
    const current = sourceRef.current
    if (!current) {
      setSaveError('当前连接不可用，修改尚未保存')
      return
    }
    setSaving(true)
    setSaveError(undefined)
    try {
      await current.saveText(file.path, draft, doc.format)
      setDoc({ kind: 'text', text: draft, format: doc.format })
      setMode('preview')
      setSavedNotice(true)
      onSaved?.()
    } catch (caught) {
      setSaveError(describeFailure(caught))
    } finally {
      setSaving(false)
    }
  }

  let footerActions: React.ReactNode
  if (loadError) {
    footerActions = (
      <>
        <button type="button" aria-label="关闭文件" onClick={onClose}>
          关闭
        </button>
        <button type="button" className="primary" onClick={retry}>
          重试
        </button>
      </>
    )
  } else if (doc?.kind === 'text' && mode === 'edit') {
    footerActions = (
      <>
        <button type="button" onClick={requestPreview} disabled={saving}>
          返回预览
        </button>
        <button type="button" className="primary" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? '保存中…' : '保存'}
        </button>
      </>
    )
  } else if (doc?.kind === 'text') {
    footerActions = (
      <>
        <button type="button" aria-label="关闭文件" onClick={requestClose}>
          关闭
        </button>
        <button type="button" className="primary" onClick={startEdit}>
          编辑
        </button>
      </>
    )
  } else {
    footerActions = (
      <>
        <button type="button" aria-label="关闭文件" onClick={requestClose}>
          关闭
        </button>
      </>
    )
  }

  return (
    <>
      <DialogShell
        title={file.name}
        className="dialog--file"
        closeDisabled={saving}
        onClose={requestClose}
        footer={<div className="dialog__actions">{footerActions}</div>}
      >
        <div className="file-dialog">
          <div className="file-dialog__path" title={file.path}>
            {file.path}
          </div>
          {savedNotice && (
            <div className="file-dialog__notice" role="status">
              已保存
            </div>
          )}
          {saveError && (
            <div className="file-dialog__alert" role="alert">
              保存失败：{saveError}
            </div>
          )}
          {!doc && !loadError && (
            <div className="file-dialog__state" role="status">
              正在读取…
            </div>
          )}
          {loadError && (
            <div className="file-dialog__state file-dialog__error" role="alert">
              无法打开文件：{loadError}
            </div>
          )}
          {doc?.kind === 'text' &&
            mode === 'preview' &&
            (doc.text === '' ? (
              <div className="file-dialog__state">文件为空</div>
            ) : (
              <pre className="file-dialog__preview" tabIndex={0}>
                {doc.text}
              </pre>
            ))}
          {doc?.kind === 'text' && mode === 'edit' && (
            <textarea
              className="file-dialog__editor"
              aria-label="文件内容"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setSaveError(undefined)
              }}
              readOnly={saving}
              spellCheck={false}
              autoFocus
            />
          )}
          {doc?.kind === 'image' &&
            (imageUrl && failedImageUrl === imageUrl ? (
              <div className="file-dialog__state file-dialog__error" role="alert">
                图片无法显示，文件可能已损坏
              </div>
            ) : (
              imageUrl && (
                <div className="file-dialog__image-wrap">
                  <img
                    className="file-dialog__image"
                    src={imageUrl}
                    alt={file.name}
                    onError={() => setFailedImageUrl(imageUrl)}
                  />
                </div>
              )
            ))}
        </div>
      </DialogShell>
      {discardAction && (
        <DialogShell
          title="放弃未保存的修改？"
          narrow
          onClose={() => setDiscardAction(null)}
          footer={
            <div className="dialog__actions">
              <button type="button" onClick={() => setDiscardAction(null)}>
                继续编辑
              </button>
              <button type="button" className="primary" onClick={discard}>
                放弃修改
              </button>
            </div>
          }
        >
          <p>
            {discardAction === 'close'
              ? `关闭后，对 ${file.name} 的修改将丢失。`
              : `返回预览后，对 ${file.name} 的修改将丢失。`}
          </p>
        </DialogShell>
      )}
    </>
  )
}
