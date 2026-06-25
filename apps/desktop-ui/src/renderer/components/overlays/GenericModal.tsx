import { motion, AnimatePresence } from 'motion/react'
import { X } from 'lucide-react'

interface GenericModalProps {
  isOpen: boolean
  onClose: () => void
  title?: string
  children?: React.ReactNode
  type?: 'code' | 'markdown' | 'text'
  content?: string
}

export default function GenericModal({ isOpen, onClose, title, children, type, content }: GenericModalProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          />
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 20 }}
            className="relative w-full max-w-2xl bg-[#0a0a0f] border border-white/10 rounded-2xl shadow-2xl flex flex-col max-h-[85vh] overflow-hidden"
          >
            {title && (
              <div className="flex items-center justify-between p-4 border-b border-white/5 bg-white/[0.02]">
                <h2 className="text-sm font-black tracking-widest uppercase text-cyan-400 font-mono">
                  {title}
                </h2>
                <button
                  onClick={onClose}
                  className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-white/40 hover:text-rose-400 transition-all"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="p-5 flex-1 min-h-0 overflow-y-auto scrollbar-thin text-sm text-white/80 font-sans leading-relaxed">
              {children || (
                <>
                  {type === 'code' ? (
                    <pre className="bg-black/50 p-4 rounded-xl border border-white/5 overflow-x-auto text-xs font-mono text-emerald-400">
                      <code>{content}</code>
                    </pre>
                  ) : type === 'markdown' ? (
                    <div className="prose prose-invert prose-sm max-w-none whitespace-pre-wrap">
                      {content}
                    </div>
                  ) : (
                    <div className="whitespace-pre-wrap">{content}</div>
                  )}
                </>
              )}
            </div>
            <div className="p-4 border-t border-white/5 bg-black/20 flex justify-end">
              <button
                onClick={onClose}
                className="px-5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all uppercase tracking-wider"
              >
                Dismiss
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}