/**
 * Embeddings + vector math for semantic recall.
 *
 * The embedder is deliberately tiny and provider-agnostic: callers depend on the
 * `Embedder` interface, so the Gemini implementation can later be swapped for a
 * local model without touching the stores. We call the Gemini REST endpoint
 * directly via global fetch to avoid pulling the @google/genai SDK into this
 * package. Any failure returns null — callers fall back to keyword search.
 */

export interface Embedder {
  embed(text: string): Promise<Float32Array | null>;
  readonly dims: number;
}

const GEMINI_EMBED_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export function createGeminiEmbedder(
  apiKey: string,
  model = 'gemini-embedding-001',
  dims = 768,
): Embedder {
  return {
    dims,
    async embed(text: string): Promise<Float32Array | null> {
      const trimmed = (text || '').trim();
      if (!trimmed || !apiKey) return null;
      try {
        const res = await fetch(
          `${GEMINI_EMBED_URL}/${model}:embedContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content: { parts: [{ text: trimmed }] },
              outputDimensionality: dims,
            }),
          },
        );
        if (!res.ok) {
          const body = await res.text();
          // Surface quota exhaustion so a key-rotation pool can switch keys; other errors → null.
          if (res.status === 429 || /RESOURCE_EXHAUSTED/i.test(body)) {
            throw new Error(`RESOURCE_EXHAUSTED: embeddings HTTP 429 ${body.slice(0, 120)}`);
          }
          console.error(`[embeddings] HTTP ${res.status}: ${body}`);
          return null;
        }
        const json: any = await res.json();
        const values: number[] | undefined = json?.embedding?.values;
        if (!Array.isArray(values) || values.length === 0) return null;
        return new Float32Array(values);
      } catch (err: any) {
        if (/RESOURCE_EXHAUSTED/i.test(err?.message || '')) throw err; // let the pool rotate
        console.error('[embeddings] embed failed:', err);
        return null;
      }
    },
  };
}

/** Cosine similarity of two equal-length vectors. Returns 0 on mismatch/empty. */
export function cosineSim(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Serialize a Float32 vector to a Buffer for BLOB storage. */
export function vecToBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

/** Deserialize a BLOB back into a Float32Array (copies, so it's standalone). */
export function blobToVec(b: Buffer): Float32Array {
  // Copy to guarantee 4-byte alignment and detachment from the SQLite buffer.
  const copy = Buffer.from(b);
  return new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4));
}
