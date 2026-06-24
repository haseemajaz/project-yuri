import { execSync } from 'child_process';
import { readFileSync } from 'fs';

export function captureScreen(): string {
  try {
    execSync('/usr/sbin/screencapture -x -t jpg /tmp/yuri-screen.jpg', { timeout: 5000 });
    const buffer = readFileSync('/tmp/yuri-screen.jpg');
    return buffer.toString('base64');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}
