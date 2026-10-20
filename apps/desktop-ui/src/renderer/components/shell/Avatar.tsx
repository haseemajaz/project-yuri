import { useAppearanceStore } from '../../stores/appearance'
import Mochi from './Mochi'
import Orb from './Orb'

/**
 * Yuri's body on screen: the particle orb, Mochi or Mochi Peach, as chosen on
 * Settings → Appearance. All three take the same props, sit in the same place
 * and publish the same CSS variables, so nothing around them needs to know
 * which one is up.
 */
interface AvatarProps {
  engaged?: boolean
  mode?: 'stage' | 'mini'
}

export default function Avatar({ engaged, mode }: AvatarProps) {
  const avatar = useAppearanceStore((s) => s.avatar)
  if (avatar === 'orb') return <Orb engaged={engaged} mode={mode} />
  return <Mochi engaged={engaged} mode={mode} variant={avatar === 'peach' ? 'peach' : 'classic'} />
}
