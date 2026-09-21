import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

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
    plugins: [react()]
  }
})
