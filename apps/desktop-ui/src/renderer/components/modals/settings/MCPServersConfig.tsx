import { useState } from 'react'
import { Plus, Trash } from 'lucide-react'
import type { MCPServerInfo, MCPServerConfigForm } from '../../../stores/mcp-servers'

interface MCPServersConfigProps {
  servers: MCPServerInfo[]
  onAddServer: (config: Record<string, unknown>) => void
  onRestartServer: (name: string) => void
  onRemoveServer: (name: string) => void
}

export default function MCPServersConfig({ servers, onAddServer, onRestartServer, onRemoveServer }: MCPServersConfigProps) {
  const [formOpen, setFormOpen] = useState(false)
  const emptyForm: MCPServerConfigForm = {
    name: '', transport: 'stdio', command: 'npx', args: '', url: '', headers: '', permissionTier: 'approval', autoStart: true,
  }
  const [form, setForm] = useState<MCPServerConfigForm>(emptyForm)
  const [formMsg, setFormMsg] = useState<string | null>(null)

  /** Parse "Key: Value" lines into a headers object (ignores blank/malformed lines). */
  const parseHeaders = (raw: string): Record<string, string> => {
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

  const handleSubmit = () => {
    if (!form.name.trim()) { setFormMsg('Server name is required'); return }
    const config: Record<string, unknown> = {
      name: form.name.trim(),
      transport: form.transport,
      permissionTier: form.permissionTier,
      autoStart: form.autoStart,
    }
    if (form.transport === 'stdio') {
      config.command = form.command.trim() || 'npx'
      config.args = form.args.trim() ? form.args.trim().split(/\s+/) : []
    } else {
      config.url = form.url.trim()
      const headers = parseHeaders(form.headers)
      if (Object.keys(headers).length > 0) config.headers = headers
    }
    onAddServer(config)
    setForm(emptyForm)
    setFormOpen(false)
    setFormMsg('Server added — connecting...')
    setTimeout(() => setFormMsg(null), 3000)
  }

  return (
    <div className="flex flex-col gap-2.5 border-t border-white/5 pt-5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
          <Plus className="w-3.5 h-3.5 text-cyan-400" /> MCP Servers ({servers.length})
        </span>
        <button
          onClick={() => { setFormOpen(!formOpen); setFormMsg(null) }}
          className="text-[9px] text-cyan-400 hover:text-cyan-300 font-bold tracking-wider flex items-center gap-0.5"
        >
          <Plus className="w-3 h-3" /> {formOpen ? 'CLOSE' : 'ADD SERVER'}
        </button>
      </div>
      <div className="flex flex-col gap-2 max-h-32 overflow-y-auto pr-1">
        {servers.length === 0 ? (
          <div className="p-3 bg-white/[0.01] border border-dashed border-white/5 rounded-xl text-center text-white/20 text-[9px] font-mono">
            No MCP servers connected.
          </div>
        ) : (
          servers.map((sv) => (
            <div key={sv.name} className="flex items-center justify-between p-2 bg-black/40 border border-white/5 rounded-xl text-[10px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full flex-shrink-0 ${
                  sv.status === 'connected' ? 'bg-emerald-400' :
                  sv.status === 'connecting' ? 'bg-amber-400 animate-pulse' :
                  sv.status === 'error' ? 'bg-rose-400' : 'bg-slate-600'
                }`} />
                <span className="font-semibold text-white/80 truncate">{sv.name}</span>
                <span className="text-white/30 text-[8px] uppercase">{sv.transport}</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onRestartServer(sv.name)}
                  className="p-1 rounded bg-white/5 border border-white/5 hover:bg-cyan-500/20 hover:text-cyan-400 text-white/40 transition-all"
                  title="Restart"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                </button>
                <button
                  onClick={() => onRemoveServer(sv.name)}
                  className="p-1 rounded bg-white/5 border border-white/5 hover:bg-rose-500/20 hover:text-rose-400 text-white/40 transition-all"
                  title="Remove"
                >
                  <Trash className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
      {formOpen && (
        <div className="bg-white/[0.01] border border-white/5 p-3 rounded-xl flex flex-col gap-2.5">
          <p className="text-[9.5px] uppercase tracking-wider font-bold text-slate-300">Add MCP Server</p>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text" placeholder="Server name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500 font-mono col-span-2"
            />
            <select
              value={form.transport}
              onChange={(e) => setForm({ ...form, transport: e.target.value as 'stdio' | 'sse' | 'http' })}
              className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
            >
              <option value="stdio">stdio (local)</option>
              <option value="http">HTTP (streamable)</option>
              <option value="sse">SSE (legacy)</option>
            </select>
            <select
              value={form.permissionTier}
              onChange={(e) => setForm({ ...form, permissionTier: e.target.value })}
              className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
            >
              <option value="safe">Safe</option>
              <option value="approval">Requires Approval</option>
              <option value="sensitive">Sensitive</option>
            </select>
            {form.transport === 'stdio' ? (
              <>
                <input
                  type="text" placeholder="Command (e.g. npx)"
                  value={form.command}
                  onChange={(e) => setForm({ ...form, command: e.target.value })}
                  className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500 font-mono"
                />
                <input
                  type="text" placeholder="Args (e.g. @notionhq/mcp-server)"
                  value={form.args}
                  onChange={(e) => setForm({ ...form, args: e.target.value })}
                  className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500 font-mono"
                />
              </>
            ) : (
              <>
                <input
                  type="text"
                  placeholder={form.transport === 'http' ? 'Server URL (e.g. http://localhost:20128/api/mcp/stream)' : 'Server URL (e.g. http://localhost:3100/sse)'}
                  value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                  className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500 font-mono col-span-2"
                />
                <textarea
                  placeholder={'Headers (one per line)\nAuthorization: Bearer sk-…'}
                  value={form.headers}
                  onChange={(e) => setForm({ ...form, headers: e.target.value })}
                  rows={2}
                  className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500 font-mono col-span-2 resize-y"
                />
              </>
            )}
          </div>
          <label className="flex items-center gap-2 text-[10px] text-white/60">
            <input
              type="checkbox"
              checked={form.autoStart}
              onChange={(e) => setForm({ ...form, autoStart: e.target.checked })}
              className="accent-cyan-400"
            />
            Auto-start on connect
          </label>
          <button
            onClick={handleSubmit}
            className="py-1.5 bg-cyan-500 hover:bg-cyan-400 text-black rounded-lg text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 shadow"
          >
            <Plus className="w-3.5 h-3.5" /> Connect MCP Server
          </button>
          {formMsg && <p className="text-[9px] text-emerald-400 font-bold font-mono text-center">{formMsg}</p>}
        </div>
      )}
    </div>
  )
}