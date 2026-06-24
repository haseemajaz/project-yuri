import { execSync } from 'child_process';

export function openPath(path: string, appName?: string): string {
  try {
    if (appName) {
      execSync(`open -a "${appName.replace(/"/g, '\\"')}" "${path.replace(/"/g, '\\"')}"`, { timeout: 10000 });
    } else {
      execSync(`open "${path.replace(/"/g, '\\"')}"`, { timeout: 10000 });
    }
    return appName ? `Opened ${path} in ${appName}` : `Opened ${path} in default application`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}
