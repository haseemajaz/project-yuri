import type { AgentNotchApi } from '../shared/api'

declare global {
  interface Window { agentNotch: AgentNotchApi }
}

// Image imports from reused desktop-ui modules resolve to a URL Vite emits.
declare module '*.png' { const src: string; export default src }
declare module '*?worker&url' { const src: string; export default src }
declare const __APP_VERSION__: string
export {}
