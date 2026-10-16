/** Same rule as the daemon's normalizeLinkTarget (vault/note-format.ts). */
export function normalizeWikiTarget(raw: string): string {
  return raw.split('|')[0].split('#')[0].split('^')[0].trim().replace(/\.md$/i, '').toLowerCase()
}

/** Obsidian [[wikilinks]] → markdown links with a yuri-node: href, so the Markdown
 *  component can route a click to the graph. Code spans and fences are left alone. */
export function wikilinksToMarkdown(md: string): string {
  return md
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/!?\[\[([^\]\n]+)\]\]/g, (_m, inner: string) => {
      const label = (inner.split('|')[1] ?? inner.split('|')[0].split('#')[0]).trim()
      return `[${label}](yuri-node:${encodeURIComponent(normalizeWikiTarget(inner))})`
    })))
    .join('')
}

/** Target of a yuri-node: href. Vault/model markdown is untrusted, so a malformed
 *  escape must fall back to the raw text rather than throw inside render. */
export function decodeWikiHref(href: string): string {
  const raw = href.slice('yuri-node:'.length)
  try { return decodeURIComponent(raw) } catch { return raw }
}

/** Hrefs Markdown may render as a real <a>: web and mail only. Anything else — a
 *  relative or absolute path, file:, a custom scheme — would resolve against the
 *  packaged app's file:// page and could open local files or apps. */
export function isSafeExternalHref(href: string | undefined): boolean {
  return !!href && /^(https?:\/\/|mailto:)/i.test(href.trim())
}
