import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { socket } from '../lib/socket'
import { getTickets, type TicketMeta } from '../lib/api'
import { renderTicket } from '../lib/thermal/ticket'
import { canvasToRaster } from '../lib/thermal/escpos'
import { emulate, PAPER_DOTS } from '../lib/thermal/emulator'
import { PageHeader } from '../components/ui/primitives'
import { TicketGrip } from '../components/TicketGrip'

/** Pixels from the bottom that still count as "following the printer". */
const STICK_PX = 40
/** Typical printed ticket height in dots, until the real one is known. */
const ESTIMATE = 560
/** How long one ticket takes to come out of the slot. */
const FEED_MS = 1400
/** Pause between two tickets printed back to back. */
const GAP_MS = 250

type Paper = { url: string; height: number }

// Printed paper by ticket id. Rendering means a photo load, an ESC/POS encode
// and an emulation, so each ticket is printed once per page visit.
const printed = new Map<number, Promise<Paper>>()

function print(t: TicketMeta): Promise<Paper> {
  let job = printed.get(t.id)
  if (!job) {
    const e = t.event
    job = renderTicket({
      cameraId: e.feed,
      location: e.location,
      timestamp: new Date(e.ts * 1000),
      direction: e.direction,
      vehicleClass: e.vehicleClass ?? 'car',
      speedKmh: e.speedKmh,
      maxSpeedKmh: e.maxSpeedKmh,
      trackId: e.trackId,
      dailyCount: e.dailySpeeders ?? 0,
      frameWidth: e.frameWidth ?? 0,
      frameHeight: e.frameHeight ?? 0,
      photoUrl: `/api/tickets/${t.id}/photo`,
    }).then((canvas) => {
      // The same bytes the Pi sends to USB, decoded back to paper.
      const paper = emulate(canvasToRaster(canvas))
      return { url: paper.toDataURL('image/png'), height: paper.height }
    })
    printed.set(t.id, job)
  }
  return job
}

function TicketPaper({ t, fresh, scale }: { t: TicketMeta; fresh: boolean; scale: number }) {
  const [paper, setPaper] = useState<Paper | null>(null)
  useEffect(() => {
    let live = true
    print(t).then((p) => live && setPaper(p)).catch(() => live && setPaper({ url: '', height: 0 }))
    return () => { live = false }
  }, [t])

  const h = Math.round((paper?.height ?? ESTIMATE) * scale)
  const e = t.event
  return (
    <div
      className={fresh ? 'overflow-hidden animate-[ticket-feed_1.4s_steps(28)_both]' : 'overflow-hidden'}
      style={{ ['--h' as string]: `${h}px`, height: fresh ? undefined : h }}
      title={`${e.location} · ${e.speedKmh.toFixed(0)} km/h · ticket #${e.dailySpeeders ?? '?'}`}
    >
      {paper?.url
        ? <img src={paper.url} alt="" width={PAPER_DOTS} height={paper.height}
            className="block" style={{ width: PAPER_DOTS * scale, height: h, imageRendering: 'pixelated' }} />
        : <div className="bg-white" style={{ height: h }} />}
    </div>
  )
}

/** `bare`: the public page — the roll fills the whole black screen, no header or frame. */
export default function Tickets({ bare = false }: { bare?: boolean }) {
  const [tickets, setTickets] = useState<TicketMeta[]>([])
  const [unseen, setUnseen] = useState(0)
  const [busy, setBusy] = useState(false)
  const [scale, setScale] = useState(1)
  const [older, setOlder] = useState<'idle' | 'loading' | 'done'>('idle')
  const feed = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const fresh = useRef(new Set<number>())

  const virtualizer = useVirtualizer({
    count: tickets.length,
    getScrollElement: () => feed.current,
    estimateSize: () => Math.round(ESTIMATE * scale),
    getItemKey: (i) => tickets[i].id,
    overscan: 4,
  })

  const toBottom = useCallback(() => {
    const el = feed.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])

  useEffect(() => {
    const el = feed.current!
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / PAPER_DOTS)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    getTickets().then((list) => {
      setTickets(list.reverse())
      if (list.length < 200) setOlder('done')
    })
    // One printer, one ticket at a time: flashes that arrive together come out
    // one after the other, each waiting for the previous one to leave the slot.
    const waiting: TicketMeta[] = []
    let feeding = false
    let alive = true
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const drain = async () => {
      if (feeding) return
      feeding = true
      while (alive && waiting.length) {
        const t = waiting.shift()!
        // Print before it appears, so the paper comes out at its real length.
        await print(t).catch(() => undefined)
        if (!alive) break
        fresh.current.add(t.id)
        setTimeout(() => fresh.current.delete(t.id), FEED_MS + 200)
        setBusy(true)
        setTickets((list) => (list.some((x) => x.id === t.id) ? list : [...list, t]))
        if (!following.current) setUnseen((n) => n + 1)
        await sleep(FEED_MS + GAP_MS)
        setBusy(false)
      }
      feeding = false
    }
    const onTicket = (t: TicketMeta) => {
      waiting.push(t)
      void drain()
    }
    socket.on('ticket', onTicket)
    return () => { alive = false; socket.off('ticket', onTicket) }
  }, [])

  // While paper feeds, keep its newest edge at the slot.
  useLayoutEffect(() => {
    if (!following.current) return
    let frame = 0
    const until = performance.now() + FEED_MS + 200
    const tick = () => {
      toBottom()
      if (performance.now() < until) frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [tickets.length, toBottom])

  const onScroll = () => {
    const el = feed.current!
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
    if (following.current) setUnseen(0)
  }

  const jump = () => {
    following.current = true
    setUnseen(0)
    feed.current!.scrollTo({ top: feed.current!.scrollHeight, behavior: 'smooth' })
  }

  // Date of the ticket in the middle of the view, for the label next to the grip.
  const viewDate = () => {
    const el = feed.current
    if (!el || !tickets.length) return null
    const mid = el.scrollTop + el.clientHeight / 2
    const item = virtualizer.getVirtualItems().find((v) => v.start <= mid && v.end > mid)
    const t = item ? tickets[item.index] : null
    if (!t) return null
    const d = new Date(t.event.ts * 1000)
    return d.toLocaleDateString('nl-BE', { day: 'numeric', month: 'short' }) + ' · ' +
      d.toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit' })
  }

  const loadOlder = async () => {
    if (!tickets.length) return
    setOlder('loading')
    const el = feed.current!
    const before = el.scrollHeight - el.scrollTop
    const list = await getTickets(tickets[0].id)
    setTickets((cur) => [...list.reverse(), ...cur])
    setOlder(list.length < 200 ? 'done' : 'idle')
    // Keep the ticket you were reading where it was.
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - before })
  }

  return (
    <div className={bare ? 'relative h-screen bg-[#000]' : 'max-w-3xl'}>
      {bare && (
        // Credits run up the left edge, clear of the roll; hidden where the roll needs the width.
        <p className="hidden md:block absolute left-4 bottom-16 z-10 [writing-mode:vertical-rl] rotate-180 whitespace-nowrap text-[11px] uppercase tracking-[0.25em] text-stone-500">
          Art project by{' '}
          <a href="https://benjaminikoma.be/" target="_blank" rel="noopener" className="text-stone-300 hover:text-white">Benjamin Ikoma</a>
          {' & '}
          <a href="https://koraysels.com/" target="_blank" rel="noopener" className="text-stone-300 hover:text-white">Koray Sels</a>
        </p>
      )}
      {!bare && <PageHeader eyebrow="Flash · kassabon" title="Tickets" right={
        <span className="text-xs text-stone-500 tabular-nums">{tickets.length} tickets · 80 mm · zelfde bytes als de printer</span>
      } />}
      <div className={bare ? 'relative flex flex-col h-full bg-[#000]' : 'relative flex flex-col border-2 border-black bg-stone-800'}
        style={bare ? undefined : { height: 'calc(100vh - 190px)' }}>
        <div ref={feed} onScroll={onScroll}
          className="ticket-roll flex-1 overflow-y-auto overflow-x-hidden">
          {older !== 'done' && tickets.length > 0 && (
            <button onClick={loadOlder} disabled={older === 'loading'}
              className="block mx-auto my-3 text-xs uppercase tracking-widest text-stone-300 hover:text-white">
              {older === 'loading' ? 'Laden…' : '▲ Oudere tickets'}
            </button>
          )}
          {tickets.length === 0 && (
            <div className="pt-[30vh] text-center text-xs uppercase tracking-widest text-stone-400">Wacht op de volgende flits…</div>
          )}
          {/* One continuous roll: tickets touch, the dashed line is the only separation. */}
          <div className="relative mx-auto" style={{ width: PAPER_DOTS * scale, height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((v) => (
              <div key={v.key} data-index={v.index} ref={virtualizer.measureElement}
                className="absolute left-0 w-full" style={{ transform: `translateY(${v.start}px)` }}>
                <TicketPaper t={tickets[v.index]} fresh={fresh.current.has(tickets[v.index].id)} scale={scale} />
              </div>
            ))}
          </div>
        </div>
        {/* Grip right next to the paper, on its right edge. */}
        <TicketGrip target={feed} left={`min(calc(50% + ${Math.round(PAPER_DOTS * scale / 2) + 10}px), calc(100% - 32px))`} label={viewDate} />
        {unseen > 0 && (
          // Centring and bounce live on separate elements: both use transform.
          <div className="absolute left-1/2 -translate-x-1/2 bottom-12">
            <button onClick={jump}
              className="animate-bounce bg-white border-2 border-black px-4 py-1.5 text-xs font-bold uppercase tracking-widest shadow-[3px_3px_0_#000]">
              ▼ {unseen} {unseen > 1 ? 'nieuwe tickets' : 'nieuw ticket'}
            </button>
          </div>
        )}
        {/* The printer: paper leaves through the slot along its top edge. */}
        <div className={bare ? 'relative h-9 bg-stone-950' : 'relative h-9 border-t-2 border-black bg-stone-900'}>
          <div className="absolute left-1/2 -translate-x-1/2 top-0 h-1.5 bg-black rounded-b"
            style={{ width: PAPER_DOTS * scale + 16 }} />
          <span className={`absolute right-3 top-3.5 h-2 w-2 rounded-full bg-green-500 transition-opacity ${busy ? 'opacity-100 shadow-[0_0_6px_#22c55e]' : 'opacity-25'}`} />
        </div>
      </div>
    </div>
  )
}
