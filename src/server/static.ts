// Serves the built website (the ./dist folder) the way Cloudflare's ASSETS binding does:
// real files are returned as they are, and unknown paths get index.html (single-page app).
import fs from 'node:fs'
import path from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
}

const STATIC_EXTS = new Set([
  '.js', '.mjs', '.css', '.png', '.svg', '.ico', '.jpg', '.jpeg', '.webp',
  '.json', '.webmanifest', '.map', '.txt', '.woff', '.woff2',
])

// Reads the same security headers the Cloudflare version uses (dist/_headers).
function loadHeaders(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (const line of fs.readFileSync(path.join(dir, '_headers'), 'utf8').split(/\r?\n/)) {
      const m = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line)
      if (m) out[m[1]] = m[2].trim()
    }
  } catch { /* no headers file */ }
  return out
}

export function staticFetcher(dir: string) {
  const rootDir = path.resolve(dir)
  const realRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : rootDir
  const headers = loadHeaders(rootDir)
  return {
    async fetch(req: Request): Promise<Response> {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
      }
      let pathname: string
      try {
        pathname = decodeURIComponent(new URL(req.url).pathname)
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
      if (pathname.includes('\0')) return new Response('Bad Request', { status: 400 })

      const candidate = path.join(rootDir, pathname)
      const rel = path.relative(rootDir, candidate)
      // Never leave the dist folder (blocks ../ tricks).
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
        return new Response('Forbidden', { status: 403 })
      }
      if (path.basename(candidate).toLowerCase() === '_headers') {
        return new Response('Not found', { status: 404 })
      }

      let file = candidate
      const exists = fs.existsSync(file) && !fs.statSync(file).isDirectory()
      if (!exists) {
        const ext = path.extname(pathname).toLowerCase()
        if (pathname === '/assets' || pathname.startsWith('/assets/') || STATIC_EXTS.has(ext)) {
          return new Response('Not found', { status: 404 })
        }
        file = path.join(rootDir, 'index.html')
      }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        return new Response('Not found. Run "npm run build" first.', { status: 404 })
      }
      const realFile = fs.realpathSync(file)
      const realRel = path.relative(realRoot, realFile)
      if (realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {
        return new Response('Forbidden', { status: 403 })
      }

      const h = new Headers(headers)
      const ext = path.extname(file).toLowerCase()
      const base = path.basename(file)
      const relServed = path.relative(rootDir, file)
      const inAssets = relServed.startsWith('assets' + path.sep)

      h.set('Content-Type', TYPES[ext] ?? 'application/octet-stream')
      if (base === 'sw.js' || base === 'manifest.webmanifest' || ext === '.html') {
        h.set('Cache-Control', 'no-cache')
      } else if (inAssets) {
        h.set('Cache-Control', 'public, max-age=31536000, immutable')
      } else {
        h.set('Cache-Control', 'public, max-age=3600')
      }

      const body = req.method === 'HEAD' ? null : new Uint8Array(fs.readFileSync(file))
      return new Response(body, { headers: h })
    },
  }
}
