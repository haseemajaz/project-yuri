import NextUpCard from './NextUpCard'
import NeedsYouCard from './NeedsYouCard'
import RoutinesTodayCard from './RoutinesTodayCard'
import HomeClock from './HomeClock'
import SystemCard from './SystemCard'

interface HomeDeckProps {
  away: boolean
  compact: boolean
  now: number
  onSend: (msg: Record<string, unknown>) => void
}

/** The left column: today at a glance. Fades aside (never unmounts) when a view opens. */
export default function HomeDeck({ away, compact, now, onSend }: HomeDeckProps) {
  return (
    <section className="glance left" data-away={away} data-compact={compact} aria-hidden={away} inert={away} aria-label="Today">
      <HomeClock />
      <NextUpCard now={now} onSend={onSend} />
      <NeedsYouCard now={now} onSend={onSend} />
      <RoutinesTodayCard now={now} />
      <SystemCard active={!away} onSend={onSend} />
    </section>
  )
}
