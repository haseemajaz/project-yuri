import { useState } from 'react'
import { useAudioStore } from '../../stores/audio'
import { useConnectionStore } from '../../stores/connection'
import { useEngagementStore, type EngagementConfig } from '../../stores/engagement'
import { useMCPServersStore, type MCPServerConfigForm } from '../../stores/mcp-servers'
import { useSettingsStore, type SettingsUpdate } from '../../stores/settings'
import { Icon, Section, Switch } from '../ui'
import { AdvancedSettings, MemoryVaultSettings, ThinkerSettings, VoiceSettings } from './SettingsSections'

interface SettingsViewProps {
  projectDirs: string[]
  onUpdateProjectDirs: (dirs: string[]) => void
  onUpdateEngagement: (config: EngagementConfig) => void
  onUpdateSettings: (update: SettingsUpdate) => void
  onMcpAddServer: (config: Record<string, unknown>) => void
  onSend: (msg: Record<string, unknown>) => void
}

const EMPTY_MCP: MCPServerConfigForm = {
  name: '', transport: 'stdio', command: 'npx', args: '', url: '', headers: '',
  permissionTier: 'approval', autoStart: true,
}

/** Parse "Key: Value" lines into a headers object (blank/malformed lines ignored). */
function parseHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (key && value) headers[key] = value
  }
  return headers
}

export default function SettingsView({
  projectDirs, onUpdateProjectDirs, onUpdateEngagement, onUpdateSettings, onMcpAddServer, onSend,
}: SettingsViewProps) {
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

  const daemonError = useConnectionStore((s) => s.error)
  const engagement = useEngagementStore((s) => s.config)
  const servers = useMCPServersStore((s) => s.servers)

  const [dir, setDir] = useState('')
  const [dirMsg, setDirMsg] = useState<string | null>(null)
  const [mcp, setMcp] = useState<MCPServerConfigForm>(EMPTY_MCP)
  const [mcpMsg, setMcpMsg] = useState<string | null>(null)
  const [mcpErr, setMcpErr] = useState<string | null>(null)

  const windowSec = Math.round(engagement.windowMs / 1000)

  const addDir = () => {
    const trimmed = dir.trim()
    if (!trimmed) { setDirMsg(null); return }
    if (projectDirs.includes(trimmed)) { setDirMsg('Already added.'); return }
    onUpdateProjectDirs([...projectDirs, trimmed])
    setDir('')
    setDirMsg('Added — saved to config.')
    setTimeout(() => setDirMsg(null), 2500)
  }

  const addMcp = () => {
    if (!mcp.name.trim()) { setMcpErr('A name is required.'); return }
    if (servers.some((s) => s.name === mcp.name.trim())) { setMcpErr('A server with that name is already connected.'); return }
    setMcpErr(null)
    const config: Record<string, unknown> = {
      name: mcp.name.trim(),
      transport: mcp.transport,
      permissionTier: mcp.permissionTier,
      autoStart: mcp.autoStart,
    }
    if (mcp.transport === 'stdio') {
      config.command = mcp.command.trim() || 'npx'
      config.args = mcp.args.trim() ? mcp.args.trim().split(/\s+/) : []
    } else {
      config.url = mcp.url.trim()
      const headers = parseHeaders(mcp.headers)
      if (Object.keys(headers).length > 0) config.headers = headers
    }
    onMcpAddServer(config)
    setMcp(EMPTY_MCP)
    setMcpMsg('Connecting…')
    setTimeout(() => setMcpMsg(null), 3000)
  }

  return (
    <>
      <h2 className="viewtitle">Settings</h2>
      <p className="viewsub">Everything here saves as you change it.</p>

      {settings
        ? <VoiceSettings settings={settings} onSave={onUpdateSettings} />
        : (
          <Section title="Her voice">
            <p className="fhint" style={{ marginTop: 0 }}>Waiting for Yuri&apos;s daemon to send her settings…</p>
          </Section>
        )}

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

          <Switch
            id="passive"
            title="Remember what isn't for her"
            sub="Transcribe speech not addressed to her — you talking to someone else — for context. She never replies to it, only remembers."
            checked={engagement.capturePassive}
            onChange={(capturePassive) => onUpdateEngagement({ ...engagement, capturePassive })}
          />
        </div>
      </Section>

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

      {settings && <ThinkerSettings settings={settings} onSave={onUpdateSettings} onSend={onSend} />}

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

      <Section
        title="Connect an MCP server"
        count={servers.length > 0 ? `${servers.length} connected` : undefined}
        note="Connected servers, their tools and their status live in the Tools view."
      >
        <div className="field">
          <label htmlFor="mcp-name">Name</label>
          <input
            id="mcp-name" type="text" value={mcp.name}
            onChange={(e) => setMcp({ ...mcp, name: e.target.value })}
            placeholder="notion"
          />
        </div>

        <div className="fgrid">
          <div className="field">
            <label htmlFor="mcp-transport">Transport</label>
            <div className="selwrap">
              <select
                id="mcp-transport" value={mcp.transport}
                onChange={(e) => setMcp({ ...mcp, transport: e.target.value as MCPServerConfigForm['transport'] })}
              >
                <option value="stdio">stdio (local process)</option>
                <option value="http">HTTP (streamable)</option>
                <option value="sse">SSE (legacy)</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="mcp-tier">Permission</label>
            <div className="selwrap">
              <select
                id="mcp-tier" value={mcp.permissionTier}
                onChange={(e) => setMcp({ ...mcp, permissionTier: e.target.value })}
              >
                <option value="safe">Safe — no asking</option>
                <option value="approval">Ask first</option>
                <option value="sensitive">Sensitive</option>
              </select>
            </div>
          </div>
        </div>

        {mcp.transport === 'stdio' ? (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="mcp-cmd">Command</label>
              <input
                id="mcp-cmd" type="text" value={mcp.command}
                onChange={(e) => setMcp({ ...mcp, command: e.target.value })}
                placeholder="npx"
              />
            </div>
            <div className="field">
              <label htmlFor="mcp-args">Arguments</label>
              <input
                id="mcp-args" type="text" value={mcp.args}
                onChange={(e) => setMcp({ ...mcp, args: e.target.value })}
                placeholder="@notionhq/mcp-server"
              />
            </div>
          </div>
        ) : (
          <>
            <div className="field">
              <label htmlFor="mcp-url">URL</label>
              <input
                id="mcp-url" type="text" value={mcp.url}
                onChange={(e) => setMcp({ ...mcp, url: e.target.value })}
                placeholder={mcp.transport === 'http'
                  ? 'http://localhost:20128/api/mcp/stream'
                  : 'http://localhost:3100/sse'}
              />
            </div>
            <div className="field">
              <label htmlFor="mcp-headers">Headers</label>
              <textarea
                id="mcp-headers" value={mcp.headers} rows={2}
                onChange={(e) => setMcp({ ...mcp, headers: e.target.value })}
                placeholder={'One per line\nAuthorization: Bearer sk-…'}
              />
            </div>
          </>
        )}

        <div className="rows">
          <Switch
            id="mcp-auto" title="Start on connect"
            checked={mcp.autoStart}
            onChange={(autoStart) => setMcp({ ...mcp, autoStart })}
          />
        </div>

        <div className="frow">
          <button type="button" className="btn primary" onClick={addMcp} disabled={!mcp.name.trim()}>
            <Icon name="plus" /> Connect
          </button>
        </div>
        {mcpErr && <p className="ferror">{mcpErr}</p>}
        {mcpMsg && <p className="fok">{mcpMsg}</p>}
      </Section>

      <Section title="Memory vault">
        <MemoryVaultSettings onSend={onSend} />
      </Section>

      {settings && <AdvancedSettings settings={settings} onSave={onUpdateSettings} />}

      {daemonError && (
        <Section title="Last problem">
          <p className="ferror" style={{ marginTop: 0 }}>{daemonError}</p>
        </Section>
      )}
    </>
  )
}
