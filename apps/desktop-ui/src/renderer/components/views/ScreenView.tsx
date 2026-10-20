import { useEffect, useState } from 'react'
import { Icon, Section } from '../ui'

interface ScreenViewProps {
  screenSharingActive: boolean
  screenAnalysisPaused: boolean
  visionProcessing: boolean
  screenShareError: string | null
  daemonState: string
  onStartShare: () => void
  onStopShare: () => void
  onTogglePause: () => void
}

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <div className="card">
      <div className="card-head">
        <h4>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" />
          </svg>
          Local time
        </h4>
      </div>
      <div className="card-body clockcard">
        <span className="clocktime">
          {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </span>
        <span className="clockdate">
          {now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
          <br />
          {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </span>
      </div>
    </div>
  )
}

/**
 * Yuri's eyes: whether she is seeing your screen, how often a frame reaches
 * her, and the controls to start, pause and stop.
 */
export default function ScreenView({
  screenSharingActive, screenAnalysisPaused, visionProcessing, screenShareError,
  daemonState, onStartShare, onStopShare, onTogglePause,
}: ScreenViewProps) {
  const rate = daemonState === 'listening' ? '1.6' : daemonState === 'speaking' ? '0.6' : '1'

  return (
    <>
      <header className="viewhead">
        <h2 className="viewtitle">Screen sight</h2>
        <p className="viewsub">
          What she can see. Frames are only sent when the picture actually changes, so an idle
          screen costs nothing.
        </p>
      </header>

      <Section
        title="Her eyes"
        count={
          screenSharingActive
            ? (screenAnalysisPaused ? 'paused' : 'open')
            : 'closed'
        }
      >
        <div className={`card ${visionProcessing ? 'scanning' : ''}`}>
          {visionProcessing && <span className="scanline" aria-hidden="true" />}
          <div className="card-head">
            <h4>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
                <circle cx="12" cy="12" r="2.8" />
              </svg>
              {screenSharingActive ? 'Seeing your screen' : 'Eyes closed'}
            </h4>
            {screenSharingActive && (
              <span className={`pill ${screenAnalysisPaused ? 'warn' : 'good'}`}>
                <span className={`dotmark ${screenAnalysisPaused ? 'warn' : 'good'}`} aria-hidden="true" />
                {screenAnalysisPaused ? 'Paused' : `${rate} fps`}
              </span>
            )}
          </div>
          <div className="card-body">
            <p className="muted-line" style={{ margin: 0 }}>
              {!screenSharingActive
                ? 'Start sharing to give her real-time sight — then ask "what am I looking at?"'
                : screenAnalysisPaused
                  ? 'Still sharing, but nothing is being sent to her. Resume to give her sight back.'
                  : 'Watching for changes. The current frame is attached to whatever you ask next.'}
            </p>
          </div>
          <div className="frow" style={{ marginTop: 0 }}>
            {!screenSharingActive ? (
              <button type="button" className="btn primary" onClick={onStartShare}>
                <Icon name="video" /> Start seeing
              </button>
            ) : (
              <>
                <button type="button" className="btn" onClick={onTogglePause}>
                  <Icon name={screenAnalysisPaused ? 'play' : 'pause'} />
                  {screenAnalysisPaused ? 'Resume' : 'Pause'}
                </button>
                <button type="button" className="btn danger" onClick={onStopShare}>
                  <Icon name="video-off" /> Stop
                </button>
              </>
            )}
          </div>
          {screenShareError && !screenSharingActive && (
            <p className="ferror" style={{ marginTop: 0 }}>{screenShareError}</p>
          )}
        </div>
      </Section>

      <Section title="Clock">
        <Clock />
      </Section>
    </>
  )
}
