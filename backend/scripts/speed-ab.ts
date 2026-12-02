// Record or compare the speeds Flash publishes, for the enhancement A/B gate.
//
//   MQTT_HOST=… MQTT_PASS=… pnpm exec tsx scripts/speed-ab.ts record 30 off.json
//   (switch FLASH_ENHANCE on for the camera, then)
//   MQTT_HOST=… MQTT_PASS=… pnpm exec tsx scripts/speed-ab.ts record 30 on.json
//   pnpm exec tsx scripts/speed-ab.ts compare off.json on.json
import mqtt from 'mqtt'
import { readFileSync, writeFileSync } from 'fs'
import { abVerdict, speedStats, type SpeedSample, type Stats } from '../src/analysis/speed-ab'

const [cmd, a, b] = process.argv.slice(2)

if (cmd === 'record') {
  const minutes = Number(a)
  const samples: SpeedSample[] = []
  const client = mqtt.connect(`mqtt://${process.env.MQTT_HOST ?? '100.71.177.9'}:${process.env.MQTT_PORT ?? 1883}`, {
    username: process.env.MQTT_USER ?? 'flash',
    password: process.env.MQTT_PASS,
  })
  client.on('connect', () => client.subscribe(process.env.MQTT_TOPIC ?? 'krocky/speed'))
  client.on('message', (_t, raw) => {
    const e = JSON.parse(raw.toString()) as SpeedSample
    if (typeof e.speedKmh === 'number') samples.push({ feed: e.feed, speedKmh: e.speedKmh, maxSpeedKmh: e.maxSpeedKmh })
  })
  setTimeout(() => {
    writeFileSync(b, JSON.stringify(speedStats(samples), null, 2))
    console.log(`${samples.length} events → ${b}`)
    client.end(true, () => process.exit(0))
  }, minutes * 60_000)
} else if (cmd === 'compare') {
  const off = JSON.parse(readFileSync(a, 'utf8')) as Record<string, Stats>
  const on = JSON.parse(readFileSync(b, 'utf8')) as Record<string, Stats>
  for (const feed of Object.keys(on)) {
    if (!off[feed]) continue
    const ok = abVerdict(off[feed], on[feed])
    console.log(`${feed}  mean ${off[feed].mean.toFixed(1)} → ${on[feed].mean.toFixed(1)} km/h  ` +
      `over ${(off[feed].overShare * 100).toFixed(1)}% → ${(on[feed].overShare * 100).toFixed(1)}%  ` +
      `n ${off[feed].n}/${on[feed].n}  ${ok ? 'PASS' : 'FAIL'}`)
  }
} else {
  console.log('usage: speed-ab.ts record <minutes> <out.json> | compare <off.json> <on.json>')
}
