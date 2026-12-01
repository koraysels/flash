import { db } from '../db'
import { HLS_LATENCY_S, setHlsLatency, onMqttConnect, onMqttMessage, publishRetained } from '../mqtt/publisher'
import { KEYS, type FlashSettings } from './settings'

const TOPIC = 'flash/settings'
const APPLIED_TOPIC = 'flash/settings/applied'

const DEFAULTS: FlashSettings = {
  flashSpeed: 230,
  flashLevel: 255,
  flashDuration: 0.5,
  cooldown: 1,
  dedupWindow: 10,
  hlsLatency: HLS_LATENCY_S,
  // FLASH_SNAPSHOT is the pre-switch default, so an existing deployment keeps
  // behaving as its env says until someone flips the switch in the web app.
  ticketsEnabled: process.env.FLASH_SNAPSHOT === '1',
  ticketMinOver: 0,
}

type Ack = { rev: number; ok: boolean; appliedAt: number }
let ack: Ack | null = null

// Read on the frame path (once per speed event), so it cannot be a DB call.
let tickets = { enabled: DEFAULTS.ticketsEnabled, minOver: DEFAULTS.ticketMinOver }

/** Whether to attach a vehicle crop to a speed event, and from how far over. */
export function ticketConfig(): { enabled: boolean; minOver: number } {
  return tickets
}

/** `rev` identifies a saved version, so the Pi's ack can be matched to it. */
async function load(): Promise<{ settings: FlashSettings; rev: number }> {
  const row = await db.flashSettings.findUnique({ where: { id: 1 } })
  if (!row) return { settings: DEFAULTS, rev: 0 }
  const settings = Object.fromEntries(KEYS.map((k) => [k, row[k]])) as FlashSettings
  return { settings, rev: row.updatedAt.getTime() }
}

async function apply(): Promise<void> {
  const { settings, rev } = await load()
  setHlsLatency(settings.hlsLatency)
  tickets = { enabled: settings.ticketsEnabled, minOver: settings.ticketMinOver }
  // The strobe validates the message as a whole, so it only gets its own keys.
  const { hlsLatency: _h, ticketsEnabled: _t, ticketMinOver: _m, ...strobe } = settings
  publishRetained(TOPIC, { rev, ...strobe })
}

export async function getFlashSettings() {
  const { settings, rev } = await load()
  return { settings, ack: ack?.rev === rev ? ack : null }
}

export async function saveFlashSettings(settings: FlashSettings) {
  await db.flashSettings.upsert({ where: { id: 1 }, create: { id: 1, ...settings }, update: settings })
  await apply()
  return getFlashSettings()
}

/** Call before connectMqtt(), so the handlers are in place for the first connect. */
export function startFlashSettings(): void {
  // The switch has to hold before MQTT connects, or the first events after a
  // restart would go out with whatever the default says.
  load().then(({ settings }) => {
    tickets = { enabled: settings.ticketsEnabled, minOver: settings.ticketMinOver }
  }).catch((err) => console.warn('[flash-settings]', err))
  // On a DB error nothing is published: the Pi keeps its last valid settings.
  onMqttConnect(() => apply().catch((err) => console.warn('[flash-settings]', err)))
  onMqttMessage(APPLIED_TOPIC, (payload) => {
    const msg = payload as Partial<Ack> | null
    if (typeof msg?.rev !== 'number' || typeof msg.ok !== 'boolean' || typeof msg.appliedAt !== 'number') return
    ack = { rev: msg.rev, ok: msg.ok, appliedAt: msg.appliedAt }
  })
}
