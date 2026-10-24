import {
  Activity, AlertTriangle, ArrowUp, Bell, Brain, Calendar, Check, ChevronDown,
  Clock, Copy, Cpu, Database, ExternalLink, Eye, Gauge, Globe, Loader2, MessageSquare,
  Mic, MicOff, Monitor, MonitorOff, Pause, Pencil, Play, Plug, Plus, RefreshCw, Search,
  Settings, Sparkles, Terminal, Trash2, Video, VideoOff, X,
  type LucideProps,
} from 'lucide-react'
import type { ComponentType } from 'react'

/**
 * Single source of truth for iconography, in yuri-code's shape: call sites use
 * semantic names and never import lucide-react (or a raw <svg>) directly, so
 * the backing library can be swapped behind this layer without touching usages.
 *
 * The rail's own glyphs are NOT here — they are hand-drawn in Rail.tsx, because
 * a nav icon is a piece of the identity rather than a generic symbol.
 */
export type IconName =
  | 'activity' | 'alert' | 'bell' | 'brain' | 'calendar' | 'check' | 'chevron-down'
  | 'clock' | 'close' | 'copy' | 'cpu' | 'edit' | 'database' | 'external' | 'eye' | 'gauge'
  | 'globe' | 'mcp' | 'memory' | 'message' | 'mic' | 'mic-off' | 'pause'
  | 'play' | 'plus' | 'refresh' | 'screen' | 'screen-off' | 'search' | 'send'
  | 'settings' | 'spinner' | 'terminal' | 'trash' | 'video' | 'video-off'

const REGISTRY: Record<IconName, ComponentType<LucideProps>> = {
  activity: Activity,
  alert: AlertTriangle,
  bell: Bell,
  brain: Brain,
  calendar: Calendar,
  check: Check,
  'chevron-down': ChevronDown,
  clock: Clock,
  close: X,
  copy: Copy,
  edit: Pencil,
  cpu: Cpu,
  database: Database,
  external: ExternalLink,
  eye: Eye,
  gauge: Gauge,
  globe: Globe,
  mcp: Plug,
  memory: Brain,
  message: MessageSquare,
  mic: Mic,
  'mic-off': MicOff,
  pause: Pause,
  play: Play,
  plus: Plus,
  refresh: RefreshCw,
  screen: Monitor,
  'screen-off': MonitorOff,
  search: Search,
  send: ArrowUp,
  settings: Settings,
  spinner: Loader2,
  terminal: Terminal,
  trash: Trash2,
  video: Video,
  'video-off': VideoOff,
}

export interface IconProps extends Omit<LucideProps, 'ref'> {
  name: IconName
  size?: number
}

/**
 * Decorative by default (aria-hidden): every usage sits inside a button or
 * control that already carries its own title/aria-label. Pass
 * aria-hidden={false} plus an aria-label for a standalone meaningful icon.
 *
 * strokeWidth matches the rail's hand-drawn glyphs (1.7) so lucide's default
 * 2px does not read a weight heavier than the rest of the chrome.
 */
export function Icon({ name, size = 15, strokeWidth = 1.7, ...rest }: IconProps) {
  const Cmp = REGISTRY[name]
  return <Cmp size={size} strokeWidth={strokeWidth} aria-hidden {...rest} />
}

export default Icon
