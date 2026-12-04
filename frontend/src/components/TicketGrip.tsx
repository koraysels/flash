import { useEffect, useRef, useState, type RefObject } from 'react'

const GRIP_H = 64

/**
 * Android-style fast-scroll handle: a grip you grab and pull up or down the
 * track, instead of a thin scrollbar thumb. Sits in its own track next to the
 * paper; the scroller itself hides its native bar.
 */
export function TicketGrip({ target, left }: { target: RefObject<HTMLDivElement>; left: string }) {
  const track = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState(1)
  const [show, setShow] = useState(false)
  const [dragging, setDragging] = useState(false)
  const grabAt = useRef(0)

  useEffect(() => {
    const el = target.current
    if (!el) return
    const sync = () => {
      const max = el.scrollHeight - el.clientHeight
      setShow(max > 8)
      setPos(max > 0 ? el.scrollTop / max : 1)
    }
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    // The virtual list grows as tickets are measured or printed.
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    const mo = new MutationObserver(sync)
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] })
    return () => { el.removeEventListener('scroll', sync); ro.disconnect(); mo.disconnect() }
  }, [target])

  const scrollTo = (clientY: number) => {
    const el = target.current
    const tr = track.current
    if (!el || !tr) return
    const r = tr.getBoundingClientRect()
    const f = Math.min(1, Math.max(0, (clientY - r.top - grabAt.current) / (r.height - GRIP_H)))
    el.scrollTop = f * (el.scrollHeight - el.clientHeight)
  }

  if (!show) return null
  return (
    <div ref={track}
      className="absolute top-3 bottom-12 w-10 z-10 touch-none select-none"
      style={{ left }}
      onPointerDown={(e) => {
        // Click on the bare track: jump there with the grip centred on the pointer.
        if (e.target !== track.current) return
        grabAt.current = GRIP_H / 2
        scrollTo(e.clientY)
      }}>
      <div className="absolute left-1/2 -translate-x-1/2 top-0 bottom-0 w-px bg-stone-700" />
      <div
        role="scrollbar" aria-orientation="vertical" aria-valuenow={Math.round(pos * 100)}
        aria-label="Tickets scrollen" tabIndex={0}
        className={`absolute left-0 w-10 flex flex-col items-center justify-center gap-1 rounded-full border-2 border-black bg-white shadow-[3px_3px_0_#000] cursor-grab ${dragging ? 'cursor-grabbing bg-stone-200' : 'hover:bg-stone-100'}`}
        style={{ height: GRIP_H, top: `calc(${pos} * (100% - ${GRIP_H}px))` }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          grabAt.current = e.clientY - e.currentTarget.getBoundingClientRect().top
          setDragging(true)
        }}
        onPointerMove={(e) => { if (dragging) scrollTo(e.clientY) }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onKeyDown={(e) => {
          const el = target.current
          if (!el) return
          if (e.key === 'ArrowUp') el.scrollTop -= el.clientHeight / 2
          if (e.key === 'ArrowDown') el.scrollTop += el.clientHeight / 2
        }}>
        <svg width="14" height="8" viewBox="0 0 14 8" aria-hidden><path d="M1 7l6-6 6 6" fill="none" stroke="#000" strokeWidth="2.5" /></svg>
        <span className="block w-4 h-0.5 bg-black" />
        <span className="block w-4 h-0.5 bg-black" />
        <span className="block w-4 h-0.5 bg-black" />
        <svg width="14" height="8" viewBox="0 0 14 8" aria-hidden><path d="M1 1l6 6 6-6" fill="none" stroke="#000" strokeWidth="2.5" /></svg>
      </div>
    </div>
  )
}
