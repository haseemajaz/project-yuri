import * as os from 'os';
import * as pathModule from 'path';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import { execSync } from 'child_process';


function expandPath(filePath: string): string {
  if (filePath.startsWith('~/')) {
    return pathModule.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function readFile(path: string): string {
  try {
    if (!existsSync(expandPath(path))) {
      return `Error: File not found: ${expandPath(path)}`;
    }
    return readFileSync(expandPath(path), 'utf-8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}

export function writeFile(path: string, content: string): string {
  try {
    writeFileSync(expandPath(path), content, 'utf-8');
    return `Written ${content.length} bytes to ${expandPath(path)}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}

export function listDirectory(path: string): string[] {
  try {
    if (!existsSync(expandPath(path))) {
      return [`Error: Directory not found: ${expandPath(path)}`];
    }
    return readdirSync(expandPath(path), { withFileTypes: true }).map(entry =>
      entry.isDirectory() ? `${entry.name}/` : entry.name
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`Error: ${message}`];
  }
}

export function searchFiles(pattern: string, path: string): string[] {
  try {
    if (!existsSync(expandPath(path))) {
      return [`Error: Directory not found: ${expandPath(path)}`];
    }
    const result = execSync(
      `find "${expandPath(path)}" -name "${pattern}" -maxdepth 5 2>/dev/null | head -100`,
      { encoding: 'utf-8', timeout: 10000 }
    );
    const lines = result.trim().split('\n').filter(Boolean);
    return lines.length > 0 ? lines : ['No matches found'];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`Error: ${message}`];
  }
}
