import { executeAppleScript } from './applescript';

export function typeText(text: string): void {
  try {
    executeAppleScript(`tell application "System Events" to keystroke "${text.replace(/"/g, '\\"')}"`);
  } catch (error) {
    console.error('[keyboard] typeText error:', error);
  }
}

export function pressKey(keyCode: number, modifiers?: string[]): void {
  try {
    const modPart = modifiers && modifiers.length > 0
      ? ` using {${modifiers.join(', ')}}`
      : '';
    executeAppleScript(`tell application "System Events" to key code ${keyCode}${modPart}`);
  } catch (error) {
    console.error('[keyboard] pressKey error:', error);
  }
}
