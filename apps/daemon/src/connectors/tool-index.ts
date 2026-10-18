// Pure helpers behind ConnectorHub's merged tool index: which connector a tool belongs
// to, ranking for search, and turning an MCP result into bounded, secret-free text.

import { globMatch } from '@yuri/connectors';
import type { MCPToolResult } from '@yuri/mcp-client';

/** Words in a connector id that say nothing about which tools are its own. */
const GENERIC_WORDS = new Set(['google', 'mcp']);
/** Extra words that mark a tool as a connector's when its id alone does not. */
const ALIASES: Record<string, string[]> = { 'google-calendar': ['event'] };

function keywords(connectorId: string): string[] {
  return [...connectorId.split('-').filter((w) => !GENERIC_WORDS.has(w)), ...(ALIASES[connectorId] ?? [])];
}

/**
 * Which connector of a shared account owns a tool. Connectors on one account (Gmail and
 * Google Calendar on `google`) share one MCP server, so its tools are split by name:
 * the tool name is cut into words on `_`/`-`/`.`, and the first connector (catalogue
 * order) with a keyword among them wins — a keyword is a word of its id minus generic
 * ones (`google`), singular or plural, plus a small alias table (`event` → calendar).
 * So `search_gmail_messages` → gmail, `get_events` / `list_calendars` → google-calendar.
 * A tool that names none of them falls back to `fallback` (the account's first
 * connected connector).
 */
export function attributeTool(
  tool: string,
  accountConnectorIds: readonly string[],
  fallback: string | undefined,
  toolMatch?: (connectorId: string) => readonly string[] | undefined,
): string | undefined {
  // A manifest's own patterns win (catalogue order), so tools that never name their app
  // — `get_page`, `append_table_rows` — still reach the right connector.
  for (const id of accountConnectorIds) {
    if (toolMatch?.(id)?.some((g) => globMatch(g, tool))) return id;
  }
  const words = tool.toLowerCase().split(/[_\-.\s]+/).filter(Boolean);
  for (const id of accountConnectorIds) {
    const kws = keywords(id);
    if (words.some((w) => kws.some((k) => w === k || w === `${k}s`))) return id;
  }
  return fallback;
}

interface Searchable { tool: string; connectorId: string; description: string }

/**
 * Every query word found in the tool or connector name scores 3, one found only in the
 * description scores 1. Non-matches are dropped; ties keep their original order.
 */
export function rankTools<T extends Searchable>(tools: readonly T[], query: string, limit: number): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return tools.slice(0, limit);
  const scored = tools
    .map((t, i) => {
      const name = `${t.tool} ${t.connectorId}`.toLowerCase();
      const desc = t.description.toLowerCase();
      let score = 0;
      for (const term of terms) score += name.includes(term) ? 3 : desc.includes(term) ? 1 : 0;
      return { t, i, score };
    })
    .filter((x) => x.score > 0);
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, limit).map((x) => x.t);
}

export const RESULT_MAX_CHARS = 8000;
export const TRUNCATED_MARK = '…[truncated]';

/** The text parts of a tool result, joined (images and resources are skipped). */
export function resultText(r: MCPToolResult | undefined): string {
  const text = (r?.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n');
  return text || '(no text output)';
}

/** Caps text at RESULT_MAX_CHARS. Run it after scrub(), so a cut can never split a secret. */
export function truncateResult(text: string): string {
  return text.length > RESULT_MAX_CHARS ? text.slice(0, RESULT_MAX_CHARS) + TRUNCATED_MARK : text;
}

/** Replaces every occurrence of any known secret value. Short values are ignored (false hits). */
export function scrub(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join('[redacted]');
  }
  return out;
}
