import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import jwt from 'jsonwebtoken'
import { LoginGuard, passwordMatches } from './login-guard'

const guard = new LoginGuard()

/** FLASH_PASSWORD, or FLASH_PIN for deployments that have not switched yet. */
function expectedPassword(): string | undefined {
  return process.env.FLASH_PASSWORD || process.env.FLASH_PIN
}

/** The site sits behind a Cloudflare tunnel, so the socket address is the tunnel's. */
function clientOf(req: FastifyRequest): string {
  const cf = req.headers['cf-connecting-ip']
  return (Array.isArray(cf) ? cf[0] : cf) ?? req.ip
}

export async function authRoutes(app: FastifyInstance) {
  // `pin` is the old field name; `password` is what the login form sends now.
  app.post<{ Body: { pin?: string; password?: string } }>('/api/auth', async (req, reply) => {
    const client = clientOf(req)
    const now = Date.now()
    const wait = guard.retryAfter(client, now)
    if (wait > 0) {
      return reply.code(429).header('retry-after', String(Math.ceil(wait / 1000)))
        .send({ error: 'Too many attempts' })
    }
    const { pin, password } = req.body ?? {}
    if (!passwordMatches(password ?? pin, expectedPassword())) {
      guard.failed(client, now)
      return reply.code(401).send({ error: 'Invalid PIN' })
    }
    const token = jwt.sign({}, process.env.JWT_SECRET!, { expiresIn: '30d' })
    return { token }
  })
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) {
    reply.code(401).send({ error: 'Unauthorized' })
    return
  }
  try {
    jwt.verify(auth.slice(7), process.env.JWT_SECRET!)
  } catch {
    reply.code(401).send({ error: 'Unauthorized' })
    return
  }
}
