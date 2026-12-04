import Fastify, { FastifyServerOptions } from 'fastify'
import cors from '@fastify/cors'
import { cameraRoutes } from './routes/cameras'
import { flashRoutes } from './routes/flash'
import { ticketRoutes } from './routes/tickets'
import { authRoutes } from './auth'
import { initSocketServer } from './socket/server'
import { CameraWorkerManager, setManager } from './camera-worker'
import { connectMqtt } from './mqtt/publisher'
import { startFlashSettings } from './flash/service'
import { startTicketTiming } from './tickets/store'
import { startDailyCountPersistence } from './daily-counts'
import { config } from './config'
import { ensureModels } from './ai/models'

export async function buildApp(opts: FastifyServerOptions = {}) {
  // disableRequestLogging: drop the per-request "incoming request"/"request
  // completed" lines (HLS polling floods them) — keep app/error logging.
  const app = Fastify({ logger: true, disableRequestLogging: true, ...opts })
  await app.register(cors, { origin: true })
  await app.register(authRoutes)
  await app.register(cameraRoutes)
  await app.register(flashRoutes)
  await app.register(ticketRoutes)
  return app
}

if (require.main === module) {
  buildApp().then(async (app) => {
    initSocketServer(app.server)
    startFlashSettings()
    startTicketTiming()
    connectMqtt()
    const workerManager = new CameraWorkerManager()
    setManager(workerManager)

    await app.listen({ port: config.port, host: '0.0.0.0' })
    console.log(`Server running on port ${config.port}`)
    await ensureModels()
    workerManager.start().catch((err) => {
      console.error('Worker manager failed to start:', err)
    })
    startDailyCountPersistence()
  }).catch((err) => {
    console.error('Failed to start server:', err)
    process.exit(1)
  })
}
