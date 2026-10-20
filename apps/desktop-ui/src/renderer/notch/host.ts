import type { ComponentType } from 'react'
import type { NotchSession, NotchSettings } from '@yuri/agent-watch'

/**
 * Everything the notch UI knows about the world. The notch components import only this,
 * the agent-watch types and the style tokens — never Yuri's stores or socket — so the
 * notch could run under another host (a standalone app) unchanged. Yuri's
 * implementation is useYuriNotchHost.
 */

/** The voice states the notch draws. Same values as Yuri's DisplayState, kept local on purpose. */
export type VoiceState = 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching'

export type LinkState = 'up' | 'connecting' | 'down'

export interface NotchHostYuri {
  state: VoiceState
  /** Which body to draw, still, in the folded ear. */
  body: 'orb' | 'mochi'
  muted: boolean
  toggleVoice(): void
  toggleMute(): void
  /** Her animated body, for the open panel's header only (the folded notch stays still). */
  Avatar: ComponentType<{ size: 'ear' | 'header' }>
}

export interface NotchHost {
  sessions: NotchSession[]
  link: LinkState
  settings: NotchSettings
  setSettings(patch: Partial<NotchSettings>): Promise<{ shortcutError?: string }>
  /** Why the saved shortcut is not working right now (taken at launch, say), or null. */
  shortcutProblem: string | null
  /** Bring up the full app window. */
  openApp?(): void
  answer(requestId: string, choiceId: string): void
  /** Present when Yuri is the host: her voice and her body. */
  yuri?: NotchHostYuri
}
