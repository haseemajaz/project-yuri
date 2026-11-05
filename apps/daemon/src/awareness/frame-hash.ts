// apps/daemon/src/awareness/frame-hash.ts
//
// A fingerprint of one captured screen frame, so "did anything change?" costs a
// few microseconds instead of a Gemini call. Pure, over the base64 the renderer
// already sends (the daemon's own copy of the frame — see screen-sampler.ts).
//
// The hash lives here, next to the sampler, because that is where the frames
// actually are: the renderer JPEG-encodes the downscaled capture and posts it
// over the WS as `video`, and the daemon is the only process that holds them.

/**
 * 64-bit fingerprint of a frame: FNV-1a (32-bit, the classic) mixed with a second
 * 33-multiply accumulator, so two different frames collide with probability
 * ~2^-64 rather than the 32-bit ~2^-32. One pass, no allocation beyond the string.
 * An empty frame hashes to '' — nothing to sample, nothing to compare.
 */
export function frameHash(base64: string): string {
  if (!base64) return '';
  let h1 = 0x811c9dc5; // FNV-1a offset basis
  let h2 = 0x01000193; // FNV-1a prime, seeded so the two lanes differ
  for (let i = 0; i < base64.length; i++) {
    const c = base64.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return hex8(h1) + hex8(h2);
}

/** Unsigned 32-bit as 8 lowercase hex chars (>>> keeps it unsigned). */
function hex8(h: number): string {
  return (h >>> 0).toString(16).padStart(8, '0');
}
