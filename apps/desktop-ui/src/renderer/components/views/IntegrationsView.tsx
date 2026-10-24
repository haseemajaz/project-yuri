import { useState } from 'react'
import {
  CATEGORIES, CATEGORY_LABELS, categoryCounts, isSetUp, useIntegrationsStore, visibleConnectors,
  type ConnectorViewUI,
} from '../../stores/integrations'
import { Icon } from '../ui'
import { ConnectorLogo, STATUS } from './connector-ui'
import ConnectorPanel from './ConnectorPanel'
import AddConnectorForm from './AddConnectorForm'

interface IntegrationsViewProps {
  /** The daemon link (sendRawJSON). */
  onSend: (msg: Record<string, unknown>) => void
}

function Card({ c, onOpen }: { c: ConnectorViewUI; onOpen: () => void }) {
  const st = STATUS[c.status]
  return (
    <button type="button" className="intg-card" onClick={onOpen} title={c.manifest.description}>
      <ConnectorLogo name={c.manifest.name} logo={c.logo} />
      <span className="intg-text">
        <span className="intg-name">{c.manifest.name}</span>
        <span className="intg-desc">{c.manifest.description}</span>
      </span>
      {/* A set-up connector says how it is doing on either tab; `+` is only for one not yet added. */}
      {isSetUp(c) ? (
        <span className={`intg-state ${st.tone}`}>
          <span className={`dotmark ${st.tone}`} aria-hidden="true" />
          {st.label}
        </span>
      ) : (
        <span className="intg-add" aria-label="Add"><Icon name="plus" size={16} /></span>
      )}
    </button>
  )
}

/**
 * Integrations: the platforms Yuri and her agents can use (Slack, GitHub, …).
 * Zoey's layout — search, Browse / Connected, category chips, a card grid — in
 * Yuri's tokens. A card opens the connector's panel; the last Browse card adds
 * a custom one. All state comes from the daemon's `connectors_state`.
 */
export default function IntegrationsView({ onSend }: IntegrationsViewProps) {
  const connectors = useIntegrationsStore((s) => s.connectors)
  const tab = useIntegrationsStore((s) => s.tab)
  const category = useIntegrationsStore((s) => s.category)
  const query = useIntegrationsStore((s) => s.query)
  const selectedId = useIntegrationsStore((s) => s.selectedId)
  const { setTab, setCategory, setQuery, select } = useIntegrationsStore.getState()
  const [adding, setAdding] = useState(false)
  /** The custom connector whose edit form is open (its panel is closed meanwhile). */
  const [editingId, setEditingId] = useState<string | null>(null)

  // Counts follow the tab, so a chip never promises cards the grid will not show.
  const inTab = tab === 'connected' ? connectors.filter(isSetUp) : connectors
  const counts = categoryCounts(inTab)
  const connectedCount = connectors.filter(isSetUp).length
  const cards = visibleConnectors({ connectors, tab, category, query })
  const selected = connectors.find((c) => c.manifest.id === selectedId) ?? null
  const editing = connectors.find((c) => c.manifest.id === editingId && c.manifest.custom) ?? null
  const chips = ['all', ...CATEGORIES.filter((k) => (counts[k] ?? 0) > 0)]

  return (
    <>
      <header className="viewhead">
        <h2 className="viewtitle">Integrations</h2>
        <p className="viewsub">Connect your platforms — Yuri and her agents can use them.</p>
      </header>

      <div className="intg-bar">
        <label className="intg-search">
          <Icon name="search" size={14} />
          <input
            type="search"
            placeholder="Search integrations…"
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search integrations"
          />
        </label>
        <div className="ptabs" role="tablist" aria-label="Integrations">
          <button type="button" role="tab" aria-selected={tab === 'browse'} onClick={() => setTab('browse')}>Browse</button>
          <button type="button" role="tab" aria-selected={tab === 'connected'} onClick={() => setTab('connected')}>
            Connected ({connectedCount})
          </button>
        </div>
      </div>

      <div className="chips intg-chips" role="group" aria-label="Categories">
        {chips.map((k) => (
          <button
            key={k} type="button" className="chip" data-on={category === k}
            onClick={() => setCategory(k)}
          >
            {k === 'all' ? 'All' : CATEGORY_LABELS[k as keyof typeof CATEGORY_LABELS]}
            <span className="intg-chip-n">{counts[k] ?? 0}</span>
          </button>
        ))}
      </div>

      {connectors.length === 0 ? (
        <div className="empty">
          <b>No integrations yet</b>
          They appear once the daemon answers. If they never do, the Activity view says why.
        </div>
      ) : (
        <>
          {cards.length === 0 && (
            <div className="empty intg-none">
              <b>{tab === 'connected' && connectedCount === 0 ? 'Nothing connected yet' : 'No matches'}</b>
              {tab === 'connected' && connectedCount === 0
                ? 'Pick one under Browse to connect it.'
                : 'Try another search or category.'}
            </div>
          )}
          <div className="intg-grid">
            {cards.map((c) => <Card key={c.manifest.id} c={c} onOpen={() => select(c.manifest.id)} />)}
            {tab === 'browse' && (
              <button type="button" className="intg-card intg-card-new" onClick={() => setAdding(true)}>
                <span className="intg-logo initial" aria-hidden="true"><Icon name="plus" size={18} /></span>
                <span className="intg-text">
                  <span className="intg-name">Add custom connector</span>
                  <span className="intg-desc">Any MCP server, remote or local.</span>
                </span>
              </button>
            )}
          </div>
        </>
      )}

      {selected && (
        <ConnectorPanel
          c={selected} onSend={onSend} onClose={() => select(null)}
          onEdit={() => { setEditingId(selected.manifest.id); select(null) }}
        />
      )}
      {editing && (
        <AddConnectorForm
          key={editing.manifest.id}
          editing={editing}
          onSend={onSend}
          // Back to its panel either way.
          onClose={() => { setEditingId(null); select(editing.manifest.id) }}
          onAdded={(id) => { setEditingId(null); select(id) }}
        />
      )}
      {adding && (
        <AddConnectorForm
          onSend={onSend}
          onClose={() => setAdding(false)}
          onAdded={(id) => { setAdding(false); select(id) }}
        />
      )}
    </>
  )
}
