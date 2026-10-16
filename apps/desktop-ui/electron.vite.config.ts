import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'fs'

// The version shown in the rail — this package's, which electron-builder ships
// (change it with `pnpm version:set`).
const APP_VERSION: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  // The renderer's styling is hand-written CSS with design tokens (see
  // src/renderer/styles/), ported from yuri-code. Tailwind was removed with the
  // old dashboard: two styling systems meant two places a colour was decided.
  renderer: {
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(APP_VERSION) }
  }
})
