import { useState, useMemo } from 'react'
import { isLikelyUrl } from '../../lib/showcase/classifier'
import { Icon } from '../ui'

interface PdfViewerProps {
  source: string
  title: string
  sourcePath?: string | null
}

export default function PdfViewer({ source, title, sourcePath }: PdfViewerProps) {
  const [loadError, setLoadError] = useState<string | null>(null)

  const resolvedUrl = useMemo(() => {
    if (isLikelyUrl(source)) return source
    const yuriApi = (window as any)?.yuri
    if (yuriApi?.toYuriFileUrl) {
      return yuriApi.toYuriFileUrl(source)
    }
    const clean = source.startsWith('/') ? source : `/${source}`
    return `yuri-file://${encodeURI(clean)}`
  }, [source])

  const handleOpenExternal = async () => {
    const targetPath = sourcePath || source
    const yuriApi = (window as any)?.yuri
    if (yuriApi?.openPath) {
      await yuriApi.openPath(targetPath)
    }
  }

  return (
    <div className="showcase-pdf-viewer">
      <div className="showcase-media-subbar">
        <div className="showcase-subbar-info">
          <span className="showcase-badge">PDF Document</span>
          {sourcePath && <span className="showcase-path-label" title={sourcePath}>{sourcePath}</span>}
        </div>
        <div className="showcase-subbar-actions">
          <button
            type="button"
            className="actionbtn secondary small"
            onClick={handleOpenExternal}
            title="Open in macOS Preview or default PDF reader"
          >
            <Icon name="external" size={13} />
            <span>Open in Preview</span>
          </button>
        </div>
      </div>

      <div className="showcase-pdf-body">
        {loadError ? (
          <div className="showcase-error-state">
            <p>Could not render PDF preview inline.</p>
            <button type="button" className="actionbtn primary" onClick={handleOpenExternal}>
              Open in Preview
            </button>
          </div>
        ) : (
          <iframe
            src={resolvedUrl}
            title={title || 'PDF Document'}
            className="showcase-pdf-frame"
            onError={() => setLoadError('Failed to load PDF')}
          />
        )}
      </div>
    </div>
  )
}
