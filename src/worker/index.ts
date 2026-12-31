import { Hono } from 'hono'
import accessTokens from './routes/accessTokens'
import accounts from './routes/accounts'
import auth from './routes/auth'
import credentials from './routes/credentials'
import keys from './routes/keys'
import providers from './routes/providers'
import restore from './routes/restore'
import vault from './routes/vault'
import { apiAuth, type AuthVariables } from './tokens'

export type Env = {
  DB: D1Database
  ASSETS: Fetcher
  SETUP_SECRET: string
  RP_ID: string
  RP_ORIGIN: string
  // Set only by the Node server: trust the x-authtracker-client header (see clientKey.ts).
  TRUST_CLIENT_HEADER?: string
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function createApp() {
  const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

  app.onError((_err, c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'internal-error' }, 500, {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      })
    }
    return new Response('Internal Server Error', { status: 500 })
  })

  // Never let a browser or proxy cache API answers (they hold private data).
  app.use('/api/*', async (c, next) => {
    try {
      await next()
    } finally {
      if (c.res) {
        c.res.headers.set('Cache-Control', 'no-store')
        c.res.headers.set('X-Content-Type-Options', 'nosniff')
        c.res.headers.set('Referrer-Policy', 'no-referrer')
      }
    }
  })

  // Defense-in-depth CSRF check: when browsers send an Origin header on state-changing
  // requests, require it to match our configured RP_ORIGIN.
  app.use('/api/*', async (c, next) => {
    if (MUTATING_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin')
      if (origin && origin !== c.env.RP_ORIGIN) {
        return c.json({ error: 'forbidden-origin' }, 403)
      }
    }
    await next()
  })

  // Open routes: health and sign-in. These answer before the auth check below runs.
  app.get('/api/health', (c) => c.json({ ok: true }))
  app.route('/api/auth', auth)

  // Every other /api route needs a signed-in session, except read-only GETs with an access token.
  app.use('/api/*', apiAuth)

  app.route('/api/access-tokens', accessTokens)
  app.route('/api/vault', vault)
  app.route('/api/keys', keys)
  app.route('/api/accounts', accounts)
  app.route('/api/providers', providers)
  app.route('/api/credentials', credentials)
  app.route('/api/restore', restore)

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

  // Anything that is not an API route is a page or file from the built frontend.
  app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))

  return app
}

export default createApp()
