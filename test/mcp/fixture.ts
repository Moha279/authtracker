import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AccountRow, CredentialData } from '../../src/shared/types'
import type { Snapshot } from '../../mcp/src/client'

// A decrypted snapshot shared by the MCP tests. Every non-public value is listed in SECRETS.
export const today = new Date('2026-11-25T15:00:00Z')
export const plus = (n: number) => new Date(Date.UTC(2026, 10, 25 + n)).toISOString().slice(0, 10)

const cred = (o: Partial<CredentialData>): CredentialData => ({
  label: '', kind: 'secret', env: 'none', value: '', envName: '', usedIn: '', notes: '', expires: '', rotated: '', previous: null, ...o,
})

const meta = (org: string, loginId: string | null = null) => ({ template: 'Stripe', loginId, org, dashboardUrl: '', notes: '' })

const account: AccountRow = {
  id: 'a1', name: 'Stripe', url: 'https://dashboard.stripe.com', email: 'owner@acme.test', method: 'google', methods: ['google'],
  tfa: 'app', recoveryLocation: '1Password', workspace: 'Acme', billing: 'Visa', createdAt: '', updatedAt: '',
}

export const SECRETS = [
  'sk_test_SECRETVALUE1111', 'sk_live_SECRETLIVE3333', 'sk_live_OLDPREVIOUS4444', 'whsec_WEBHOOK5555',
  'ghp_TOKEN6666', 'ghp_EXPIRED7777', 'sk_test_OTHERACCOUNT8888', 'zz99',
]

export function fixture(): Snapshot {
  return {
    providers: [
      { id: 'p1', name: 'Stripe', meta: meta('Acme', 'a1') },
      { id: 'p2', name: 'Stripe', meta: meta('Side') },
      { id: 'p3', name: 'GitHub', meta: { ...meta(''), template: 'GitHub' } },
    ],
    credentials: [
      { id: 'c1', providerId: 'p1', data: cred({ label: 'Secret key', env: 'test', value: SECRETS[0], envName: 'STRIPE_SECRET_KEY', usedIn: 'shop' }) },
      { id: 'c2', providerId: 'p1', data: cred({ label: 'Publishable key', kind: 'publishable', env: 'test', value: 'pk_test_PUBLIC2222', envName: 'STRIPE_PUBLISHABLE_KEY' }) },
      {
        id: 'c3', providerId: 'p1',
        data: cred({ label: 'Secret key', env: 'live', value: SECRETS[1], envName: 'STRIPE_SECRET_KEY', previous: { value: SECRETS[2], replacedOn: plus(-4), deleteBy: plus(3) } }),
      },
      { id: 'c4', providerId: 'p1', data: cred({ label: 'Webhook', kind: 'webhook', env: 'test', value: SECRETS[3] }) },
      { id: 'c5', providerId: 'p3', data: cred({ label: 'CI token', kind: 'token', value: SECRETS[4], expires: plus(10) }) },
      { id: 'c6', providerId: 'p3', data: cred({ label: 'Old token', kind: 'token', value: SECRETS[5], expires: plus(-2) }) },
      { id: 'c7', providerId: 'p2', data: cred({ label: 'Secret key', env: 'test', value: SECRETS[6], envName: 'STRIPE_SECRET_KEY' }) },
      { id: 'c8', providerId: 'p3', data: cred({ label: 'Tiny', kind: 'other', value: SECRETS[7] }) },
    ],
    accounts: [account],
    unreadable: 0,
  }
}

// ---- Temp folders and git repos for the .env writer tests ----

const dirs: string[] = []

export async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atk-mcp-'))
  dirs.push(dir)
  return dir
}

export async function cleanTempDirs(): Promise<void> {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true })
}

// A fresh git repo whose .gitignore holds `ignore`.
export async function gitRepo(ignore: string): Promise<string> {
  const dir = await tempDir()
  execFileSync('git', ['init', '-q'], { cwd: dir })
  await fs.writeFile(path.join(dir, '.gitignore'), ignore)
  return dir
}
