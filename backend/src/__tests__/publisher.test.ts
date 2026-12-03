import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { publish } = vi.hoisted(() => ({ publish: vi.fn() }))
vi.mock('mqtt', () => {
  const connect = () => Object.assign(new EventEmitter(), { connected: true, publish, subscribe: () => {} })
  return { default: { connect }, connect }
})

const event = {
  feed: 'cam', location: 'Brussel', direction: 'AB' as const, trackId: 1,
  speedKmh: 138.44, maxSpeedKmh: 120, ts: 1750800000.1, hls_latency_s: 8,
}
const ticket = { vehicleClass: 'car', frameWidth: 720, frameHeight: 576, dailySpeeders: 7, snapshot: 'anBlZw==' }

describe('publishSpeed', () => {
  beforeEach(() => { publish.mockClear(); vi.resetModules(); vi.stubEnv('MQTT_PASS', 'test') })

  async function send(e: object) {
    const { connectMqtt, publishSpeed } = await import('../mqtt/publisher')
    connectMqtt()
    publishSpeed(e as Parameters<typeof publishSpeed>[0])
    return JSON.parse(publish.mock.calls[0][1])
  }

  it('puts the ticket fields on their own topic', async () => {
    const { connectMqtt, publishTicket } = await import('../mqtt/publisher')
    connectMqtt()
    publishTicket({ ...event, ...ticket })
    expect(publish).toHaveBeenCalledOnce()
    expect(publish.mock.calls[0][0]).toBe('krocky/ticket')
    expect(JSON.parse(publish.mock.calls[0][1])).toEqual({ ...event, ...ticket, speedKmh: 138.4 })
  })

  it('leaves absent ticket fields out, so the strobe payload is unchanged', async () => {
    expect(await send(event)).toEqual({ ...event, speedKmh: 138.4 })
  })
})
