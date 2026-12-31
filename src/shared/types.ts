export type SignInMethod = 'google' | 'github' | 'apple' | 'microsoft' | 'email' | 'passkey' | 'other'
export const SIGN_IN_METHODS: SignInMethod[] = ['google', 'github', 'apple', 'microsoft', 'email', 'passkey', 'other']
export type KeyType = 'secret' | 'public'

export interface ApiKeyRow {
  id: string
  provider: string
  type: KeyType
  ciphertext: string
  createdAt: string
}

export interface AccountRow {
  id: string
  name: string
  url: string
  email: string
  method: SignInMethod // always methods[0], kept for older clients
  methods: SignInMethod[] // at least one
  tfa: TfaType
  recoveryLocation: string
  workspace: string
  billing: string
  createdAt: string
  updatedAt: string
}

export type EnvTag = 'live' | 'test' | 'prod' | 'staging' | 'dev' | 'none'
export type CredentialKind =
  | 'publishable' | 'secret' | 'restricted' | 'webhook' | 'clientId' | 'clientSecret'
  | 'token' | 'accessKeyId' | 'connection' | 'privateKey' | 'projectId' | 'other'
export type TfaType = 'app' | 'sms' | 'passkey' | 'key' | 'none' | 'unknown'
export const TFA_TYPES: TfaType[] = ['app', 'sms', 'passkey', 'key', 'none', 'unknown']

// What the server stores. Only name is plaintext; meta and data are ciphertext.
export interface ProviderRow {
  id: string
  name: string
  meta: string
  createdAt: string
  updatedAt: string
}

export interface CredentialRow {
  id: string
  providerId: string
  data: string
  createdAt: string
  updatedAt: string
}

// What lives inside the ciphertext (decrypted in the browser only).
export interface ProviderMeta {
  template: string
  loginId: string | null
  org: string
  dashboardUrl: string
  notes: string
}

export interface CredentialData {
  label: string
  kind: CredentialKind
  env: EnvTag
  value: string
  envName: string
  usedIn: string
  notes: string
  expires: string
  rotated: string
  previous: null | { value: string; replacedOn: string; deleteBy: string }
}
