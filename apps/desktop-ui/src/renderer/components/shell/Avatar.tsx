import { useAppearanceStore } from '../../stores/appearance'
import Mochi from './Mochi'
import Orb from './Orb'

/**
 * Yuri's body on screen: the particle orb or Mochi, as chosen on Settings →
 * Appearance. Both take the same props, sit in the same place and publish the
 * same CSS variables, so nothing around them needs to know which one is up.
 */
interface AvatarProps {
  engaged?: boolean
  mode?: 'stage' | 'mini'
}

export default function Avatar({ engaged, mode }: AvatarProps) {
  const avatar = useAppearanceStore((s) => s.avatar)
  return avatar === 'mochi'
    ? <Mochi engaged={engaged} mode={mode} />
    : <Orb engaged={engaged} mode={mode} />
}
