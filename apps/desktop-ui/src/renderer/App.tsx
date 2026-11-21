import { lazy, Suspense, useEffect, useState } from 'react'
import BootScreen from './components/shell/BootScreen'
import { showsBootScreen } from './lib/boot'

// Each window loads only its own page: the notch and tray windows used to parse the whole
// dashboard (every view, store and widget) they never show. All CSS still comes from
// index.css in main.tsx, so a lazy page never arrives unstyled.
const Dashboard = lazy(() => import('./components/Dashboard'))
const MiniYuriInterface = lazy(() => import('./components/MiniYuriInterface'))
const NotchApp = lazy(() => import('./notch/NotchApp'))

/** Mounts inside the Suspense boundary, so it runs only once the lazy page has loaded. */
function Mounted({ onMount }: { onMount: () => void }) {
  useEffect(onMount, [onMount])
  return null
}

type Route = 'dashboard' | 'mini' | 'notch'
const routeOf = (hash: string): Route => (hash === '#/mini' ? 'mini' : hash === '#/notch' ? 'notch' : 'dashboard')

/**
 * Three windows, one bundle. The tray window is loaded at `#/mini`, the notch at
 * `#/notch`; everything else is the dashboard.
 */
export default function App() {
  const [route, setRoute] = useState<Route>(routeOf(window.location.hash))
  // Decided once, at load: the boot screen belongs to the window's start, not to a later hash change.
  const [boots] = useState(() => showsBootScreen(window.location.hash))
  const [pageMounted, setPageMounted] = useState(false)
  const [markMounted] = useState(() => () => setPageMounted(true))

  useEffect(() => {
    const onHashChange = () => setRoute(routeOf(window.location.hash))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  return (
    <>
      <Suspense fallback={null}>
        {route === 'notch' ? <NotchApp /> : route === 'mini' ? <MiniYuriInterface /> : <Dashboard />}
        <Mounted onMount={markMounted} />
      </Suspense>
      {boots && <BootScreen dashboardMounted={pageMounted} />}
    </>
  )
}
