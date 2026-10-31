import { useCallback, useEffect, useState } from 'react'
import { isReady, useSetupStore, type Permission } from '../../stores/setup'
import { shouldShowSetupGate } from '../../lib/setup-step'
import { useThinkerStore } from '../../stores/thinker'
import { useConnectionStore } from '../../stores/connection'
import { Icon } from '../ui'
import { macBridge, type MacPermissionKind, type MacPermissionStatus } from '../../lib/mac-permissions'
import { useMacPermissionsStore } from '../../stores/macPermissions'
import { useMacPermissions } from '../../hooks/useMacPermissions'
import { PermissionRow } from '../views/PermissionsSettings'

/**
 * First-run setup.
 *
 * Two things genuinely stop Yuri working: a Gemini key and microphone
 * permission. Until both are settled this holds the stage — she is still there
 * behind it, because she IS the app and hiding her would make setup feel like a
 * different product. Everything else is offered as optional and never blocks:
 * someone who just wants to talk to her should be one key and one click away.
 *
 * It replaces the old first-run experience, which was to click Connect, get
 * "No Gemini API key configured", and be left to find Models → Gemini Accounts
 * unaided.
 */
interface SetupGateProps {
  onVerifyKey: (key: string) => void
  onSaveKey: (key: string) => void
  onDownloadModel: () => void
}

const bridge = () => (window as any).yuri

function StepMark({ done, n }: { done: boolean; n: number }) {
  return (
    <span className={`stepmark ${done ? 'done' : ''}`} aria-hidden="true">
      {done ? <Icon name="check" size={13} /> : n}
    </span>
  )
}

export default function SetupGate({ onVerifyKey, onSaveKey, onDownloadModel }: SetupGateProps) {
  const hasKey = useSetupStore((s) => s.hasKey)
  const micPermission = useSetupStore((s) => s.micPermission)
  const setMicPermission = useSetupStore((s) => s.setMicPermission)
  const completeOptional = useSetupStore((s) => s.completeOptional)
  const keyCheck = useSetupStore((s) => s.keyCheck)
  const startKeyCheck = useSetupStore((s) => s.startKeyCheck)
  const resetKeyCheck = useSetupStore((s) => s.resetKeyCheck)
  const modelProgress = useSetupStore((s) => s.modelProgress)
  const modelReady = useSetupStore((s) => s.modelReady)
  const thinker = useThinkerStore((s) => s.status)

  const macStatuses = useMacPermissionsStore((s) => s.statuses)
  const automation = useMacPermissionsStore((s) => s.automation)
  const { refresh: refreshMacPermissions, testAutomation } = useMacPermissions()

  const [key, setKey] = useState('')
  const [asking, setAsking] = useState(false)

  const refreshPermissions = useCallback(async () => {
    const api = bridge()
    if (!api?.getMediaPermission) return
    setMicPermission((await api.getMediaPermission('microphone')) as Permission)
    await refreshMacPermissions()
  }, [setMicPermission, refreshMacPermissions])

  useEffect(() => { void refreshPermissions() }, [refreshPermissions])

  // macOS can grant permissions while the app is open, and the only way to
  // notice is to look again — there is no event for it.
  useEffect(() => {
    const onFocus = () => void refreshPermissions()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshPermissions])

  const askForMic = async () => {
    const api = bridge()
    if (!api?.requestMicrophone) return
    setAsking(true)
    try {
      await api.requestMicrophone()
      await refreshPermissions()
    } finally {
      setAsking(false)
    }
  }

  const handleFix = async (kind: MacPermissionKind) => {
    await macBridge().openPrivacySettings?.(kind)
    await refreshPermissions()
  }

  const handleTest = async (kind: MacPermissionKind) => {
    if (kind === 'automation') {
      await testAutomation()
    }
  }

  const micDone = micPermission === 'granted' || micPermission === 'unknown'
  const micBlocked = micPermission === 'denied' || micPermission === 'restricted'
  const keyDone = hasKey === true

  // Verified in this session, so it can be committed. The daemon only ever
  // stores a key that was proven to work.
  // Checking and saving go over the daemon link. Messages sent while it is not
  // up are queued, but the buttons wait for it anyway: a check that sits in a
  // queue looks exactly like a hung one.
  const linkUp = useConnectionStore((s) => s.link === 'up')
  const canSave = linkUp && keyCheck.ok === true && key.trim().length > 0
  const canCheck = linkUp && !!key.trim() && !keyCheck.pending

  const save = () => {
    onSaveKey(key.trim())
    setKey('')
    resetKeyCheck()
  }

  const screenStatus: MacPermissionStatus = macStatuses?.screen ?? 'unknown'
  const accessibilityStatus: MacPermissionStatus = macStatuses?.accessibility ?? 'unknown'
  const automationStatus: MacPermissionStatus = macStatuses?.automation ?? 'unknown'

  return (
    <div className="setup" role="dialog" aria-modal="true" aria-label="Set up Yuri">
      <div className="setup-card scrollarea">
        <h2 className="viewtitle">Let's get you set up</h2>
        <p className="viewsub">
          Two things and she can hear you. Everything after that is optional.
        </p>

        {/* ---- 1. microphone ---- */}
        <section className="step" data-done={micDone}>
          <StepMark done={micDone} n={1} />
          <div className="step-main">
            <h3>Let her hear you</h3>
            {micDone ? (
              <p className="dim-line">Microphone access granted.</p>
            ) : micBlocked ? (
              <>
                <p className="muted-line">
                  macOS only asks once, and it's been answered — so this has to be switched back
                  on in System Settings. Yuri appears under Privacy &amp; Security → Microphone.
                </p>
                <div className="frow">
                  <button type="button" className="btn primary" onClick={() => bridge()?.openPrivacySettings?.('microphone')}>
                    <Icon name="external" /> Open System Settings
                  </button>
                  <button type="button" className="btn" onClick={() => void refreshPermissions()}>
                    I've done that
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="muted-line">
                  Yuri listens locally and only sends a clip when she thinks you're talking to her.
                </p>
                <div className="frow">
                  <button type="button" className="btn primary" onClick={() => void askForMic()} disabled={asking}>
                    {asking ? <><span className="spinner" /> Waiting…</> : <><Icon name="mic" /> Allow microphone</>}
                  </button>
                </div>
              </>
            )}
          </div>
        </section>

        {/* ---- 2. the key ---- */}
        <section className="step" data-done={keyDone}>
          <StepMark done={keyDone} n={2} />
          <div className="step-main">
            <h3>Give her a Gemini key</h3>
            {keyDone ? (
              <p className="dim-line">Key saved — she's ready to talk.</p>
            ) : (
              <>
                <p className="muted-line">
                  Free from Google AI Studio. The free tier allows about 20 requests a day per
                  model; you can add more accounts later to multiply that.
                </p>
                <div className="frow">
                  <button type="button" className="btn" onClick={() => window.open('https://aistudio.google.com/apikey', '_blank')}>
                    <Icon name="external" /> Get a key
                  </button>
                </div>
                <div className="field">
                  <label htmlFor="setup-key">Paste it here</label>
                  <input
                    id="setup-key"
                    type="password"
                    value={key}
                    autoComplete="off"
                    placeholder="AIza…"
                    onChange={(e) => { setKey(e.target.value); resetKeyCheck() }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return
                      e.preventDefault()
                      if (canSave) save()
                      else if (canCheck) { startKeyCheck(); onVerifyKey(key.trim()) }
                    }}
                  />
                </div>
                <div className="frow">
                  {canSave ? (
                    <button type="button" className="btn primary" onClick={save}>
                      <Icon name="check" /> Save and continue
                    </button>
                  ) : (
                    <button
                      type="button" className="btn primary"
                      disabled={!canCheck}
                      onClick={() => { startKeyCheck(); onVerifyKey(key.trim()) }}
                    >
                      {keyCheck.pending ? <><span className="spinner" /> Checking…</> : 'Check this key'}
                    </button>
                  )}
                </div>
                {!linkUp && <p className="fhint">Waiting for Yuri&apos;s daemon to start…</p>}
                {keyCheck.ok === true && <p className="fok">That key works.</p>}
                {keyCheck.ok === false && <p className="ferror">{keyCheck.error ?? 'That key did not work.'}</p>}
              </>
            )}
          </div>
        </section>

        <div className="rule" />

        {/* ---- optional, never blocking ---- */}
        <h3 className="setup-optional-head">Optional — you can do these any time</h3>

        <section className="step optional">
          <div className="step-main">
            <h3>Let her see and control your Mac</h3>
            <p className="muted-line">
              So she can see what&apos;s on screen, click, type, and automate tools for you.
            </p>
            <div className="rows" style={{ marginTop: 10 }}>
              <PermissionRow
                kind="screen"
                status={screenStatus}
                onFix={handleFix}
              />
              <PermissionRow
                kind="accessibility"
                status={accessibilityStatus}
                onFix={handleFix}
              />
              <PermissionRow
                kind="automation"
                status={automationStatus}
                automation={automation}
                onFix={handleFix}
                onTest={handleTest}
              />
            </div>
            <div className="frow" style={{ marginTop: 14 }}>
              <button type="button" className="btn primary" onClick={completeOptional}>
                Continue
              </button>
              <button type="button" className="btn" onClick={completeOptional}>
                Skip
              </button>
            </div>
          </div>
        </section>

        <section className="step optional">
          <div className="step-main">
            <h3>Let her recognise voices</h3>
            <p className="muted-line">
              A one-time 384 MB download, kept in ~/.yuri/models. Without it she still hears you
              perfectly — she just won't know who is talking.
            </p>
            {modelProgress !== null ? (
              <>
                <div className="meter"><span style={{ width: `${modelProgress}%` }} /></div>
                <div className="metercap"><span>Downloading…</span><span>{modelProgress}%</span></div>
              </>
            ) : modelReady ? (
              <p className="fok">Downloaded — she can tell voices apart.</p>
            ) : (
              <div className="frow">
                <button type="button" className="btn" onClick={onDownloadModel}>Download now</button>
              </div>
            )}
          </div>
        </section>

        <section className="step optional">
          <div className="step-main">
            <h3>Let her think deeply</h3>
            <p className="muted-line">
              Long reasoning and background agents run in opencode. Yuri fetches her own copy the
              first time she needs it, so there is nothing for you to install.
              {thinker.state === 'ready' && ' Already connected.'}
              {thinker.state === 'downloading' && " Getting Yuri's opencode ready…"}
            </p>
          </div>
        </section>
      </div>
    </div>
  )
}

/** Whether the gate should be showing at all. Exported for the shell to ask. */
export function useSetupNeeded(): boolean {
  const hasKey = useSetupStore((s) => s.hasKey)
  const micPermission = useSetupStore((s) => s.micPermission)
  const wasEverShownThisLaunch = useSetupStore((s) => s.wasEverShownThisLaunch)
  const optionalSeen = useSetupStore((s) => s.optionalSeen)
  return shouldShowSetupGate({ hasKey, micPermission, wasEverShownThisLaunch, optionalSeen })
}
