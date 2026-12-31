import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { isPublic } from '../../src/web/credentials'
import type { Snapshot } from './client'
import { stripUnsafe } from './envFile'
import { expiring, findLogin, getProvider, listProviders, writeEnv, type ConfirmRequest } from './tools'

// The MCP server: five tools, all read-only toward the vault. write_env writes a local .env file.

const NEVER = 'Secret values are never returned by this tool; secret keys show only their last 4 characters.'
const ENVS = ['live', 'test', 'prod', 'staging', 'dev', 'none'] as const
const MIN_GUARD_LENGTH = 6 // shorter values would block ordinary words; they are never output anyway

type Text = { content: { type: 'text'; text: string }[]; isError?: boolean }
const reply = (text: string, isError = false): Text => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) })

// Last line of defense: if a secret value somehow ended up in the text, send nothing of it.
// Checks the raw value and its JSON-escaped form (a PEM key has newlines and quotes that JSON escapes).
function guard(snap: Snapshot, text: string, isError: boolean): Text {
  const secrets = snap.credentials.flatMap(({ data: d }) => [isPublic(d.kind) ? '' : d.value, d.previous?.value ?? ''])
  const forms = secrets.filter((v) => v.length >= MIN_GUARD_LENGTH).flatMap((v) => [v, JSON.stringify(v).slice(1, -1)])
  if (forms.some((v) => text.includes(v))) {
    return reply('Result withheld: it would have contained a secret value. Check the provider, label and notes fields in the app.', true)
  }
  return reply(text, isError)
}

export function createServer(deps: { getSnapshot: () => Promise<Snapshot> }): McpServer {
  const server = new McpServer({ name: 'authtracker', version: '2.0.0' })

  // Fetches and decrypts fresh data on every call, so a revoked access code stops working at once.
  async function run(fn: (snap: Snapshot) => unknown): Promise<Text> {
    let snap: Snapshot | null = null
    try {
      snap = await deps.getSnapshot()
      return guard(snap, JSON.stringify(await fn(snap), null, 2), false)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Something went wrong'
      return snap ? guard(snap, message, true) : reply(message, true)
    }
  }

  const readOnly = { readOnlyHint: true, openWorldHint: false }

  // Asks the user (not the AI) to confirm a write, via MCP elicitation. No support, an error,
  // a decline or a cancel all count as "no".
  // The fixed warning comes first; text from the AI or synced data (provider, path, names) comes after it,
  // with control and text-direction characters removed so it can't fake extra lines.
  async function confirm(req: ConfirmRequest): Promise<boolean> {
    if (!server.server.getClientCapabilities()?.elicitation?.form) return false
    try {
      const answer = await server.server.elicitInput({
        message:
          `⚠ ${req.reason}\n` +
          `AuthTracker: write the ${req.env} keys of ${stripUnsafe(req.provider)} to ${stripUnsafe(req.file)}?\n` +
          `Variables: ${req.names.map(stripUnsafe).join(', ')}`,
        requestedSchema: { type: 'object', properties: {} },
      })
      return answer.action === 'accept'
    } catch {
      return false
    }
  }

  server.registerTool('list_providers', {
    title: 'List providers',
    description: `List the API providers in AuthTracker (name, credential count, environments, linked login email, expiring/expired counts). Optional query filters by name, org, label or .env name. ${NEVER}`,
    inputSchema: { query: z.string().max(200).optional().describe('Text to search for, e.g. "stripe"') },
    annotations: readOnly,
  }, ({ query }) => run((snap) => listProviders(snap, query)))

  server.registerTool('get_provider', {
    title: 'Get provider',
    description: `Show one provider's credentials: id, label, kind, environment, .env name, where used, notes, expiry and last 4 characters. Full values only for public kinds (publishable key, client ID, access key ID, project ID). If several providers share the name, the candidates with ids are returned; call again with the id. ${NEVER}`,
    inputSchema: { name: z.string().min(1).max(200).describe('Provider name or id') },
    annotations: readOnly,
  }, ({ name }) => run((snap) => getProvider(snap, name)))

  server.registerTool('find_login', {
    title: 'Find login',
    description: 'Find saved logins by site, URL, email or workspace: sign-in methods, 2FA type, recovery location, workspace, billing and linked providers. No passwords are stored, and secret values are never returned.',
    inputSchema: { query: z.string().max(200).describe('Text to search for; empty lists all logins') },
    annotations: readOnly,
  }, ({ query }) => run((snap) => findLogin(snap, query)))

  server.registerTool('expiring', {
    title: 'Expiring credentials',
    description: `List credentials that are expired or expire within the given number of days, plus old keys waiting to be deleted after a replace. ${NEVER}`,
    inputSchema: { days: z.number().int().min(0).max(3650).optional().describe('Window in days (default 30)') },
    annotations: readOnly,
  }, ({ days }) => run((snap) => expiring(snap, days)))

  server.registerTool('write_env', {
    title: 'Write .env file',
    description:
      "Write one provider's credentials for one environment as NAME=value lines into a project's .env file. The values are written straight to disk by this program and are never returned to you, never shown in chat; the result lists only the names written plus warnings. " +
      'path must be the absolute path of a file named .env or .env.<something> (e.g. C:\\code\\shop\\.env.local). mode "merge" (default) keeps other lines and updates matching names; "replace" rewrites the file. An existing file is backed up first (<file>.bak, later ones <file>.bak-<time>). ' +
      'It refuses a file git does not ignore; live/production keys, or a folder outside a git repo, need the user to confirm in a prompt. Do not read the .env file afterwards.',
    inputSchema: {
      provider: z.string().min(1).max(200).describe('Provider name or id'),
      env: z.enum(ENVS).describe('Which environment to write'),
      path: z.string().min(1).max(4096).describe('Absolute path of the .env file'),
      mode: z.enum(['merge', 'replace']).optional().describe('merge (default) or replace'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ provider, env, path, mode }) => run((snap) => writeEnv(snap, { provider, env, path, mode: mode ?? 'merge' }, confirm)))

  return server
}
