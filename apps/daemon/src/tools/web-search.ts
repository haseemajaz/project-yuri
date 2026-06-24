import { PermissionTier } from '@yuri/shared-types';
import type { ToolRegistration, ToolResult } from '@yuri/tool-system';

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  position: number;
}

async function searchDuckDuckGo(query: string, maxResults: number): Promise<SearchResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (!response.ok) throw new Error(`DuckDuckGo returned ${response.status}`);

  const html = await response.text();
  const results: SearchResult[] = [];
  let pos = 0;

  const resultRegex = /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*href="[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  let match;

  while ((match = resultRegex.exec(html)) !== null && results.length < maxResults) {
    const rawUrl = match[1].replace(/\/\/duckduckgo\.com\/l\/\?uddg=/, '').replace(/&rut=.*$/, '');
    const cleanUrl = decodeURIComponent(rawUrl);
    const title = match[2].replace(/<[^>]*>/g, '').trim();
    const snippet = match[3].replace(/<[^>]*>/g, '').trim();
    if (title && cleanUrl && !cleanUrl.startsWith('javascript:')) {
      results.push({ title, url: cleanUrl, snippet, position: ++pos });
    }
  }

  if (results.length === 0) {
    return searchDuckDuckGoFallback(html, query, maxResults);
  }

  return results.slice(0, maxResults);
}

function searchDuckDuckGoFallback(html: string, _query: string, maxResults: number): SearchResult[] {
  const results: SearchResult[] = [];
  let pos = 0;

  const linkRegex = /<a[^>]*rel="nofollow"[^>]*class="[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = linkRegex.exec(html)) !== null && results.length < maxResults) {
    const url = match[1];
    const title = match[2].replace(/<[^>]*>/g, '').trim();
    if (title && url && !url.startsWith('javascript:') && !url.includes('duckduckgo.com')) {
      results.push({ title, url, snippet: '', position: ++pos });
    }
  }

  return results.slice(0, maxResults);
}

function formatResults(results: SearchResult[], query: string): string {
  if (results.length === 0) {
    return `No results found for: "${query}"`;
  }

  const lines: string[] = [`Web search results for "${query}":\n`];
  for (const r of results) {
    lines.push(`${r.position}. ${r.title}`);
    lines.push(`   ${r.snippet || '(No description available)'}`);
    lines.push(`   Source: ${r.url}`);
    lines.push('');
  }
  lines.push(`Found ${results.length} result(s).`);
  return lines.join('\n');
}

export const webSearchTool: ToolRegistration = {
  name: 'web_search',
  description: 'Search the web using built-in search engine (DuckDuckGo). Returns real-time search results with titles, URLs, and snippets. Use this to look up information, news, documentation, or any online content.',
  parameters: {
    query: { type: 'string', description: 'Search query string', required: true },
    maxResults: { type: 'number', description: 'Maximum number of results to return (default: 5, max: 15)', required: false },
  },
  permissionTier: PermissionTier.Safe,
  handler: async (args: Record<string, unknown>, _context: { sessionId: string }): Promise<ToolResult> => {
    const query = args.query as string;
    if (!query?.trim()) {
      return { id: crypto.randomUUID(), name: 'web_search', success: false, error: 'Search query is required' };
    }

    const maxResults = Math.min(Math.max((args.maxResults as number) || 5, 1), 15);

    try {
      const results = await searchDuckDuckGo(query.trim(), maxResults);
      const formatted = formatResults(results, query.trim());

      return {
        id: crypto.randomUUID(),
        name: 'web_search',
        success: true,
        result: {
          query: query.trim(),
          resultCount: results.length,
          formatted,
          raw: results,
        },
      };
    } catch (error: any) {
      return {
        id: crypto.randomUUID(),
        name: 'web_search',
        success: false,
        error: error.message || 'Web search failed',
      };
    }
  },
};