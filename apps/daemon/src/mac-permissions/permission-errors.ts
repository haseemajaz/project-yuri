export type ClassifiedPermissionError = { kind: 'accessibility' } | { kind: 'automation'; app?: string };

export function classifyPermissionError(text: string): ClassifiedPermissionError | null {
  if (/-1719|-25211|assistive access/i.test(text)) return { kind: 'accessibility' };
  if (!/-1743|not authori[sz]ed to send apple events/i.test(text)) return null;
  const app = text.match(/application\s+"([^"]+)"|"([^"]+)"\s+got an error|Apple events to\s+([^\.]+)\./i);
  return { kind: 'automation', ...(app && { app: app[1] ?? app[2] ?? app[3] }) };
}

export function isChromeDevToolsPortError(text: string): boolean {
  return /DevToolsActivePort/.test(text);
}
