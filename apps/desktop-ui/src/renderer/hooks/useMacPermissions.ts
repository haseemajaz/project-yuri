import { useCallback, useEffect } from 'react'
import { macBridge } from '../lib/mac-permissions'
import { useConnectionStore } from '../stores/connection'
import { useMacPermissionsStore } from '../stores/macPermissions'

export function useMacPermissions(sendRawJSON?: (msg: Record<string, unknown>) => void) {
  const setRead = useMacPermissionsStore((s) => s.setRead)
  const link = useConnectionStore((s) => s.link)

  const refresh = useCallback(async () => {
    const bridge = macBridge()
    if (!bridge.getMacPermissions) return
    try {
      const res = await bridge.getMacPermissions()
      setRead(res)
      if (sendRawJSON) {
        sendRawJSON({
          type: 'mac_permissions_state',
          statuses: res.statuses,
        })
      }
    } catch (err) {
      console.error('[mac-permissions] Failed to read permissions:', err)
    }
  }, [setRead, sendRawJSON])

  const testAutomation = useCallback(async () => {
    const bridge = macBridge()
    if (!bridge.testAutomation) return
    try {
      await bridge.testAutomation()
      await refresh()
    } catch (err) {
      console.error('[mac-permissions] Failed to test automation:', err)
    }
  }, [refresh])

  // Read on mount
  useEffect(() => {
    void refresh()
  }, [refresh])

  // Read on window focus
  useEffect(() => {
    const onFocus = () => {
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  // Read when link becomes up
  useEffect(() => {
    if (link === 'up') {
      void refresh()
    }
  }, [link, refresh])

  return { refresh, testAutomation }
}
