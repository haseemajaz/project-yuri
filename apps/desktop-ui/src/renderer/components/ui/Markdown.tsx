import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { decodeWikiHref, isSafeExternalHref, wikilinksToMarkdown } from '../../lib/wikilinks'

/**
 * Rendered markdown for her notes and pushed modals. Raw HTML is never rendered
 * (react-markdown's default) — notes can come from model output or a user's vault.
 * [[wikilinks]] become in-app links handed to onWikilink; only web/mail links become
 * real links, everything else renders as its text.
 */
export default function Markdown({ source, onWikilink }: { source: string; onWikilink?: (target: string) => void }) {
  return (
    <div className="md selectable">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (url.startsWith('yuri-node:') ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith('yuri-node:')) {
              const target = decodeWikiHref(href)
              return <button type="button" className="md-wikilink" onClick={() => onWikilink?.(target)}>{children}</button>
            }
            if (!isSafeExternalHref(href)) return <span>{children}</span>
            return <a href={href} target="_blank" rel="noreferrer">{children}</a>
          },
        }}
      >
        {wikilinksToMarkdown(source)}
      </ReactMarkdown>
    </div>
  )
}
