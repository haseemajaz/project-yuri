import { useState, useMemo, useRef, useCallback } from 'react'
import { isLikelyUrl } from '../../lib/showcase/classifier'
import { Icon } from '../ui'

interface ImageViewerProps {
  source: string
  title: string
  sourcePath?: string | null
}

export default function ImageViewer({ source, title, sourcePath }: ImageViewerProps) {
  const [scale, setScale] = useState<number>(1)
  const [position, setPosition] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState<boolean>(false)
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const resolvedUrl = useMemo(() => {
    if (isLikelyUrl(source) || source.startsWith('data:image/')) return source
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

  const handleZoomIn = () => setScale((s) => Math.min(s + 0.25, 4))
  const handleZoomOut = () => setScale((s) => Math.max(s - 0.25, 0.25))
  const handleResetZoom = () => {
    setScale(1)
    setPosition({ x: 0, y: 0 })
  }

  const onMouseDown = (e: React.MouseEvent) => {
    if (scale <= 1) return
    setIsDragging(true)
    setDragStart({ x: e.clientX - position.x, y: e.clientY - position.y })
  }

  const onMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return
    setPosition({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    })
  }

  const onMouseUp = () => setIsDragging(false)

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const delta = e.deltaY < 0 ? 0.15 : -0.15
      setScale((s) => Math.min(Math.max(s + delta, 0.25), 4))
    }
  }

  return (
    <div className="showcase-image-viewer" onWheel={handleWheel}>
      <div className="showcase-media-subbar">
        <div className="showcase-subbar-info">
          <span className="showcase-badge">Image</span>
          {dimensions && (
            <span className="showcase-dim-badge">{dimensions.width} × {dimensions.height}px</span>
          )}
          {sourcePath && <span className="showcase-path-label" title={sourcePath}>{sourcePath}</span>}
        </div>
        <div className="showcase-subbar-actions">
          <div className="showcase-zoom-group">
            <button
              type="button"
              className="iconbtn"
              onClick={handleZoomOut}
              title="Zoom out"
              disabled={scale <= 0.25}
            >
              <span className="btn-sym">−</span>
            </button>
            <span className="showcase-zoom-label" onClick={handleResetZoom} title="Click to reset">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              className="iconbtn"
              onClick={handleZoomIn}
              title="Zoom in"
              disabled={scale >= 4}
            >
              <span className="btn-sym">+</span>
            </button>
            <button
              type="button"
              className="actionbtn secondary small"
              onClick={handleResetZoom}
              title="Fit to view"
            >
              Reset
            </button>
          </div>

          <button
            type="button"
            className="actionbtn secondary small"
            onClick={handleOpenExternal}
            title="Open in macOS Preview"
          >
            <Icon name="external" size={13} />
            <span>Open</span>
          </button>
        </div>
      </div>

      <div
        className={`showcase-image-stage ${isDragging ? 'dragging' : ''}`}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        {loadError ? (
          <div className="showcase-error-state">
            <p>Failed to load image: {loadError}</p>
            <button type="button" className="actionbtn primary" onClick={handleOpenExternal}>
              Open in Preview
            </button>
          </div>
        ) : (
          <div
            className="showcase-image-wrapper"
            style={{
              transform: `translate(${position.x}px, ${position.y}px) scale(${scale})`,
              cursor: scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default',
            }}
          >
            <img
              src={resolvedUrl}
              alt={title || 'Image'}
              className="showcase-img"
              onLoad={(e) => {
                const img = e.currentTarget
                setDimensions({ width: img.naturalWidth, height: img.naturalHeight })
                setLoadError(null)
              }}
              onError={() => setLoadError('Image could not be rendered')}
              draggable={false}
            />
          </div>
        )}
      </div>
    </div>
  )
}
