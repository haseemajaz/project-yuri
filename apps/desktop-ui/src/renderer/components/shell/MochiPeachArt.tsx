import type { KeyboardEvent, PointerEvent } from 'react'

/**
 * Mochi Peach's artwork: the eight states of the Yuri mascot showcase
 * (yuri_animated_mascot_showcase.html) merged into one SVG, as the scenes in
 * lib/mochi.ts `PeachScene`. Mochi.tsx owns the loop, the pointer and the scene
 * choice (`peachScene`); this file is only the drawing, and
 * styles/mochi-peach.css decides from `data-scene` which props show and how
 * everything moves.
 *
 * The showcase draws her centred for some states and 15 units left for the ones
 * with a badge on her right. Here she is always drawn centred and slides left
 * (`.p-shift`) when a badge scene starts, so the badges keep their spacing.
 *
 * The colours are the showcase's own palette, written in place: this is an art
 * asset, and its peach is not one of the app's chrome tokens.
 */
export interface PeachBodyProps {
  interactive: boolean
  onPointerDown: (e: PointerEvent) => void
  onPointerUp: () => void
  onPointerCancel: () => void
  onPointerEnter: () => void
  onPointerLeave: () => void
  onKeyDown: (e: KeyboardEvent) => void
}

const INK = '#4a3b32'
const PEACH = '#f9844a'
const PEACH_LIGHT = '#ffaa7b'
const PEACH_DEEP = '#db4012'

export default function MochiPeachArt({ body }: { body: PeachBodyProps }) {
  const { interactive, ...handlers } = body
  return (
    <svg className="mochi-svg p-svg" viewBox="0 0 300 300">
      <defs>
        <radialGradient id="pch-body" cx="40%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="65%" stopColor="#fcf8f5" />
          <stop offset="90%" stopColor="#f5e6dc" />
          <stop offset="100%" stopColor="#ebd1c2" />
        </radialGradient>
        <radialGradient id="pch-inner" cx="50%" cy="90%" r="50%">
          <stop offset="0%" stopColor="#d47952" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#d47952" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="pch-peach" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={PEACH_LIGHT} />
          <stop offset="55%" stopColor={PEACH} />
          <stop offset="100%" stopColor={PEACH_DEEP} />
        </linearGradient>
        <radialGradient id="pch-floor" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#8f2913" stopOpacity="0.25" />
          <stop offset="100%" stopColor="#8f2913" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="pch-glow" cx="50%" cy="60%" r="50%">
          <stop offset="0%" stopColor={PEACH} stopOpacity="0.28" />
          <stop offset="100%" stopColor={PEACH} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="pch-glass" cx="35%" cy="35%" r="60%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.8" />
          <stop offset="50%" stopColor="#ffeedd" stopOpacity="0.3" />
          <stop offset="100%" stopColor={PEACH} stopOpacity="0.1" />
        </radialGradient>
        <radialGradient id="pch-aura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffb585" stopOpacity="0.5" />
          <stop offset="70%" stopColor={PEACH} stopOpacity="0.2" />
          <stop offset="100%" stopColor={PEACH} stopOpacity="0" />
        </radialGradient>
        {/* The showcase's .yuri-svg drop-shadow, on her body alone. */}
        <filter id="pch-body-shadow" x="-30%" y="-30%" width="160%" height="180%">
          <feDropShadow dx="0" dy="15" stdDeviation="12.5" floodColor={PEACH_DEEP} floodOpacity="0.15" />
        </filter>
        <filter id="pch-drop" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="8" stdDeviation="7" floodColor={PEACH_DEEP} floodOpacity="0.3" />
        </filter>
      </defs>

      {/* ---- behind her ---- */}
      <g className="p-shift">
        <ellipse cx="150" cy="245" rx="85" ry="16" fill="url(#pch-floor)" />
      </g>
      <ellipse cx="150" cy="180" rx="100" ry="80" fill="url(#pch-glow)" />

      {/* Focus: aura rings orbit behind her. */}
      <g className="p-scene p-s-focus" aria-hidden="true">
        <g className="p-aura-pulse">
          <circle cx="150" cy="170" r="85" fill="url(#pch-aura)" />
          <circle cx="150" cy="170" r="75" fill="none" stroke={PEACH_LIGHT} strokeWidth="2" strokeDasharray="6 8" opacity="0.6" />
        </g>
        <g className="p-aura-spin">
          <circle cx="150" cy="170" r="95" fill="none" stroke={PEACH} strokeWidth="1.5" strokeDasharray="4 12" opacity="0.5" />
          <circle cx="150" cy="75" r="6" fill={PEACH} />
          <circle cx="245" cy="170" r="8" fill={PEACH_LIGHT} />
          <circle cx="55" cy="170" r="5" fill={PEACH} />
        </g>
      </g>

      {/* Reminder: the calendar card stands behind her. */}
      <g className="p-scene p-s-reminder" aria-hidden="true">
        <g className="p-calendar">
          <rect x="155" y="65" width="70" height="75" rx="14" fill="#ffffff" stroke="#ffd6b8" strokeWidth="3" filter="url(#pch-drop)" />
          <path d="M 155 79 C 155 71, 161 65, 169 65 L 211 65 C 219 65, 225 71, 225 79 L 225 85 L 155 85 Z" fill={PEACH} />
          <rect x="170" y="57" width="6" height="14" rx="3" fill={PEACH_DEEP} />
          <rect x="204" y="57" width="6" height="14" rx="3" fill={PEACH_DEEP} />
          <line x1="170" y1="98" x2="210" y2="98" stroke="#ffd6b8" strokeWidth="4" strokeLinecap="round" />
          <line x1="170" y1="110" x2="198" y2="110" stroke="#ffd6b8" strokeWidth="4" strokeLinecap="round" />
          <g stroke={PEACH} strokeWidth="3.5" strokeLinecap="round">
            <line x1="225" y1="52" x2="235" y2="42" />
            <line x1="237" y1="65" x2="250" y2="60" />
            <line x1="210" y1="45" x2="214" y2="32" />
          </g>
        </g>
      </g>

      {/* ---- her ---- */}
      <g className="p-shift">
        <g className="p-act">
          <g className="p-squash">
            {/* A smooth redraw of the showcase silhouette: same footprint, but
                every joint is tangent-continuous, so no corner shows. */}
            <path
              className="p-body"
              d="M 145 102 C 202 102 250 139 250 180 C 250 209 232 231 195 231.5 C 167 231.88 135 231.88 107 231.5 C 70 231 52 209 52 180 C 52 139 89 102 145 102 Z"
              fill="url(#pch-body)"
              filter="url(#pch-body-shadow)"
              role={interactive ? 'button' : 'presentation'}
              aria-label={interactive ? 'Poke Yuri' : undefined}
              tabIndex={interactive ? 0 : -1}
              {...handlers}
            />
            <g aria-hidden="true">
              {/* Bottom shading over the whole body, so it has no edge of its own. */}
              <path d="M 145 102 C 202 102 250 139 250 180 C 250 209 232 231 195 231.5 C 167 231.88 135 231.88 107 231.5 C 70 231 52 209 52 180 C 52 139 89 102 145 102 Z" fill="url(#pch-inner)" pointerEvents="none" />
              <ellipse cx="130" cy="125" rx="35" ry="12" fill="#ffffff" opacity="0.6" transform="rotate(-15, 130, 125)" pointerEvents="none" />

              <g className="p-look">
                <g className="p-eyes">
                  <g className="p-eyes-open" stroke={INK} strokeWidth="5.5" strokeLinecap="round">
                    <line x1="110" y1="162" x2="132" y2="173" />
                    <line x1="190" y1="162" x2="168" y2="173" />
                  </g>
                  <g className="p-eyes-closed" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round">
                    <path d="M 105 160 Q 120 170 135 160" />
                    <path d="M 165 160 Q 180 170 195 160" />
                  </g>
                </g>
              </g>

              {/* Marks that ride on her, one set per scene. */}
              <g className="p-scene p-s-idle p-s-chat p-sparks" stroke={PEACH} strokeWidth="3.5" strokeLinecap="round">
                <line x1="75" y1="105" x2="63" y2="93" />
                <line x1="88" y1="92" x2="88" y2="76" />
                <line x1="103" y1="100" x2="114" y2="88" />
              </g>
              <g className="p-scene p-s-reminder" stroke={PEACH} strokeWidth="3" strokeLinecap="round">
                <line x1="70" y1="110" x2="60" y2="98" />
                <line x1="85" y1="95" x2="83" y2="82" />
              </g>
              <g className="p-scene p-s-talking" stroke={PEACH} strokeWidth="3.5" strokeLinecap="round">
                <line x1="75" y1="105" x2="63" y2="92" />
                <line x1="90" y1="92" x2="88" y2="78" />
              </g>
              <g className="p-scene p-s-complete p-s-joy" stroke={PEACH} strokeWidth="3.5" strokeLinecap="round">
                <line x1="75" y1="105" x2="63" y2="92" />
                <line x1="90" y1="92" x2="88" y2="78" />
                <line x1="107" y1="96" x2="113" y2="82" />
              </g>
              <g className="p-scene p-s-waiting" fill={PEACH}>
                <circle className="p-wait-dot p-wait-dot1" cx="80" cy="100" r="3" />
                <circle className="p-wait-dot p-wait-dot2" cx="93" cy="85" r="4" />
                <circle className="p-wait-dot p-wait-dot3" cx="110" cy="75" r="5" />
              </g>
            </g>
          </g>
        </g>
      </g>

      {/* ---- in front of her ---- */}
      <g aria-hidden="true">
        {/* Chat: a speech bubble, dots arriving one by one. Swells a touch
            with the user's voice. */}
        <g className="p-scene p-s-chat">
          <g className="p-chat-amp">
            <g className="p-chat-bubble">
              <path d="M 140 75 C 140 45, 175 35, 215 35 C 255 35, 275 55, 275 80 C 275 105, 245 120, 215 120 C 195 120, 175 130, 160 142 C 167 127, 140 115, 140 75 Z" fill="#b42f0e" opacity="0.2" transform="translate(2, 6)" />
              <path d="M 140 75 C 140 45, 175 35, 215 35 C 255 35, 275 55, 275 80 C 275 105, 245 120, 215 120 C 195 120, 175 130, 160 142 C 167 127, 140 115, 140 75 Z" fill="url(#pch-peach)" />
              <path d="M 150 65 C 155 48, 185 42, 215 42 C 240 42, 255 48, 250 58 C 235 50, 175 50, 150 65 Z" fill="#ffffff" opacity="0.4" />
              <circle className="p-type-dot p-type-dot1" cx="185" cy="78" r="6.5" fill="#ffffff" />
              <circle className="p-type-dot p-type-dot2" cx="208" cy="78" r="6.5" fill="#ffffff" />
              <circle className="p-type-dot p-type-dot3" cx="231" cy="78" r="6.5" fill="#ffffff" />
            </g>
          </g>
        </g>

        {/* Thinking: two dots, then the cloud, in sequence. */}
        <g className="p-scene p-s-thinking">
          <circle className="p-think p-think1" cx="165" cy="125" r="5" fill="url(#pch-peach)" />
          <circle className="p-think p-think2" cx="182" cy="104" r="8.5" fill="url(#pch-peach)" />
          <g className="p-think p-think3">
            <path d="M 175 80 C 165 72, 165 58, 178 52 C 185 40, 205 38, 218 48 C 228 38, 245 42, 248 55 C 258 62, 256 78, 246 84 C 252 96, 238 108, 224 102 C 212 110, 192 106, 185 96 C 172 98, 165 88, 175 80 Z" fill="#b42f0e" opacity="0.2" transform="translate(2, 5)" />
            <path d="M 175 80 C 165 72, 165 58, 178 52 C 185 40, 205 38, 218 48 C 228 38, 245 42, 248 55 C 258 62, 256 78, 246 84 C 252 96, 238 108, 224 102 C 212 110, 192 106, 185 96 C 172 98, 165 88, 175 80 Z" fill="url(#pch-peach)" />
            <path d="M 180 54 C 190 44, 210 42, 220 50 C 205 45, 190 48, 180 54 Z" fill="#ffffff" opacity="0.45" />
          </g>
        </g>

        {/* Search: a glass magnifier scanning back and forth. */}
        <g className="p-scene p-s-search">
          <g className="p-magnifier">
            <rect x="235" y="185" width="16" height="48" rx="8" transform="rotate(-40, 235, 185)" fill="url(#pch-peach)" />
            <rect x="237" y="187" width="6" height="44" rx="3" transform="rotate(-40, 235, 185)" fill="#ffffff" opacity="0.3" />
            <circle cx="205" cy="155" r="42" fill="none" stroke="url(#pch-peach)" strokeWidth="12" filter="url(#pch-drop)" />
            <circle cx="205" cy="155" r="36" fill="url(#pch-glass)" />
            <path d="M 180 135 A 30 30 0 0 1 230 135 A 32 32 0 0 0 180 135 Z" fill="#ffffff" opacity="0.7" />
          </g>
        </g>

        {/* Talking: an equaliser bubble; the bars follow her voice. */}
        <g className="p-scene p-s-talking">
          <g transform="translate(160, 130)">
            <path d="M 10 30 C 10 10, 30 0, 60 0 C 90 0, 110 10, 110 30 C 110 50, 90 60, 60 60 C 45 60, 25 70, 15 80 C 20 68, 10 58, 10 30 Z" fill="#8f2913" opacity="0.2" transform="translate(2, 5)" />
            <path d="M 10 30 C 10 10, 30 0, 60 0 C 90 0, 110 10, 110 30 C 110 50, 90 60, 60 60 C 45 60, 25 70, 15 80 C 20 68, 10 58, 10 30 Z" fill="url(#pch-peach)" />
            <g transform="translate(38, 30)">
              <g className="p-eq-amp" stroke="#ffffff" strokeWidth="5" strokeLinecap="round">
                <g className="p-bar p-bar1"><line x1="0" y1="-12" x2="0" y2="12" /></g>
                <g className="p-bar p-bar2"><line x1="14" y1="-18" x2="14" y2="18" /></g>
                <g className="p-bar p-bar3"><line x1="28" y1="-14" x2="28" y2="14" /></g>
                <g className="p-bar p-bar4"><line x1="42" y1="-8" x2="42" y2="8" /></g>
              </g>
            </g>
          </g>
        </g>

        {/* Focus: tranquil particles drifting. */}
        <g className="p-scene p-s-focus">
          <circle className="p-zen-orb1" cx="80" cy="120" r="5" fill={PEACH} />
          <circle className="p-zen-orb2" cx="220" cy="110" r="6" fill={PEACH_LIGHT} />
        </g>

        {/* Reminder: the clock badge. */}
        <g className="p-scene p-s-reminder">
          <g className="p-clock">
            <circle cx="210" cy="180" r="32" fill="url(#pch-peach)" stroke="#ffffff" strokeWidth="4" filter="url(#pch-drop)" />
            <circle cx="210" cy="180" r="24" fill="#ffffff" />
            <circle cx="210" cy="180" r="3" fill={PEACH_DEEP} />
            <line x1="210" y1="180" x2="210" y2="166" stroke={PEACH_DEEP} strokeWidth="3.5" strokeLinecap="round" />
            <g className="p-clock-hand">
              <line x1="210" y1="180" x2="222" y2="180" stroke={PEACH} strokeWidth="3" strokeLinecap="round" />
            </g>
          </g>
        </g>

        {/* Complete: the check badge and sparkles. Joy keeps the sparkles. */}
        <g className="p-scene p-s-complete">
          <g className="p-check">
            <circle cx="215" cy="155" r="36" fill="url(#pch-peach)" stroke="#ffffff" strokeWidth="4" filter="url(#pch-drop)" />
            <path d="M 198 155 L 210 167 L 232 143" fill="none" stroke="#ffffff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </g>
        <g className="p-scene p-s-complete p-s-joy">
          <g transform="translate(240, 90)">
            <path className="p-star p-star1" d="M 0 -10 Q 0 0 10 0 Q 0 0 0 10 Q 0 0 -10 0 Q 0 0 0 -10 Z" fill={PEACH_LIGHT} />
          </g>
          <g transform="translate(180, 50)">
            <path className="p-star p-star2" d="M 0 -8 Q 0 0 8 0 Q 0 0 0 8 Q 0 0 -8 0 Q 0 0 0 -8 Z" fill={PEACH} />
          </g>
        </g>

        {/* Waiting / waking: the hourglass, turning over. */}
        <g className="p-scene p-s-waiting p-s-waking">
          <g className="p-hourglass">
            <circle cx="215" cy="165" r="36" fill="url(#pch-peach)" stroke="#ffffff" strokeWidth="4" filter="url(#pch-drop)" />
            <g transform="translate(215, 165)">
              <rect x="-16" y="-20" width="32" height="5" rx="2.5" fill="#ffffff" />
              <rect x="-16" y="15" width="32" height="5" rx="2.5" fill="#ffffff" />
              <path d="M -12 -15 Q 0 -2 12 -15 L 12 15 Q 0 2 -12 15 Z" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinejoin="round" />
              <line className="p-sand" x1="0" y1="-8" x2="0" y2="12" stroke="#ffffff" strokeWidth="2.5" strokeDasharray="3 3" />
              <path d="M -8 13 Q 0 6 8 13 Z" fill="#ffffff" />
              <path d="M -8 -13 Q 0 -8 8 -13 Z" fill="#ffffff" />
            </g>
          </g>
        </g>
      </g>
    </svg>
  )
}
