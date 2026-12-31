import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { fetchSnapshot, openSnapshot } from './client'
import { loadConfig } from './config'
import { findGit } from './envFile'
import { createServer } from './server'

// Entry point: `npm run mcp`. Claude Code starts this and talks to it over stdin/stdout,
// so nothing may be printed to stdout. Nothing secret is ever printed anywhere.

const NOT_SET_UP = 'AuthTracker is not set up on this computer — run npm run mcp:setup in the AuthTracker folder.'

async function getSnapshot() {
  const cfg = await loadConfig()
  if (!cfg) throw new Error(NOT_SET_UP)
  return openSnapshot(cfg.vaultKey, await fetchSnapshot(cfg))
}

void findGit() // find git once at startup, from PATH only

createServer({ getSnapshot })
  .connect(new StdioServerTransport())
  .catch(() => {
    console.error('AuthTracker MCP server could not start.')
    process.exit(1)
  })
