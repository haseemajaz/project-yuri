import { describe, expect, it } from 'vitest';
import { classifyPermissionError, isChromeDevToolsPortError } from './permission-errors';

describe('permission error classification', () => {
  it('recognizes accessibility', () => expect(classifyPermissionError('execution error: System Events got an error: osascript is not allowed assistive access. (-1719)')).toEqual({ kind: 'accessibility' }));
  it('recognizes automation and its target', () => expect(classifyPermissionError('Not authorized to send Apple events to Safari. (-1743)')).toEqual({ kind: 'automation', app: 'Safari' }));
  it('keeps Chrome DevTools failures separate', () => {
    const text = 'Could not find DevToolsActivePort for chrome at …';
    expect(classifyPermissionError(text)).toBeNull();
    expect(isChromeDevToolsPortError(text)).toBe(true);
  });
  it('ignores random failures', () => expect(classifyPermissionError('random failure')).toBeNull());
});
