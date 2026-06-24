import { ListChecks, Circle, CircleDot, CheckCircle2, MinusCircle, XCircle } from 'lucide-react'
import { usePlanStore, type PlanStepStatus } from '../../../stores/plan'

const STATUS_ICON: Record<PlanStepStatus, React.ReactNode> = {
  pending: <Circle className="w-3.5 h-3.5 text-white/30 flex-shrink-0" />,
  active: <CircleDot className="w-3.5 h-3.5 text-cyan-400 flex-shrink-0 animate-pulse" />,
  done: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />,
  skipped: <MinusCircle className="w-3.5 h-3.5 text-white/40 flex-shrink-0" />,
  failed: <XCircle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />,
}

export default function PlanWidget() {
  const activePlan = usePlanStore((s) => s.activePlan)

  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex flex-col overflow-hidden shadow-lg">
      <div className="flex items-center justify-between pb-2 border-b border-white/5 mb-3">
        <h3 className="text-xs font-black tracking-widest uppercase text-white/70 flex items-center gap-1.5">
          <ListChecks className="w-4 h-4 text-white/40" />
          Active Plan
        </h3>
      </div>
      {!activePlan || activePlan.status !== 'active' ? (
        <div className="py-4 flex flex-col items-center justify-center text-center bg-black/20 rounded-xl border border-dashed border-white/5">
          <p className="text-xs text-white/40 font-bold">No active plan</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] text-white/70 font-bold">{activePlan.goal}</p>
          <div className="flex flex-col gap-1.5">
            {activePlan.steps.map((step) => (
              <div key={step.id} className="flex items-start gap-1.5 text-[10px]">
                {STATUS_ICON[step.status]}
                <span className={step.status === 'done' ? 'text-white/40 line-through' : 'text-white/70'}>
                  {step.description}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
