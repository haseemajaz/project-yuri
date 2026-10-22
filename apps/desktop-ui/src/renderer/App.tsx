import { useEffect, useState } from 'react'
import Dashboard from './components/Dashboard'
import MiniYuriInterface from './components/MiniYuriInterface'
import NotchApp from './notch/NotchApp'

type Route = 'dashboard' | 'mini' | 'notch'
const routeOf = (hash: string): Route => (hash === '#/mini' ? 'mini' : hash === '#/notch' ? 'notch' : 'dashboard')

/**
 * Three windows, one bundle. The tray window is loaded at `#/mini`, the notch at
 * `#/notch`; everything else is the dashboard.
 */
export default function App() {
  const [route, setRoute] = useState<Route>(routeOf(window.location.hash))

  useEffect(() => {
    const onHashChange = () => setRoute(routeOf(window.location.hash))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  if (route === 'notch') return <NotchApp />
  return route === 'mini' ? <MiniYuriInterface /> : <Dashboard />
}
