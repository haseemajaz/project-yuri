import { executeAppleScript } from './applescript';

export function typeText(text: string): string {
  try {
    return executeAppleScript(`tell application "System Events" to keystroke "${text.replace(/"/g, '\\"')}"`);
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function pressKey(keyCode: number, modifiers?: string[]): string {
  try {
    const modPart = modifiers && modifiers.length > 0
      ? ` using {${modifiers.join(', ')}}`
      : '';
    return executeAppleScript(`tell application "System Events" to key code ${keyCode}${modPart}`);
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}
