import { execSync } from 'child_process';

export function openApp(name: string): void {
  try {
    execSync(`open -a "${name.replace(/"/g, '\\"')}"`, { timeout: 10000, encoding: 'utf-8' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[app-manager] openApp error:', message);
  }
}

export function closeApp(name: string): void {
  try {
    const result = execSync(
      `osascript -e 'tell application "${name.replace(/"/g, '\\"')}" to quit'`,
      { timeout: 10000, encoding: 'utf-8' }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[app-manager] closeApp error:', message);
  }
}

export function getActiveApps(): string[] {
  try {
    const result = execSync(
      `osascript -e 'tell application "System Events" to get name of (every process where background only is false)'`,
      { encoding: 'utf-8', timeout: 5000 }
    );
    return result.trim().split(', ').filter(Boolean);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[app-manager] getActiveApps error:', message);
    return [];
  }
}

export function switchToApp(name: string): void {
  try {
    execSync(
      `osascript -e 'tell application "${name.replace(/"/g, '\\"')}" to activate'`,
      { timeout: 10000, encoding: 'utf-8' }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[app-manager] switchToApp error:', message);
  }
}
