import { useState } from 'react'
import { useAppearanceStore } from '../../stores/appearance'
import { useAudioStore } from '../../stores/audio'
import { useConnectionStore } from '../../stores/connection'
import { SPEAKER_THRESHOLD, useEngagementStore, type EngagementConfig } from '../../stores/engagement'
import { useSettingsStore, type SettingsUpdate } from '../../stores/settings'
import { loadArea, saveArea, type SettingsArea } from '../../lib/settings-areas'
import { Icon, Section, Switch } from '../ui'
import { AdvancedSettings, AwarenessSettings, LessonsSettings, MemoryVaultSettings, NotchSettingsSection, BrainSettings, VoiceSettings } from './SettingsSections'
import { PermissionsSettings } from './PermissionsSettings'
import { SettingsNav } from './SettingsNav'
import VoiceTeach from './VoiceTeach'
import KnownVoices from './KnownVoices'

interface SettingsViewProps {
  projectDirs: string[]
  onUpdateProjectDirs: (dirs: string[]) => void
  onUpdateEngagement: (config: EngagementConfig) => void
  onUpdateSettings: (update: SettingsUpdate) => void
  onSend: (msg: Record<string, unknown>) => void
}

export default function SettingsView({
  projectDirs, onUpdateProjectDirs, onUpdateEngagement, onUpdateSettings, onSend,
}: SettingsViewProps) {
  const [currentArea, setCurrentArea] = useState<SettingsArea>(() => loadArea())

  const handleSelectArea = (area: SettingsArea) => {
    setCurrentArea(area)
    saveArea(area)
  }

  const settings = useSettingsStore((s) => s.settings)
  const micFilterEcho = useAudioStore((s) => s.micFilterEcho)
  const setMicFilterEcho = useAudioStore((s) => s.setMicFilterEcho)
  const micFilterNoise = useAudioStore((s) => s.micFilterNoise)
  const setMicFilterNoise = useAudioStore((s) => s.setMicFilterNoise)
  const micFilterGain = useAudioStore((s) => s.micFilterGain)
  const setMicFilterGain = useAudioStore((s) => s.setMicFilterGain)
  const wakeWordEnabled = useAudioStore((s) => s.wakeWordEnabled)
  const setWakeWordEnabled = useAudioStore((s) => s.setWakeWordEnabled)
  const wakeWordStatus = useAudioStore((s) => s.wakeWordStatus)
  const wakeWordError = useAudioStore((s) => s.wakeWordError)

  const avatar = useAppearanceStore((s) => s.avatar)
  const setAvatar = useAppearanceStore((s) => s.setAvatar)

  const daemonError = useConnectionStore((s) => s.error)
  const engagement = useEngagementStore((s) => s.config)

  const [dir, setDir] = useState('')
  const [dirMsg, setDirMsg] = useState<string | null>(null)
  /** Known voices → Train / Retrain, handed to the Teach panel. */
  const [trainFor, setTrainFor] = useState<{ id: string; n: number } | null>(null)

  const windowSec = Math.round(engagement.windowMs / 1000)
  const speakerThreshold = engagement.speakerId.matchThreshold ?? SPEAKER_THRESHOLD.default

  const addDir = () => {
    const trimmed = dir.trim()
    if (!trimmed) { setDirMsg(null); return }
    if (projectDirs.includes(trimmed)) { setDirMsg('Already added.'); return }
    onUpdateProjectDirs([...projectDirs, trimmed])
    setDir('')
    setDirMsg('Added — saved to config.')
    setTimeout(() => setDirMsg(null), 2500)
  }

  return (
    <>
      <header className="viewhead">
        <h2 className="viewtitle">Settings</h2>
        <p className="viewsub">Everything here saves as you change it.</p>
      </header>

      <div className="settings-layout">
        <SettingsNav currentArea={currentArea} onSelectArea={handleSelectArea} />

        <div className="settings-content">
          {currentArea === 'voice' && (
            <>
              <div id="settings-voice">
                {settings
                  ? <VoiceSettings settings={settings} onSave={onUpdateSettings} />
                  : (
                    <Section title="Her voice">
                      <p className="fhint" style={{ marginTop: 0 }}>Waiting for Yuri&apos;s daemon to send her settings…</p>
                    </Section>
                  )}
              </div>

              <div id="settings-wake-word">
                <Section title="Wake word">
                  <div className="rows">
                    <Switch
                      id="wakeword"
                      title='Wake on "Hey Yuri"'
                      sub="While she is asleep, your machine does a cheap energy check and sends a short clip to the daemon to confirm the phrase. Needs mic permission and the daemon running."
                      checked={wakeWordEnabled}
                      onChange={setWakeWordEnabled}
                    />
                  </div>
                  {wakeWordEnabled && (
                    <p className={wakeWordStatus === 'error' ? 'ferror' : 'fok'}>
                      {wakeWordStatus === 'loading' && 'Arming the microphone…'}
                      {wakeWordStatus === 'listening' && 'Listening for "Hey Yuri".'}
                      {wakeWordStatus === 'idle' && 'Idle — arms itself when she goes to sleep.'}
                      {wakeWordStatus === 'error' && (wakeWordError ?? 'Wake word is not active.')}
                    </p>
                  )}
                </Section>
              </div>

              <div id="settings-engagement">
                <Section
                  title="How she knows you're talking to her"
                  note="The gate is what keeps her off the free tier's daily quota. Turning it off means she answers every utterance."
                >
                  <div className="rows">
                    <Switch
                      id="gate"
                      title="Use the engagement gate"
                      sub="On: she decides whether an utterance was addressed to her. Off: open mic — she replies to everything, with no gate check and no gate quota."
                      checked={engagement.gateEnabled}
                      onChange={(gateEnabled) => onUpdateEngagement({ ...engagement, gateEnabled })}
                    />

                    {engagement.gateEnabled && (
                      <>
                        <div className="field" style={{ marginBottom: 0 }}>
                          <span className="flabel">Activation mode</span>
                          <div className="seg" role="group" aria-label="Activation mode">
                            <button
                              type="button"
                              aria-pressed={engagement.gateMode === 'classifier'}
                              onClick={() => onUpdateEngagement({ ...engagement, gateMode: 'classifier' })}
                            >
                              Always listening
                            </button>
                            <button
                              type="button"
                              aria-pressed={engagement.gateMode === 'wakeword'}
                              onClick={() => onUpdateEngagement({ ...engagement, gateMode: 'wakeword' })}
                            >
                              Her name only
                            </button>
                            <button
                              type="button"
                              aria-pressed={engagement.gateMode === 'continuous'}
                              onClick={() => onUpdateEngagement({ ...engagement, gateMode: 'continuous' })}
                            >
                              Live conversation
                            </button>
                          </div>
                          <span className="fhint">
                            {engagement.gateMode === 'classifier'
                              ? 'Smarter, but spends a classifier call on each utterance.'
                              : engagement.gateMode === 'continuous'
                                ? 'Fastest back-and-forth: your voice streams straight to her and she decides when you have finished. No gate quota, but she answers everything she hears — best when you are alone. Switching reconnects her voice.'
                                : 'Cheapest. Say "Hey Yuri" to start; she keeps answering follow-ups for the window below, then waits for her name again.'}
                          </span>
                        </div>

                        {engagement.gateMode !== 'continuous' && (
                        <div className="field" style={{ marginBottom: 0 }}>
                          <label htmlFor="window">
                            Follow-up window <span className="mono" style={{ color: 'var(--acc)' }}>{windowSec}s</span>
                          </label>
                          <input
                            id="window" type="range" min={5} max={60} step={5} value={windowSec}
                            onChange={(e) => onUpdateEngagement({ ...engagement, windowMs: Number(e.target.value) * 1000 })}
                          />
                          <span className="fhint">
                            After you address her, she keeps answering follow-ups without a fresh "Yuri" for this long.
                          </span>
                        </div>
                        )}
                      </>
                    )}

                    <div className="field" style={{ marginBottom: 0 }}>
                      <span className="flabel">Interrupting her</span>
                      <div className="seg" role="group" aria-label="Interrupting her">
                        {(['auto', 'on', 'off'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={(engagement.bargeIn ?? 'auto') === mode}
                            onClick={() => onUpdateEngagement({ ...engagement, bargeIn: mode })}
                          >
                            {mode === 'auto' ? 'On headphones' : mode === 'on' ? 'Always' : 'Never'}
                          </button>
                        ))}
                      </div>
                      <span className="fhint">
                        {(engagement.bargeIn ?? 'auto') === 'auto'
                          ? 'Talk over her and she stops — but only when her voice is in your headphones. Through speakers she would hear herself and cut herself off.'
                          : engagement.bargeIn === 'on'
                            ? 'Talk over her and she stops, even on speakers. If she keeps stopping mid-sentence for no reason, she is hearing herself — switch back.'
                            : 'She always finishes what she is saying; the mic waits until she is done.'}
                      </span>
                    </div>

                    <Switch
                      id="speakerid"
                      title="Recognise speakers"
                      sub="She builds a voiceprint per person and keeps a profile for each returning voice. Off treats everyone as one user."
                      checked={engagement.speakerId.enabled}
                      onChange={(enabled) => onUpdateEngagement({
                        ...engagement, speakerId: { ...engagement.speakerId, enabled },
                      })}
                    />

                    {engagement.speakerId.enabled && (
                      <>
                        <div className="field" style={{ marginBottom: 0 }}>
                          <label htmlFor="speaker-threshold">
                            Voice match <span className="mono" style={{ color: 'var(--acc)' }}>{speakerThreshold.toFixed(2)}</span>
                          </label>
                          <input
                            id="speaker-threshold" type="range"
                            min={SPEAKER_THRESHOLD.min} max={SPEAKER_THRESHOLD.max} step={0.01} value={speakerThreshold}
                            onChange={(e) => onUpdateEngagement({
                              ...engagement, speakerId: { ...engagement.speakerId, matchThreshold: Number(e.target.value) },
                            })}
                          />
                          <span className="fhint">
                            How alike a voice must sound before she says it is someone she knows. Lower if she
                            keeps meeting you as a new "Someone"; raise it if she mixes two people up.
                            Default {SPEAKER_THRESHOLD.default.toFixed(2)}.
                          </span>
                        </div>

                        <Switch
                          id="saveclips"
                          title="Keep voice clips for tuning"
                          sub="Saves each clip she identifies, with her guess, in ~/.yuri/voice-clips for 14 days. Only on this Mac. Use them with speaker-eval to pick the right match level."
                          checked={engagement.speakerId.saveClips === true}
                          onChange={(saveClips) => onUpdateEngagement({
                            ...engagement, speakerId: { ...engagement.speakerId, saveClips },
                          })}
                        />
                      </>
                    )}

                    <Switch
                      id="passive"
                      title="Remember what isn't for her"
                      sub="Transcribe speech not addressed to her — you talking to someone else — for context. She never replies to it, only remembers."
                      checked={engagement.capturePassive}
                      onChange={(capturePassive) => onUpdateEngagement({ ...engagement, capturePassive })}
                    />
                  </div>
                </Section>
              </div>

              <div id="settings-voices">
                <Section
                  title="Known voices"
                  note="Who she recognises by voice, and how well. Training stays on this Mac."
                >
                  <div className="rows">
                    {engagement.speakerId.enabled ? (
                      <>
                        <KnownVoices onSend={onSend} onTrain={(id) => setTrainFor((t) => ({ id, n: (t?.n ?? 0) + 1 }))} />
                        <VoiceTeach onSend={onSend} startFor={trainFor} />
                      </>
                    ) : (
                      <p className="fhint" style={{ marginTop: 0 }}>
                        Turn on Recognise speakers above and she will start telling voices apart.
                      </p>
                    )}
                  </div>
                </Section>
              </div>

              <div id="settings-mic-pipeline">
                <Section title="Microphone pipeline">
                  <div className="rows">
                    <Switch
                      id="echo" title="Echo cancellation"
                      sub="Filters her own voice back out of your mic."
                      checked={micFilterEcho} onChange={setMicFilterEcho}
                    />
                    <Switch
                      id="noise" title="Noise suppression"
                      sub="Filters steady ambient hum."
                      checked={micFilterNoise} onChange={setMicFilterNoise}
                    />
                    <Switch
                      id="gain" title="Auto gain control"
                      sub="Levels your volume so a quiet voice still reaches her."
                      checked={micFilterGain} onChange={setMicFilterGain}
                    />
                  </div>
                </Section>
              </div>
            </>
          )}

          {currentArea === 'brain' && (
            <>
              <div id="settings-brain">
                {settings && <BrainSettings settings={settings} onSave={onUpdateSettings} onSend={onSend} />}
              </div>

              <div id="settings-project-dirs">
                <Section
                  title="Project directories"
                  count={projectDirs.length > 0 ? `${projectDirs.length}` : undefined}
                  note="Where her thinker is allowed to look when you ask about your code."
                >
                  {projectDirs.length > 0 && (
                    <div className="rows" style={{ marginBottom: 10 }}>
                      {projectDirs.map((d) => (
                        <div key={d} className="row tight">
                          <div className="row-main">
                            <div className="row-title mono" style={{ fontWeight: 400 }}>{d}</div>
                          </div>
                          <button
                            type="button" className="iconbtn danger"
                            onClick={() => onUpdateProjectDirs(projectDirs.filter((x) => x !== d))}
                            aria-label={`Remove ${d}`} title="Remove"
                          >
                            <Icon name="trash" size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="dir">Add a directory</label>
                    <input
                      id="dir" type="text" value={dir}
                      onChange={(e) => setDir(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDir() } }}
                      placeholder="~/Projects"
                    />
                  </div>
                  <div className="frow" style={{ marginTop: 0 }}>
                    <button type="button" className="btn" onClick={addDir} disabled={!dir.trim()}>
                      <Icon name="plus" /> Add
                    </button>
                  </div>
                  {dirMsg && <p className="fok">{dirMsg}</p>}
                </Section>
              </div>

              <div id="settings-memory-vault">
                <Section title="Memory vault">
                  <MemoryVaultSettings onSend={onSend} />
                </Section>
              </div>

              <div id="settings-awareness">
                <Section title="Awareness" note="What she notices around you. Nothing leaves this Mac.">
                  {settings && <AwarenessSettings settings={settings} onSave={onUpdateSettings} />}
                </Section>
              </div>

              <div id="settings-lessons">
                <Section title="What I've learned" note="From your corrections and how her offers landed. The best of these go into her prompt.">
                  <LessonsSettings onSend={onSend} />
                </Section>
              </div>
            </>
          )}

          {currentArea === 'permissions' && (
            <PermissionsSettings />
          )}

          {currentArea === 'appearance' && (
            <>
              <div id="settings-appearance">
                <Section title="Appearance" note="How Yuri looks on screen. Applies at once, in every window.">
                  <div className="field" style={{ marginBottom: 0 }}>
                    <span className="flabel">Her body</span>
                    <div className="seg" role="group" aria-label="Her body">
                      <button type="button" aria-pressed={avatar === 'orb'} onClick={() => setAvatar('orb')}>
                        Orb
                      </button>
                      <button type="button" aria-pressed={avatar === 'mochi'} onClick={() => setAvatar('mochi')}>
                        Mochi
                      </button>
                      <button type="button" aria-pressed={avatar === 'peach'} onClick={() => setAvatar('peach')}>
                        Mochi Peach
                      </button>
                    </div>
                    <p className="fhint">
                      {avatar === 'orb' && 'A particle cloud that changes form and colour with what she is doing.'}
                      {avatar === 'mochi' && 'A soft companion with a face: she sleeps, listens, thinks and talks, follows your pointer, and hops when you poke her.'}
                      {avatar === 'peach' && 'Mochi in peach, with a scene for each thing she does: a chat bubble while you talk, a thought cloud, a magnifier while a tool runs, an equaliser while she speaks, an hourglass when something needs you, and a check when a task is done.'}
                    </p>
                  </div>
                </Section>
              </div>

              <div id="settings-notch">
                <NotchSettingsSection />
              </div>

              <div id="settings-advanced">
                {settings && <AdvancedSettings settings={settings} onSave={onUpdateSettings} />}
              </div>

              {daemonError && (
                <div id="settings-last-problem">
                  <Section title="Last problem">
                    <p className="ferror" style={{ marginTop: 0 }}>{daemonError}</p>
                  </Section>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}
