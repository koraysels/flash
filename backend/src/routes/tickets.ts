import { FastifyInstance } from 'fastify'
import { listTickets, ticketJpeg } from '../tickets/store'

export async function ticketRoutes(app: FastifyInstance) {
  // Public like /api/daily: the dashboard pages read without a token.
  app.get<{ Querystring: { before?: string; limit?: string } }>('/api/tickets', async (req) => {
    const before = req.query.before ? Number(req.query.before) : undefined
    const limit = Math.min(Math.max(Number(req.query.limit ?? 200) || 200, 1), 500)
    return listTickets(Number.isFinite(before) ? before : undefined, limit)
  })

  app.get<{ Params: { id: string } }>('/api/tickets/:id/photo', async (req, reply) => {
    const jpeg = await ticketJpeg(Number(req.params.id))
    if (!jpeg) return reply.code(404).send()
    // A ticket never changes.
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'public, max-age=31536000, immutable').send(jpeg)
  })
}
