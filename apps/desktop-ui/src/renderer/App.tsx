import { useEffect, useState } from 'react'
import Dashboard from './components/Dashboard'
import MiniYuriInterface from './components/MiniYuriInterface'

/**
 * Two windows, one bundle. The tray window is loaded at `#/mini`; everything
 * else is the dashboard.
 */
export default function App() {
  const [isMini, setIsMini] = useState(window.location.hash === '#/mini')

  useEffect(() => {
    const onHashChange = () => setIsMini(window.location.hash === '#/mini')
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  return isMini ? <MiniYuriInterface /> : <Dashboard />
}
