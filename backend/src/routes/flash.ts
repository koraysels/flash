import { FastifyInstance } from 'fastify'
import { requireAuth } from '../auth'
import { LIMITS, parseSettings } from '../flash/settings'
import { DEFAULTS, getFlashSettings, saveFlashSettings } from '../flash/service'

export async function flashRoutes(app: FastifyInstance) {
  app.get('/api/flash/settings', { preHandler: requireAuth }, async () => ({
    ...(await getFlashSettings()),
    limits: LIMITS,
    defaults: DEFAULTS,
  }))

  app.put('/api/flash/settings', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = parseSettings(req.body)
    if ('invalid' in parsed) return reply.code(400).send({ error: `Invalid ${parsed.invalid}` })
    return { ...(await saveFlashSettings(parsed.settings)), limits: LIMITS, defaults: DEFAULTS }
  })
}
