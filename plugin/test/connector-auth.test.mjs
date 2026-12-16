import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accessTokenFor, validCredential } from '../lib/connector-auth.js'

const graph = { provider: 'graph-mail', accountId: 'acct-1' }
const credential = { accountId: 'acct-1', clientId: 'client-1', refreshToken: 'refresh-old-123', scope: 'offline_access https://graph.microsoft.com/Mail.Read', token: 'expired-token-0000', expiresAt: 0 }

test('graph-mail refresh token renews at Microsoft identity platform and keeps the rotated token', async () => {
  let seen, written
  const fetch = async (url, init) => { seen = { url, body: new URLSearchParams(init.body), redirect: init.redirect };return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: 'fresh-access-token-1', expires_in: 3599, refresh_token: 'refresh-new-456' }) } }
  assert.equal(validCredential(credential, 'acct-1'), true)
  const token = await accessTokenFor(graph, { credential, fetch, now: () => 1000, write: v => { written = v } })
  assert.equal(token, 'fresh-access-token-1')
  assert.equal(seen.url, 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token')
  assert.equal(seen.redirect, 'error')
  assert.equal(seen.body.get('grant_type'), 'refresh_token')
  assert.equal(seen.body.get('client_id'), 'client-1')
  assert.equal(seen.body.get('scope'), credential.scope)
  assert.equal(written.refreshToken, 'refresh-new-456')
  assert.equal(written.expiresAt, 1000 + 3599 * 1000)
})

test('graph-mail invalid_grant asks for a new sign-in instead of retrying', async () => {
  const fetch = async () => ({ ok: false, status: 400, headers: new Headers(), json: async () => ({ error: 'invalid_grant' }) })
  await assert.rejects(accessTokenFor(graph, { credential, fetch, now: () => 1000, write: () => assert.fail('must not write') }), e => e.code === 'AUTHENTICATION_REQUIRED')
})

test('gmail refresh does not send a scope it never stored', async () => {
  let body
  const fetch = async (url, init) => { body = new URLSearchParams(init.body);return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: 'gmail-access-token-1', expires_in: 3600 }) } }
  const { scope, ...noScope } = credential
  await accessTokenFor({ provider: 'gmail', accountId: 'acct-1' }, { credential: noScope, fetch, now: () => 0, write: () => {} })
  assert.equal(body.has('scope'), false)
})
