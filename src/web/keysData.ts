// Pure logic for the Keys tab (no page code here, so tests and other screens can import it).
import type { AccountRow, CredentialData, CredentialKind, CredentialRow, EnvTag, ProviderMeta, ProviderRow } from '../shared/types'
import { ApiError } from './api'
import { ENV_LABEL, KINDS, isPublic, last4 } from './credentials'
import { TEMPLATES, type Template } from './templates'

// A provider with its meta and credentials decrypted.
// In memory, secret values are cut to their last 4 characters (see hideSecrets):
// the full value is decrypted again from row.data only when copying or saving.
export interface OpenProvider {
  row: ProviderRow
  meta: ProviderMeta
  creds: { row: CredentialRow; data: CredentialData }[]
}

export const ENVS = Object.keys(ENV_LABEL) as EnvTag[]
export const OLD_KEY_DAYS = 7

export const templateOf = (meta: ProviderMeta): Template => TEMPLATES[meta.template] ?? TEMPLATES.Custom

// Keep only what the page may show: public values stay, secret values become their last 4 characters.
export function hideSecrets(d: CredentialData): CredentialData {
  if (isPublic(d.kind)) return { ...d, previous: d.previous && { ...d.previous, value: last4(d.previous.value) } }
  return { ...d, value: last4(d.value), previous: d.previous && { ...d.previous, value: last4(d.previous.value) } }
}

// Search box: name, key labels, "used in" and .env names, ignoring case. Never the values.
export function searchProviders(providers: OpenProvider[], q: string): OpenProvider[] {
  const needle = q.trim().toLowerCase()
  if (!needle) return providers
  return providers.filter((p) =>
    [p.row.name, ...p.creds.flatMap((c) => [c.data.label, c.data.usedIn, c.data.envName])]
      .some((text) => text.toLowerCase().includes(needle)),
  )
}

// Environments that have at least one key, in the fixed order live, test, prod, staging, dev, none.
export const envsPresent = (p: OpenProvider): EnvTag[] => ENVS.filter((e) => p.creds.some((c) => c.data.env === e))

// Environments shown on the provider page: the ones in use plus the template's usual ones.
export function pageEnvs(p: OpenProvider): EnvTag[] {
  const tpl = templateOf(p.meta)
  const used = envsPresent(p)
  return ENVS.filter((e) => used.includes(e) || (tpl.slots.length > 0 && tpl.envs.includes(e)))
}

// Template keys that are still empty in this environment, shown as "Add" rows so nothing is forgotten.
export function missingSlots(p: OpenProvider, env: EnvTag): CredentialKind[] {
  const tpl = templateOf(p.meta)
  if (!tpl.envs.includes(env)) return []
  return tpl.slots.filter((k) => !p.creds.some((c) => c.data.env === env && c.data.kind === k))
}

// Environments offered in the Add sheet.
export function envChoices(p: OpenProvider): EnvTag[] {
  return [...new Set<EnvTag>([...templateOf(p.meta).envs, ...envsPresent(p), 'none'])]
}

// YYYY-MM-DD in UTC (the same day count the attention list uses).
export const isoDay = (d: Date): string => d.toISOString().slice(0, 10)

// Replace a key: the old value is kept as `previous` for 7 days so apps can be updated first.
export function replaceValue(d: CredentialData, newValue: string, today: Date): CredentialData {
  const deleteBy = new Date(today.getTime() + OLD_KEY_DAYS * 86_400_000)
  return {
    ...d,
    value: newValue.trim(),
    rotated: isoDay(today),
    previous: { value: d.value, replacedOn: isoDay(today), deleteBy: isoDay(deleteBy) },
  }
}

// The login linked to a provider: the account, 'none' when not linked, 'removed' when it was deleted.
export function linkedLogin(meta: ProviderMeta, accounts: AccountRow[]): AccountRow | 'none' | 'removed' {
  if (!meta.loginId) return 'none'
  return accounts.find((a) => a.id === meta.loginId) ?? 'removed'
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

// Why a save failed in a way that needs fresh data: 'stale' (changed on another device, 409),
// 'gone' (deleted on another device, 404), or null for anything else.
export function saveProblem(e: unknown): 'stale' | 'gone' | null {
  if (!(e instanceof ApiError)) return null
  if (e.status === 409) return 'stale'
  if (e.status === 404) return 'gone'
  return null
}

// The delete-provider confirm text.
export const deleteProviderText = (name: string, keys: number): string =>
  `This removes ${name} and its ${plural(keys, 'key')} from AuthTracker on all your devices. It does not revoke them at ${name}.`

const ALL_KINDS = Object.keys(KINDS) as CredentialKind[]
const DEFAULT_KINDS: CredentialKind[] = ['secret', 'token']
const CUSTOM_KINDS: CredentialKind[] = ['secret', 'token', 'publishable', 'connection']

// Which key types to show before "More types" is clicked, always in KINDS order.
export function kindChoices(templateSlots: CredentialKind[], selected: CredentialKind | ''): {
  shown: CredentialKind[]
  hasMore: boolean
} {
  const base = templateSlots.length > 0 ? [...templateSlots, ...DEFAULT_KINDS] : CUSTOM_KINDS
  const wanted = new Set<CredentialKind>(selected ? [...base, selected] : base)
  const shown = ALL_KINDS.filter((k) => wanted.has(k))
  return { shown, hasMore: shown.length < ALL_KINDS.length }
}
