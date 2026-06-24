import { executeAppleScript } from './applescript';
import { runShellCommand } from './shell';

export function clickAt(x: number, y: number): void {
  try {
    executeAppleScript(`tell application "System Events" to click at {${x}, ${y}}`);
  } catch (error) {
    console.error('[mouse] clickAt error:', error);
  }
}

export function moveTo(x: number, y: number): void {
  try {
    runShellCommand(
      `python3 -c "import Quartz; Quartz.CGEventPost(Quartz.kCGHIDEventTap, Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, (${x}, ${y}), 0))"`
    );
  } catch (error) {
    console.error('[mouse] moveTo error:', error);
  }
}

export function getMousePosition(): { x: number; y: number } {
  try {
    const result = runShellCommand(
      `python3 -c "import Quartz; p=Quartz.NSEvent.mouseLocation(); print(f'{int(p.x)},{int(p.y)}')"`
    );
    const parts = result.split(',');
    return { x: parseInt(parts[0], 10), y: parseInt(parts[1], 10) };
  } catch (error) {
    console.error('[mouse] getMousePosition error:', error);
    return { x: 0, y: 0 };
  }
}
