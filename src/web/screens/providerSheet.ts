// Edit a provider: name, login used, account / project. Also "Delete provider" with a confirm.
import { ApiError, api } from '../api'
import { sealMeta } from '../credentials'
import { errorBox, h, onClick, onSubmit } from '../dom'
import { UserMessage } from '../errors'
import { deleteProviderText, type OpenProvider } from '../keysData'
import { normalizeProvider, providerKey } from '../../shared/providers'
import { cancelButton, field, foot, loginSelect, openSheet, saving, textInput, type KeysContext } from './credentialSheet'

export function openEditProviderSheet(ctx: KeysContext, p: OpenProvider): void {
  const name = textInput('e.g. Resend', p.row.name)
  const login = loginSelect(ctx.accounts(), p.meta.loginId)
  const org = textInput('e.g. Org acme · project shop-prod', p.meta.org)
  const error = errorBox()

  const save = h('button', { type: 'submit', class: 'btn primary' }, 'Save')
  const remove = h('button', { type: 'button', class: 'btn danger' }, 'Delete provider')
  remove.addEventListener('click', () => openDeleteProviderConfirm(ctx, p))

  const form = h('form', { class: 'sheet-body', novalidate: '' },
    h('h3', {}, `Edit ${p.row.name}`),
    field('ep-name', 'Name', name),
    field('ep-login', 'Login used', login),
    field('ep-org', 'Account / project (optional)', org),
    error,
    h('div', { class: 'foot' }, remove, h('div', { class: 'spacer' }), cancelButton(ctx), save))

  onSubmit(form, save, error, () => saving(ctx, { providerId: p.row.id }, async () => {
    const newName = normalizeProvider(name.value)
    if (!newName) {
      name.focus()
      throw new UserMessage('Give it a name.')
    }
    const clash = ctx.providers().find((x) => x.row.id !== p.row.id && providerKey(x.row.name) === providerKey(newName))
    if (clash) {
      name.focus()
      throw new UserMessage(`You already have a provider called ${clash.row.name}.`)
    }
    const meta = { ...p.meta, loginId: login.value || null, org: org.value.trim() }
    await api(`/api/providers/${p.row.id}`, {
      method: 'PUT',
      body: JSON.stringify({ name: newName, meta: await sealMeta(ctx.key, meta), updatedAt: p.row.updatedAt }),
    })
    ctx.dialog.close()
    await ctx.reload()
    ctx.toast('Saved')
  }))

  openSheet(ctx, form)
}

// The in-page confirm, shown in the same sheet.
function openDeleteProviderConfirm(ctx: KeysContext, p: OpenProvider): void {
  const error = errorBox()
  const del = h('button', { type: 'button', class: 'btn primary danger-fill' }, 'Delete')
  onClick(del, error, async () => {
    try {
      await api(`/api/providers/${p.row.id}`, { method: 'DELETE' })
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e // 404: already gone
    }
    ctx.dialog.close()
    await ctx.reload() // the provider is gone, so the tab goes back to the list
    ctx.toast(`${p.row.name} deleted`)
  })
  const back = h('button', { type: 'button', class: 'btn' }, 'Cancel')
  back.addEventListener('click', () => openEditProviderSheet(ctx, p))
  openSheet(ctx, h('div', { class: 'sheet-body' },
    h('h3', {}, `Delete ${p.row.name}?`),
    h('p', { class: 'hint' }, deleteProviderText(p.row.name, p.creds.length)),
    error,
    foot(back, del)))
  back.focus({ preventScroll: true })
}
