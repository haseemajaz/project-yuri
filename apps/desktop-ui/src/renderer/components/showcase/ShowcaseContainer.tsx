import { useEffect } from 'react'
import { useShowcaseStore } from '../../stores/showcase'
import ShowcaseToolbar from './ShowcaseToolbar'
import PdfViewer from './PdfViewer'
import ImageViewer from './ImageViewer'
import DataViewer from './DataViewer'
import CodeTextViewer from './CodeTextViewer'
import { Icon } from '../ui'

export default function ShowcaseContainer() {
  const isOpen = useShowcaseStore((s) => s.isOpen)
  const title = useShowcaseStore((s) => s.title)
  const content = useShowcaseStore((s) => s.content)
  const type = useShowcaseStore((s) => s.type)
  const displayMode = useShowcaseStore((s) => s.displayMode)
  const sourcePath = useShowcaseStore((s) => s.sourcePath)
  const fileError = useShowcaseStore((s) => s.fileError)
  const isLoading = useShowcaseStore((s) => s.isLoading)

  const close = useShowcaseStore((s) => s.closeShowcase)
  const restore = useShowcaseStore((s) => s.restore)
  const dock = useShowcaseStore((s) => s.dock)

  // Escape key closes modal mode
  useEffect(() => {
    if (!isOpen || displayMode !== 'modal') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, displayMode, close])

  if (!isOpen) return null

  // 1. Minimized Mode: Compact floating badge
  if (displayMode === 'minimized') {
    return (
      <div className="showcase-minimized-chip" role="status">
        <button
          type="button"
          className="minimized-body-btn"
          onClick={restore}
          title="Click to expand showcase"
        >
          <span className="minimized-icon">
            {type === 'pdf' ? '📄' : type === 'image' ? '🖼' : type === 'data' ? '▦' : '📝'}
          </span>
          <span className="minimized-title">{title || 'Showcase'}</span>
          <span className="minimized-restore-sym">↗</span>
        </button>
        <button
          type="button"
          className="minimized-close-btn"
          onClick={close}
          title="Close showcase"
          aria-label="Close"
        >
          ✕
        </button>
      </div>
    )
  }

  // Viewer Content Router
  const renderViewerContent = () => {
    if (isLoading) {
      return (
        <div className="showcase-loading-state">
          <div className="showcase-spinner" />
          <p>Loading {sourcePath || 'content'}…</p>
        </div>
      )
    }

    if (fileError) {
      return (
        <div className="showcase-error-state">
          <p>Unable to load file: {fileError}</p>
          {sourcePath && (
            <button
              type="button"
              className="actionbtn secondary"
              onClick={() => {
                const yuriApi = (window as any)?.yuri
                if (yuriApi?.openPath) void yuriApi.openPath(sourcePath)
              }}
            >
              Open in default app
            </button>
          )}
        </div>
      )
    }

    switch (type) {
      case 'pdf':
        return <PdfViewer source={content} title={title} sourcePath={sourcePath} />
      case 'image':
        return <ImageViewer source={content} title={title} sourcePath={sourcePath} />
      case 'data':
        return <DataViewer content={content} sourcePath={sourcePath} />
      case 'markdown':
      case 'code':
      case 'text':
      default:
        return <CodeTextViewer content={content} type={type} sourcePath={sourcePath} />
    }
  }

  // 2. Docked Mode: Sits in stage beside Yuri
  if (displayMode === 'docked') {
    return (
      <div className="showcase-docked-panel" role="region" aria-label={title || 'Showcase'}>
        <ShowcaseToolbar title={title} displayMode="docked" onClose={close} />
        <div className="showcase-panel-body scrollarea">
          {renderViewerContent()}
        </div>
      </div>
    )
  }

  // 3. Modal Mode: Centered scrim dialog
  return (
    <div
      className="scrim showcase-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Showcase'}
    >
      <div className="showcase-modal" data-type={type}>
        <ShowcaseToolbar title={title} displayMode="modal" onClose={close} />
        <div className="showcase-modal-body">
          {renderViewerContent()}
        </div>
      </div>
    </div>
  )
}
