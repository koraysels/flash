/**
 * MQTT speed-event publisher — a side-channel only. It NEVER blocks or affects
 * the detection/tracking/speed pipeline: one shared client, fire-and-forget
 * QoS 0, auto-reconnect, and if the broker is down the event is dropped.
 *
 * Topic/payload contract is documented in docs/mqtt-speed-format.md (consumed by
 * flash-artnet-python -> Art-Net strobe). Topic krocky/speed (env MQTT_TOPIC).
 */
import mqtt, { type MqttClient } from 'mqtt'

const HOST = process.env.MQTT_HOST ?? '100.71.177.9'
const PORT = Number(process.env.MQTT_PORT ?? 1883)
const USER = process.env.MQTT_USER ?? 'flash'
const PASS = process.env.MQTT_PASS ?? ''
const TOPIC = process.env.MQTT_TOPIC ?? 'krocky/speed'
const SPEED_FLOOR = Number(process.env.MQTT_SPEED_FLOOR ?? 0)
// Estimated delay (s) between detection (ts) and the moment it shows on the kiosk
// screen — encode + HLS segmenting + player buffer. Tune per kiosk; published so
// the strobe schedules flash_at = ts + hls_latency_s without code changes.
export const HLS_LATENCY_S = Number(process.env.HLS_LATENCY_S ?? 8)

export type SpeedEvent = {
  feed: string
  location: string
  direction: 'AB' | 'BA' | null
  trackId: number
  speedKmh: number
  maxSpeedKmh: number | null
  ts: number
  hls_latency_s : number
  // Added for flash-ticket-printer; omitted when FLASH_SNAPSHOT is off.
  vehicleClass?: string
  frameWidth?: number
  frameHeight?: number
  /** Speeders counted on this camera today, this one included. */
  dailySpeeders?: number
  /** Base64 JPEG crop of the vehicle, padding included. */
  snapshot?: string
}

let client: MqttClient | null = null

// Lightweight observability for the dashboard health view.
let publishCount = 0
let lastPublishAt: number | null = null
let lastEvent: { speedKmh: number; location: string; direction: 'AB' | 'BA' | null; ts: number } | null = null

/** True when the shared client is connected to the broker. */
export function mqttConnected(): boolean {
  return !!(client && client.connected)
}

/** Snapshot of broker health + last published flash, for the dashboard observer. */
export function mqttStatus(): {
  connected: boolean
  configured: boolean
  host: string
  topic: string
  publishCount: number
  lastPublishAt: number | null
  lastEvent: typeof lastEvent
} {
  return {
    connected: mqttConnected(),
    configured: !!PASS,
    host: `${HOST}:${PORT}`,
    topic: TOPIC,
    publishCount,
    lastPublishAt,
    lastEvent,
  }
}

/** Connect once at startup. No-op (with a warning) when no password is configured. */
export function connectMqtt(): void {
  if (client) return
  if (!PASS) {
    console.warn('[mqtt] MQTT_PASS not set — speed publisher disabled')
    return
  }
  console.log(`[mqtt] connecting to mqtt://${HOST}:${PORT} (user=${USER}, topic=${TOPIC})`)
  client = mqtt.connect(`mqtt://${HOST}:${PORT}`, {
    username: USER,
    password: PASS,
    reconnectPeriod: 5_000,   // auto-reconnect
    connectTimeout: 10_000,
    clean: true,
  })
  client.on('connect', () => console.log(`[mqtt] connected ${HOST}:${PORT} -> topic "${TOPIC}"`))
  client.on('error', (err) => console.warn(`[mqtt] error: ${err.message}`))
  client.on('reconnect', () => console.warn('[mqtt] reconnecting…'))
}

/**
 * Publish one confident speed reading for a vehicle. Fire-and-forget: returns
 * immediately, drops the event if the broker is unreachable, never throws.
 * Payload schema: docs/mqtt-speed-format.md.
 */
export function publishSpeed(e: SpeedEvent): void {
  if (!client || !client.connected) return       // broker down -> drop, don't block
  if (e.speedKmh < SPEED_FLOOR) return            // coarse prefilter; real limit is downstream
  // camelCase keys (trackId/speedKmh/maxSpeedKmh) — this is the schema the strobe
  // service parses. Only hls_latency_s is snake_case. Must match exactly or the
  // strobe reads undefined and silently ignores the message.
  const payload = JSON.stringify({
    feed: e.feed,
    location: e.location,
    direction: e.direction,
    trackId: e.trackId,
    speedKmh: Math.round(e.speedKmh * 10) / 10,
    maxSpeedKmh: e.maxSpeedKmh,
    ts: e.ts,
    hls_latency_s: e.hls_latency_s,
  })
  client.publish(TOPIC, payload, { qos: 0 })
  publishCount++
  lastPublishAt = Date.now()
  lastEvent = { speedKmh: Math.round(e.speedKmh * 10) / 10, location: e.location, direction: e.direction, ts: e.ts }
}
