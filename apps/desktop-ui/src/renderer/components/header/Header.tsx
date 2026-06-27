import HeaderBrand from './HeaderBrand'
import HeaderStats from './HeaderStats'
import HeaderActions from './HeaderActions'
import { DisplayState } from '../../stores/connection'

interface HeaderProps {
  displayState: DisplayState
  screenSharingActive: boolean
  selectedVoice: string
  memoriesCount: number
  onDisconnect: () => void
  onChatClick: () => void
  onActivityClick: () => void
  onUsageClick: () => void
  onModelsClick: () => void
  onSettingsClick: () => void
}

export default function Header({
  displayState,
  screenSharingActive,
  selectedVoice,
  memoriesCount,
  onDisconnect,
  onChatClick,
  onActivityClick,
  onUsageClick,
  onModelsClick,
  onSettingsClick,
}: HeaderProps) {
  return (
    <header className="relative z-10 w-full max-w-7xl mx-auto flex items-center justify-between bg-white/[0.03] backdrop-blur-xl border border-white/5 px-5 py-3 rounded-2xl shadow-xl">
      <HeaderBrand
        displayState={displayState}
        screenSharingActive={screenSharingActive}
        selectedVoice={selectedVoice}
        memoriesCount={memoriesCount}
      />
      <HeaderStats selectedVoice={selectedVoice} memoriesCount={memoriesCount} />
      <HeaderActions
        displayState={displayState}
        onDisconnect={onDisconnect}
        onChatClick={onChatClick}
        onActivityClick={onActivityClick}
        onUsageClick={onUsageClick}
        onModelsClick={onModelsClick}
        onSettingsClick={onSettingsClick}
      />
    </header>
  )
}