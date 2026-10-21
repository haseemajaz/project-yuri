import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  // @yuri/agent-watch is bundled (same reasoning as desktop-ui): it is a workspace package.
  main: { plugins: [externalizeDepsPlugin({ exclude: ['@yuri/agent-watch'] })] },
  preload: { plugins: [externalizeDepsPlugin({ exclude: ['@yuri/agent-watch'] })] },
  renderer: {
    plugins: [react()],
    // The notch UI is reused from Yuri's renderer in place, never copied.
    resolve: { alias: { '@yuri-ui': resolve(__dirname, '../desktop-ui/src/renderer') } },
    server: { fs: { allow: [resolve(__dirname, '../..')] } },
  },
})
