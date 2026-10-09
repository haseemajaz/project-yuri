// Only the Vite import suffix the renderer uses. tsconfig.web.json sets `types: []`,
// so vite/client's declarations are not pulled in wholesale.
declare module '*?worker&url' {
  const src: string
  export default src
}
