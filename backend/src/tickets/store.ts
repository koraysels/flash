import { db } from '../db'
import type { SpeedEvent } from '../mqtt/publisher'
import { emitTicket } from '../socket/server'
import { onMqttMessage } from '../mqtt/publisher'
import { FIRED_TOPIC, TicketRelease } from './timing'

const release = new TicketRelease()

/** Call before connectMqtt(), so the flash/fired subscription is in place. */
export function startTicketTiming(): void {
  onMqttMessage(FIRED_TOPIC, (payload) => {
    const f = payload as { feed?: unknown; trackId?: unknown } | null
    if (typeof f?.feed === 'string' && typeof f.trackId === 'number') release.onFired(f.feed, f.trackId)
  })
}

/** Tickets kept for the Tickets page; at ~4 kB a photo this is a few MB. */
export const KEEP = Number(process.env.TICKETS_KEEP ?? 2000)

export type TicketMeta = { id: number; createdAt: string; event: Omit<SpeedEvent, 'snapshot'> }

let sincePrune = 0

/** Store a speeder's ticket and push it to open Tickets pages. Never throws. */
export async function saveTicket(event: SpeedEvent, jpeg: Buffer): Promise<void> {
  const { snapshot: _s, ...data } = event
  try {
    const row = await db.ticket.create({ data: { cameraId: event.feed, data, jpeg } })
    const meta = { id: row.id, createdAt: row.createdAt.toISOString(), event: data }
    const dueAt = (event.ts + (event.hls_latency_s ?? 0)) * 1000
    release.hold(event.feed, event.trackId, dueAt, () => emitTicket(meta))
    if (++sincePrune >= 100) {
      sincePrune = 0
      const cutoff = await db.ticket.findFirst({ orderBy: { id: 'desc' }, skip: KEEP, select: { id: true } })
      if (cutoff) await db.ticket.deleteMany({ where: { id: { lte: cutoff.id } } })
    }
  } catch (err) {
    console.warn('[tickets] not stored:', (err as Error).message)
  }
}

/** Newest first, `limit` rows older than `before`. */
export async function listTickets(before: number | undefined, limit: number): Promise<TicketMeta[]> {
  const rows = await db.ticket.findMany({
    where: before ? { id: { lt: before } } : undefined,
    orderBy: { id: 'desc' },
    take: limit,
    select: { id: true, createdAt: true, data: true },
  })
  return rows.map((r) => ({ id: r.id, createdAt: r.createdAt.toISOString(), event: r.data as TicketMeta['event'] }))
}

export async function ticketJpeg(id: number): Promise<Buffer | null> {
  const row = await db.ticket.findUnique({ where: { id }, select: { jpeg: true } })
  return row ? Buffer.from(row.jpeg) : null
}
