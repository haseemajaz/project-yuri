// What a window title says about the document in front of the user — the free
// signal that replaces a model's "what is on screen" line for most apps. Pure:
// the poller supplies the app, the title and (for a browser) the front tab's URL.

/** Browsers whose front-tab URL the focus poll asks for by AppleScript. Only these: asking
 *  any other app for anything would raise an Automation prompt for it. */
const BROWSERS = new Set(['Safari', 'Google Chrome', 'Arc']);

/** Enough to name a file or a page; a title is not a transcript. */
const DOC_CAP = 120;

/** Title separators editors and browsers use between the document and the rest. */
const SEPARATOR = /\s[—–-]\s/;

export interface FocusDetail {
  /** The document / page name read from the title. */
  doc?: string;
  /** The front tab's URL without query or fragment (they carry tokens and search text). */
  url?: string;
}

export function isBrowser(app: string): boolean {
  return BROWSERS.has(app);
}

/** The leading title segment, which is the document in every editor/browser convention seen so far
 *  ("main.swift — yuri", "server.ts - proj - Visual Studio Code", "PR #12 · GitHub - Google Chrome"). */
function leadingSegment(title: string): string {
  const [first] = title.split(SEPARATOR);
  return (first ?? '').trim();
}

function stripUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return undefined;
  }
}

export function focusDetail(app: string, title: string, url?: string): FocusDetail | undefined {
  const trimmed = title.trim();
  const doc = trimmed && trimmed !== app ? leadingSegment(trimmed) : '';
  const out: FocusDetail = {};
  if (doc) out.doc = doc.length > DOC_CAP ? `${doc.slice(0, DOC_CAP)}…` : doc;
  const clean = url ? stripUrl(url) : undefined;
  if (clean) out.url = clean;
  return out.doc || out.url ? out : undefined;
}
