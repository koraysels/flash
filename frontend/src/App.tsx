import { BrowserRouter, Routes, Route, NavLink, Outlet, Link, Navigate } from 'react-router-dom'
import Dashboard from './pages/Dashboard'
import Cameras from './pages/Cameras'
import History from './pages/History'
import Flash from './pages/Flash'
import Tickets from './pages/Tickets'
import CameraCalibrate from './pages/CameraCalibrate'
import PiDisplay from './pages/PiDisplay'
import CameraDisplay from './pages/CameraDisplay'
import PinGate from './components/PinGate'
import { useAuth } from './hooks/useAuth'

function PublicTickets() {
  const { isAuthenticated } = useAuth()
  return (
    <div className="min-h-screen bg-white text-black">
      <nav className="border-b-2 border-black px-6 py-3 flex items-center justify-between gap-8">
        <span className="font-bold text-sm tracking-widest uppercase">FLASH</span>
        <Link to={isAuthenticated ? '/' : '/login'}
          className="text-xs tracking-widest uppercase text-stone-400 hover:text-black px-2 py-1">
          {isAuthenticated ? 'Overzicht' : 'Inloggen'}
        </Link>
      </nav>
      <main className="p-6">
        <Tickets />
      </main>
    </div>
  )
}

function Layout() {
  return (
    <div className="min-h-screen bg-white text-black">
      <nav className="border-b-2 border-black px-6 py-3 flex flex-wrap items-center gap-x-8 gap-y-2">
        <span className="font-bold text-sm tracking-widest uppercase">FLASH</span>
        <NavLink
          to="/"
          end
          className={({ isActive }) =>
            isActive
              ? 'text-xs tracking-widest uppercase bg-black text-white px-2 py-1'
              : 'text-xs tracking-widest uppercase text-stone-400 hover:text-black px-2 py-1'
          }
        >
          Overzicht
        </NavLink>
        <NavLink
          to="/cameras"
          className={({ isActive }) =>
            isActive
              ? 'text-xs tracking-widest uppercase bg-black text-white px-2 py-1'
              : 'text-xs tracking-widest uppercase text-stone-400 hover:text-black px-2 py-1'
          }
        >
          Camera's
        </NavLink>
        <NavLink
          to="/history"
          className={({ isActive }) =>
            isActive
              ? 'text-xs tracking-widest uppercase bg-black text-white px-2 py-1'
              : 'text-xs tracking-widest uppercase text-stone-400 hover:text-black px-2 py-1'
          }
        >
          Historiek
        </NavLink>
        <NavLink
          to="/flash"
          className={({ isActive }) =>
            isActive
              ? 'text-xs tracking-widest uppercase bg-black text-white px-2 py-1'
              : 'text-xs tracking-widest uppercase text-stone-400 hover:text-black px-2 py-1'
          }
        >
          Flits
        </NavLink>
        <NavLink
          to="/tickets"
          className={({ isActive }) =>
            isActive
              ? 'text-xs tracking-widest uppercase bg-black text-white px-2 py-1'
              : 'text-xs tracking-widest uppercase text-stone-400 hover:text-black px-2 py-1'
          }
        >
          Tickets
        </NavLink>
      </nav>
      <main className="p-6">
        <Outlet />
      </main>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Visitors without a login see the tickets; /login asks for the password. */}
        <Route element={<PinGate guest={<PublicTickets />}><Layout /></PinGate>}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/cameras" element={<Cameras />} />
          <Route path="/history" element={<History />} />
          <Route path="/flash" element={<Flash />} />
          <Route path="/cameras/:id/calibrate" element={<CameraCalibrate />} />
        </Route>
        <Route path="/camera/:cameraId" element={<CameraDisplay />} />
        <Route path="/display/:slug" element={<PiDisplay />} />
        {/* Public: anyone with the link can watch the tickets come out. */}
        <Route path="/tickets" element={<PublicTickets />} />
      </Routes>
    </BrowserRouter>
  )
}
