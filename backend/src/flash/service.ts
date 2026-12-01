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
}

type Ack = { rev: number; ok: boolean; appliedAt: number }
let ack: Ack | null = null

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
  const { hlsLatency: _, ...strobe } = settings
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
  // On a DB error nothing is published: the Pi keeps its last valid settings.
  onMqttConnect(() => apply().catch((err) => console.warn('[flash-settings]', err)))
  onMqttMessage(APPLIED_TOPIC, (payload) => {
    const msg = payload as Partial<Ack> | null
    if (typeof msg?.rev !== 'number' || typeof msg.ok !== 'boolean' || typeof msg.appliedAt !== 'number') return
    ack = { rev: msg.rev, ok: msg.ok, appliedAt: msg.appliedAt }
  })
}
