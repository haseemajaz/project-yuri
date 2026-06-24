import { execSync } from 'child_process';

export function readClipboard(): string {
  try {
    return execSync('pbpaste', { encoding: 'utf-8' }).trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}

export function writeClipboard(text: string): void {
  try {
    execSync(`echo "${text.replace(/"/g, '\\"')}" | pbcopy`);
  } catch (error) {
    console.error('[clipboard] writeClipboard error:', error);
  }
}
