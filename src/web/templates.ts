import type { CredentialKind, EnvTag } from '../shared/types'

// Known providers: colour, dashboard link, usual environments, key slots and .env names.
export interface Template {
  color: string
  dashboardUrl: string
  envs: EnvTag[]
  slots: CredentialKind[]
  envName: Partial<Record<CredentialKind, string>>
}

export const TEMPLATES: Record<string, Template> = {
  Stripe: { color: '#635bff', dashboardUrl: 'https://dashboard.stripe.com/apikeys', envs: ['test', 'live'], slots: ['publishable', 'secret', 'webhook'], envName: { publishable: 'STRIPE_PUBLISHABLE_KEY', secret: 'STRIPE_SECRET_KEY', webhook: 'STRIPE_WEBHOOK_SECRET' } },
  OpenAI: { color: '#10a37f', dashboardUrl: 'https://platform.openai.com/api-keys', envs: ['none'], slots: ['secret', 'projectId'], envName: { secret: 'OPENAI_API_KEY', projectId: 'OPENAI_PROJECT_ID' } },
  Anthropic: { color: '#c96442', dashboardUrl: 'https://console.anthropic.com/settings/keys', envs: ['none'], slots: ['secret'], envName: { secret: 'ANTHROPIC_API_KEY' } },
  AWS: { color: '#ff9900', dashboardUrl: 'https://console.aws.amazon.com/iam', envs: ['prod', 'dev'], slots: ['accessKeyId', 'secret'], envName: { accessKeyId: 'AWS_ACCESS_KEY_ID', secret: 'AWS_SECRET_ACCESS_KEY' } },
  GitHub: { color: '#24292f', dashboardUrl: 'https://github.com/settings/tokens', envs: ['none'], slots: ['token'], envName: { token: 'GITHUB_TOKEN' } },
  'Google OAuth': { color: '#4285f4', dashboardUrl: 'https://console.cloud.google.com/apis/credentials', envs: ['dev', 'prod'], slots: ['clientId', 'clientSecret'], envName: { clientId: 'GOOGLE_CLIENT_ID', clientSecret: 'GOOGLE_CLIENT_SECRET' } },
  Supabase: { color: '#3ecf8e', dashboardUrl: 'https://supabase.com/dashboard', envs: ['dev', 'prod'], slots: ['projectId', 'publishable', 'secret'], envName: { projectId: 'SUPABASE_URL', publishable: 'SUPABASE_PUBLISHABLE_KEY', secret: 'SUPABASE_SECRET_KEY' } },
  Cloudflare: { color: '#f38020', dashboardUrl: 'https://dash.cloudflare.com/profile/api-tokens', envs: ['none'], slots: ['token', 'projectId'], envName: { token: 'CLOUDFLARE_API_TOKEN', projectId: 'CLOUDFLARE_ACCOUNT_ID' } },
  Clerk: { color: '#6c47ff', dashboardUrl: 'https://dashboard.clerk.com', envs: ['dev', 'prod'], slots: ['publishable', 'secret'], envName: { publishable: 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', secret: 'CLERK_SECRET_KEY' } },
  Custom: { color: '#5b6b80', dashboardUrl: '', envs: ['none'], slots: [], envName: {} },
}
