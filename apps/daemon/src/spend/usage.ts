/**
 * One agent run's spend, in the provider-neutral shape every run report is
 * converted into. `costUsd` is null when the provider reported tokens but no
 * price: an unknown cost must not read as a free call, so it stays distinct
 * from 0.
 */
export interface Usage {
  costUsd: number | null
  tokensIn: number
  tokensOut: number
  tokensCache: number
}

export const ZERO_USAGE: Usage = { costUsd: 0, tokensIn: 0, tokensOut: 0, tokensCache: 0 }

/** Token counts from a provider payload: missing, NaN or negative counts as 0. */
function tokens(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** A reported price, or null when the provider sent none usable. */
function cost(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

/** Sums two usages. A known cost beats an unknown one, so unknown + unknown stays null. */
export function addUsage(a: Usage, b: Usage): Usage {
  let costUsd: number | null
  if (a.costUsd === null) costUsd = b.costUsd
  else if (b.costUsd === null) costUsd = a.costUsd
  else costUsd = a.costUsd + b.costUsd
  return {
    costUsd,
    tokensIn: a.tokensIn + b.tokensIn,
    tokensOut: a.tokensOut + b.tokensOut,
    tokensCache: a.tokensCache + b.tokensCache,
  }
}

/**
 * opencode step-finish part. Reasoning tokens are billed as output, so they fold
 * into tokensOut; cache reads and writes both count as cache traffic.
 */
export function fromOpencodeStep(data: unknown): Usage | null {
  if (!isObject(data) || !isObject(data.tokens)) return null
  const t = data.tokens
  const cache = isObject(t.cache) ? t.cache : {}
  return {
    costUsd: cost(data.cost),
    tokensIn: tokens(t.input),
    tokensOut: tokens(t.output) + tokens(t.reasoning),
    tokensCache: tokens(cache.read) + tokens(cache.write),
  }
}

/** Claude Code stream-json `result` event. Other events carry no final usage, so they yield null. */
export function fromClaudeResult(evt: unknown): Usage | null {
  if (!isObject(evt) || evt.type !== 'result' || !isObject(evt.usage)) return null
  const u = evt.usage
  return {
    costUsd: cost(evt.total_cost_usd),
    tokensIn: tokens(u.input_tokens),
    tokensOut: tokens(u.output_tokens),
    tokensCache: tokens(u.cache_read_input_tokens) + tokens(u.cache_creation_input_tokens),
  }
}

/**
 * agy `--output-format stream-json` final `result` event (inspected with a real run, fixture
 * `__fixtures__/agy-stream-sample.jsonl`): it carries token counts but no price, so cost stays
 * null. Thinking tokens bill as output.
 */
export function fromAgyResult(evt: unknown): Usage | null {
  if (!isObject(evt) || evt.event !== 'result' || !isObject(evt.result) || !isObject(evt.result.usage)) return null
  const u = evt.result.usage
  return {
    costUsd: null,
    tokensIn: tokens(u.input_tokens),
    tokensOut: tokens(u.output_tokens) + tokens(u.thinking_tokens),
    tokensCache: tokens(u.cache_read_tokens),
  }
}
