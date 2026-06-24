interface TabNavigationProps {
  activeTab: 'core' | 'utilities' | 'intelligence'
  onTabChange: (tab: 'core' | 'utilities' | 'intelligence') => void
}

export default function TabNavigation({ activeTab, onTabChange }: TabNavigationProps) {
  const tabs = ['utilities', 'core', 'intelligence'] as const

  return (
    <div className="flex lg:hidden justify-center z-10 px-2 mt-4">
      <div className="bg-white/[0.02] border border-white/5 rounded-xl p-0.5 flex gap-0.5 w-full max-w-sm">
        {tabs.map((tab) => (
          <button
            key={tab}
            onClick={() => onTabChange(tab)}
            className={`flex-1 text-center py-2 rounded-lg text-[9px] uppercase font-mono tracking-widest font-black transition-all ${
              activeTab === tab
                ? 'bg-white/10 text-cyan-400 border border-white/5 shadow-inner'
                : 'text-white/40'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>
    </div>
  )
}