/** Pure parts of the glow-sprite node look (no WebGL needed). */

/** Sprite diameter equal to the old three.js sphere's: 3d-force-graph's radius is relSize * cbrt(val). */
export function spriteScale(val: number, relSize: number): number {
  return 2 * relSize * Math.cbrt(Math.max(val, 0))
}

/** One texture per colour, reused by every node of that colour. */
export class GlowTextureCache<T = unknown> {
  private readonly textures = new Map<string, T>()
  constructor(private readonly make: (color: string) => T) {}
  get(color: string): T {
    let t = this.textures.get(color)
    if (t === undefined) { t = this.make(color); this.textures.set(color, t) }
    return t
  }
  /** Forgets the textures; the caller disposes them first if they need it. */
  clear(): void { this.textures.clear() }
  values(): T[] { return [...this.textures.values()] }
}

export function nodeLook(i: { selected: boolean; match: boolean; dimmed: boolean }): { opacity: number; scaleMul: number } {
  if (i.selected || i.match) return { opacity: 1, scaleMul: 1.35 }
  if (i.dimmed) return { opacity: 0.25, scaleMul: 1 }
  return { opacity: 0.85, scaleMul: 1 }
}
