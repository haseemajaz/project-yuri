import { useState, useMemo } from 'react'
import Markdown from '../ui/Markdown'
import { Icon } from '../ui'

interface CodeTextViewerProps {
  content: string
  type: 'markdown' | 'code' | 'text'
  sourcePath?: string | null
}

export default function CodeTextViewer({ content, type, sourcePath }: CodeTextViewerProps) {
  const [copied, setCopied] = useState<boolean>(false)

  const lines = useMemo(() => {
    return content.split(/\r?\n/)
  }, [content])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  return (
    <div className="showcase-code-text-viewer">
      <div className="showcase-media-subbar">
        <div className="showcase-subbar-info">
          <span className="showcase-badge">
            {type === 'markdown' ? 'Markdown' : type === 'code' ? 'Code' : 'Text'}
          </span>
          <span className="showcase-dim-badge">{lines.length} {lines.length === 1 ? 'line' : 'lines'}</span>
          <span className="showcase-dim-badge">{content.length} chars</span>
          {sourcePath && <span className="showcase-path-label" title={sourcePath}>{sourcePath}</span>}
        </div>
        <div className="showcase-subbar-actions">
          <button
            type="button"
            className="actionbtn secondary small"
            onClick={handleCopy}
            title="Copy to clipboard"
          >
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>

      <div className="showcase-text-body scrollarea selectable">
        {type === 'markdown' ? (
          <Markdown source={content} />
        ) : type === 'code' ? (
          <div className="showcase-code-lines">
            <pre className="code-content">
              {lines.map((line, i) => (
                <div key={i} className="code-line">
                  <span className="line-num">{i + 1}</span>
                  <span className="line-text">{line || ' '}</span>
                </div>
              ))}
            </pre>
          </div>
        ) : (
          <div className="showcase-plain-text" style={{ whiteSpace: 'pre-wrap' }}>
            {content}
          </div>
        )}
      </div>
    </div>
  )
}
