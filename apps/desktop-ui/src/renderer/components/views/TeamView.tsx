import { useState, useEffect } from 'react'
import {
  type SpecialistUI,
  useSpecialistsStore,
} from '../../stores/specialists'
import { useConnectionStore } from '../../stores/connection'
import LiveTab from './team/LiveTab'
import SpecialistsTab from './team/SpecialistsTab'
import AgentsTab from './team/AgentsTab'
import HistoryTab from './team/HistoryTab'
import DecisionsTab from './team/DecisionsTab'
import RulesTab from './team/RulesTab'
import SpecialistForm from './SpecialistForm'
import { offerToPrefill, type SpecialistPrefillUI, type SpecialistImportSourceUI } from '../../lib/team/imports'
import type { SpecialistImportUI } from '../../stores/specialists'

export type TeamTab = 'live' | 'specs' | 'agents' | 'history' | 'decisions' | 'rules'

export interface TeamViewProps {
  onSend: (msg: Record<string, unknown>) => void
  projectDirs: string[]
}

export default function TeamView({ onSend, projectDirs }: TeamViewProps) {
  const [tab, setTab] = useState<TeamTab>('live')
  const [formOpen, setFormOpen] = useState(false)
  const [editingSpecialist, setEditingSpecialist] = useState<SpecialistUI | undefined>(undefined)
  const [importPrefill, setImportPrefill] = useState<SpecialistPrefillUI | undefined>(undefined)
  const [importSource, setImportSource] = useState<SpecialistImportSourceUI | undefined>(undefined)

  const link = useConnectionStore((s) => s.link)
  const linkUp = link === 'up'
  const markChangesSeen = useSpecialistsStore((s) => s.markChangesSeen)
  const specialists = useSpecialistsStore((s) => s.specialists)
  const liveDecisions = useSpecialistsStore((s) => s.liveDecisions)
  const decisionsSeenAt = useSpecialistsStore((s) => s.decisionsSeenAt)
  const markDecisionsSeen = useSpecialistsStore((s) => s.markDecisionsSeen)
  const unseenDecisions = liveDecisions.filter((row) => row.at > decisionsSeenAt).length

  // Mark changes seen when viewing the specialists tab
  useEffect(() => {
    if (tab === 'specs') {
      markChangesSeen()
      onSend({ type: 'mark_specialist_changes_seen' })
    }
  }, [tab, markChangesSeen, onSend])

  useEffect(() => {
    if (tab !== 'decisions') return
    const currentSeenAt = useSpecialistsStore.getState().decisionsSeenAt
    const upTo = Math.max(...liveDecisions.map((row) => row.at), currentSeenAt)
    markDecisionsSeen(upTo)
    onSend({ type: 'mark_decisions_seen', upTo })
  }, [tab, liveDecisions, markDecisionsSeen, onSend])

  const handleOpenNew = () => {
    setEditingSpecialist(undefined)
    setImportPrefill(undefined)
    setImportSource(undefined)
    setFormOpen(true)
  }

  const handleOpenEdit = (s: SpecialistUI) => {
    setEditingSpecialist(s)
    setImportPrefill(undefined)
    setImportSource(undefined)
    setFormOpen(true)
  }

  const handleReviewImport = (offer: SpecialistImportUI, specialist?: SpecialistUI) => {
    const mapped = offerToPrefill(offer)
    setEditingSpecialist(specialist)
    setImportPrefill(mapped)
    setImportSource(mapped.source)
    setFormOpen(true)
  }

  const handleOpenSpecialistsTabWith = (specialistId: string) => {
    const s = specialists.find((spec) => spec.id === specialistId)
    setTab('specs')
    if (s) {
      setEditingSpecialist(s)
      setFormOpen(true)
    }
  }

  // The run drawer asks for a specialist by id; open it here once the roster has it.
  const editRequest = useSpecialistsStore((s) => s.editRequest)
  useEffect(() => {
    if (!editRequest || !specialists.some((spec) => spec.id === editRequest)) return
    useSpecialistsStore.getState().requestEdit(null)
    handleOpenSpecialistsTabWith(editRequest)
  }, [editRequest, specialists]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleCloseForm = () => {
    setFormOpen(false)
    setEditingSpecialist(undefined)
    setImportPrefill(undefined)
    setImportSource(undefined)
  }

  return (
    <div id="team">
      <header className="viewhead">
        <h2 className="viewtitle">Team</h2>
        <p className="viewsub">Specialists Yuri hands work to, and everyone working for her right now.</p>
      </header>

      <div className="ptabs" role="tablist" aria-label="Team tabs">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'live'}
          onClick={() => setTab('live')}
        >
          Live
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'specs'}
          onClick={() => setTab('specs')}
        >
          Specialists
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'agents'}
          onClick={() => setTab('agents')}
        >
          Agents
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          onClick={() => setTab('history')}
        >
          History
        </button>
        <button type="button" role="tab" aria-selected={tab === 'decisions'} onClick={() => setTab('decisions')}>
          Decisions{unseenDecisions > 0 && <span className="tm-unseen-badge">{unseenDecisions}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'rules'} onClick={() => setTab('rules')}>
          Rules
        </button>
      </div>

      <div style={{ marginTop: 16 }}>
        {tab === 'live' && (
          <LiveTab
            onSend={onSend}
            onOpenSpecialistsTabWith={handleOpenSpecialistsTabWith}
          />
        )}
        {tab === 'specs' && (
          <SpecialistsTab
            onNewSpecialist={handleOpenNew}
            onEditSpecialist={handleOpenEdit}
            onSend={onSend}
            linkUp={linkUp}
            onReviewImport={handleReviewImport}
          />
        )}
        {tab === 'agents' && <AgentsTab onSend={onSend} linkUp={linkUp} />}
        {tab === 'history' && <HistoryTab onSend={onSend} linkUp={linkUp} />}
        {tab === 'decisions' && <DecisionsTab onSend={onSend} linkUp={linkUp} />}
        {tab === 'rules' && <RulesTab onSend={onSend} linkUp={linkUp} />}
      </div>

      {formOpen && (
        <SpecialistForm
          key={editingSpecialist?.id ?? (importSource?.path ?? 'new')}
          editing={editingSpecialist}
          prefill={importPrefill}
          source={importSource}
          projectDirs={projectDirs}
          onSend={onSend}
          onClose={handleCloseForm}
        />
      )}
    </div>
  )
}
