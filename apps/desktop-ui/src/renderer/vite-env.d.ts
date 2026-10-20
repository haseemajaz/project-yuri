// Only the Vite import suffix the renderer uses. tsconfig.web.json sets `types: []`,
// so vite/client's declarations are not pulled in wholesale.
declare module '*?worker&url' {
  const src: string
  export default src
}

/** Image imports resolve to a URL Vite emits (or inlines) at build time. */
declare module '*.png' {
  const src: string
  export default src
}

/** The app's version (apps/desktop-ui/package.json), injected by electron.vite.config.ts. */
declare const __APP_VERSION__: string
