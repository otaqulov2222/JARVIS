/**
 * Zero-dependency Google OAuth2 (PKCE S256 + Loopback) Gmail REST API client
 * for standalone JARVIS Bridge — NO 2-Step Verification / App Password required!
 *
 * Security invariants:
 *   - Strict HTTPS allowlist (`gmail.googleapis.com`, `oauth2.googleapis.com`, `www.googleapis.com`).
 *   - Loopback callback ONLY (`127.0.0.1`) with PKCE S256 + CSPRNG state check.
 *   - Read calls use HTTP GET only (NEVER marks unread emails as read).
 *   - Redacts OTP/verification codes before returning message text/snippets.
 *   - Never logs, prints, or returns client secrets, access tokens, or refresh tokens.
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  buildMimeEmail,
  classifyEmail,
  extractEmailAddress,
  redactOtpCodes,
  stripHtmlToText,
} from './gmail-codec.mjs'

export const GMAIL_OAUTH_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/userinfo.email',
])

export const ALLOWED_OAUTH_HOSTS = new Set([
  'gmail.googleapis.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
  'accounts.google.com',
])

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const DEFAULT_TIMEOUT_MS = 12_000

export function isAllowedOAuthUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return ALLOWED_OAUTH_HOSTS.has(u.hostname.toLowerCase())
}

export function generatePkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function generateOAuthState() {
  return randomBytes(16).toString('base64url')
}

export function buildGoogleAuthUrl({
  clientId,
  redirectUri,
  state,
  codeChallenge,
  loginHint = null,
  scopes = GMAIL_OAUTH_SCOPES,
}) {
  const params = new URLSearchParams({
    client_id: String(clientId),
    redirect_uri: String(redirectUri),
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state: String(state),
    code_challenge: String(codeChallenge),
    code_challenge_method: 'S256',
  })
  if (loginHint) params.set('login_hint', String(loginHint))
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
}

export function parseGoogleCredentialsJson(raw) {
  const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
  const inner = obj?.installed ?? obj?.web ?? obj
  const clientId = String(inner?.client_id ?? '').trim()
  const clientSecret = String(inner?.client_secret ?? '').trim()
  if (!clientId || !clientId.includes('.apps.googleusercontent.com')) {
    throw new Error('Google OAuth credentials.json ichida yaroqli client_id topilmadi.')
  }
  return {
    clientId,
    clientSecret: clientSecret || null,
    tokenUri: isAllowedOAuthUrl(inner?.token_uri) ? inner.token_uri : TOKEN_ENDPOINT,
  }
}

export async function exchangeCodeForTokens({
  credentials,
  code,
  redirectUri,
  codeVerifier,
  fetchFn = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const tokenUrl = credentials.tokenUri || TOKEN_ENDPOINT
  if (!isAllowedOAuthUrl(tokenUrl)) throw new Error('OAuth token manzili bloklandi.')
  const body = new URLSearchParams({
    client_id: credentials.clientId,
    code: String(code),
    redirect_uri: String(redirectUri),
    grant_type: 'authorization_code',
    code_verifier: String(codeVerifier),
  })
  if (credentials.clientSecret) body.set('client_secret', credentials.clientSecret)
  const res = await fetchFn(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.access_token) {
    throw new Error(`Google OAuth token almashish xatosi (${res.status}): ${String(data?.error_description || data?.error || 'unknown').slice(0, 120)}`)
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 - 60_000,
    scope: data.scope || GMAIL_OAUTH_SCOPES.join(' '),
  }
}

export async function refreshAccessToken({
  credentials,
  token,
  fetchFn = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (token?.accessToken && Number(token.expiresAt) > Date.now() + 30_000) {
    return { token, refreshed: false }
  }
  if (!token?.refreshToken) {
    throw new Error('Google OAuth refresh_token mavjud emas — akkauntni qayta ulang.')
  }
  const tokenUrl = credentials.tokenUri || TOKEN_ENDPOINT
  if (!isAllowedOAuthUrl(tokenUrl)) throw new Error('OAuth token manzili bloklandi.')
  const body = new URLSearchParams({
    client_id: credentials.clientId,
    refresh_token: token.refreshToken,
    grant_type: 'refresh_token',
  })
  if (credentials.clientSecret) body.set('client_secret', credentials.clientSecret)
  const res = await fetchFn(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.access_token) {
    throw new Error(`Google OAuth token yangilash xatosi (${res.status}): ${String(data?.error || 'invalid_grant').slice(0, 80)}`)
  }
  const updated = {
    ...token,
    accessToken: data.access_token,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 - 60_000,
    ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
  }
  return { token: updated, refreshed: true }
}

export async function fetchUserEmail({ accessToken, fetchFn = fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!isAllowedOAuthUrl(USERINFO_URL)) throw new Error('Userinfo manzili bloklandi.')
  const res = await fetchFn(USERINFO_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.email) {
    throw new Error(`Google akkaunt emailini olib bo‘lmadi (${res.status}).`)
  }
  return String(data.email).trim().toLowerCase()
}

function getHeader(headers, name) {
  const n = name.toLowerCase()
  return (Array.isArray(headers) ? headers : []).find((h) => String(h?.name ?? '').toLowerCase() === n)?.value ?? ''
}

function decodeBase64UrlUtf8(data) {
  if (!data) return ''
  return Buffer.from(String(data).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}

function extractGmailPayloadText(payload) {
  if (!payload) return ''
  const mime = String(payload.mimeType ?? '').toLowerCase()
  if (mime === 'text/plain' && payload.body?.data) {
    return decodeBase64UrlUtf8(payload.body.data).trim()
  }
  if (Array.isArray(payload.parts)) {
    let htmlFallback = ''
    for (const part of payload.parts) {
      const pMime = String(part?.mimeType ?? '').toLowerCase()
      if (pMime === 'text/plain' && part.body?.data) {
        return decodeBase64UrlUtf8(part.body.data).trim()
      }
      if (pMime.startsWith('multipart/')) {
        const nested = extractGmailPayloadText(part)
        if (nested) return nested
      }
      if (pMime === 'text/html' && part.body?.data && !htmlFallback) {
        htmlFallback = stripHtmlToText(decodeBase64UrlUtf8(part.body.data))
      }
    }
    if (htmlFallback) return htmlFallback
  }
  if (payload.body?.data) {
    const raw = decodeBase64UrlUtf8(payload.body.data)
    return mime.includes('html') ? stripHtmlToText(raw) : raw.trim()
  }
  return ''
}

function makeSignal(timeoutMs, externalSignal) {
  const t = AbortSignal.timeout(timeoutMs)
  if (externalSignal && typeof AbortSignal.any === 'function') return AbortSignal.any([t, externalSignal])
  return externalSignal || t
}

/**
 * Strictly READ-ONLY Gmail REST API inbox listing (HTTP GET only).
 * NEVER alters unread labels!
 */
export async function oauthListInbox({
  email,
  credentials,
  token,
  onTokenUpdated = null,
  max = 10,
  unreadOnly = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  fetchFn = fetch,
}) {
  const ref = await refreshAccessToken({ credentials, token, fetchFn, timeoutMs })
  const activeToken = ref.token
  if (ref.refreshed && onTokenUpdated) onTokenUpdated(email, activeToken)

  const hdrs = { Authorization: `Bearer ${activeToken.accessToken}` }
  const sig = makeSignal(timeoutMs, signal)
  const q = encodeURIComponent(unreadOnly ? 'is:unread in:inbox' : 'in:inbox')
  const limit = Math.max(1, Math.min(25, Number(max) || 10))
  const listUrl = `${GMAIL_API_BASE}/messages?q=${q}&maxResults=${limit}`
  const labelUrl = `${GMAIL_API_BASE}/labels/INBOX`
  if (!isAllowedOAuthUrl(listUrl) || !isAllowedOAuthUrl(labelUrl)) {
    throw new Error('Gmail API manzili bloklandi.')
  }

  const [listRes, labelRes] = await Promise.all([
    fetchFn(listUrl, { method: 'GET', headers: hdrs, signal: sig }),
    fetchFn(labelUrl, { method: 'GET', headers: hdrs, signal: sig }),
  ])
  if (!listRes.ok) throw new Error(`Gmail API ro‘yxat xatosi (${listRes.status}).`)
  const listData = await listRes.json()
  const labelData = labelRes.ok ? await labelRes.json() : {}
  const stubs = Array.isArray(listData?.messages) ? listData.messages.slice(0, limit) : []

  const metaParams = 'format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Reply-To'
  const detailResults = await Promise.all(
    stubs.map(async (s) => {
      const u = `${GMAIL_API_BASE}/messages/${encodeURIComponent(s.id)}?${metaParams}`
      const r = await fetchFn(u, { method: 'GET', headers: hdrs, signal: sig })
      if (!r.ok) return null
      return r.json()
    }),
  )

  const messages = []
  for (const m of detailResults) {
    if (!m?.id) continue
    const mh = m.payload?.headers ?? []
    const fromRaw = getHeader(mh, 'From')
    const fromEmail = extractEmailAddress(fromRaw)
    const fromName = fromRaw.replace(/<[^>]+>/g, '').replace(/^["']|["']$/g, '').trim()
    const subject = getHeader(mh, 'Subject') || '(mavzusiz)'
    const snippet = redactOtpCodes(stripHtmlToText(m.snippet || '')).slice(0, 220)
    const unread = Array.isArray(m.labelIds) && m.labelIds.includes('UNREAD')
    const category = classifyEmail({ from: fromRaw, subject, snippet })
    messages.push({
      uid: m.id,
      threadId: m.threadId || null,
      unread,
      from: fromRaw,
      fromName,
      fromEmail,
      subject,
      date: getHeader(mh, 'Date') || '',
      messageId: getHeader(mh, 'Message-ID') || null,
      references: getHeader(mh, 'References') || null,
      snippet,
      category,
    })
  }

  return {
    ok: true,
    verified: true,
    authMode: 'oauth2',
    email,
    unreadCount: Number(labelData?.messagesUnread ?? messages.filter((x) => x.unread).length),
    totalCount: Number(labelData?.messagesTotal ?? messages.length),
    messages,
    fetchedAt: new Date().toISOString(),
  }
}

/** Read one specific Gmail message body via REST API GET (OTP codes redacted). */
export async function oauthGetMessage({
  email,
  credentials,
  token,
  onTokenUpdated = null,
  uid,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  fetchFn = fetch,
}) {
  const ref = await refreshAccessToken({ credentials, token, fetchFn, timeoutMs })
  const activeToken = ref.token
  if (ref.refreshed && onTokenUpdated) onTokenUpdated(email, activeToken)

  const url = `${GMAIL_API_BASE}/messages/${encodeURIComponent(String(uid))}?format=full`
  if (!isAllowedOAuthUrl(url)) throw new Error('Gmail API manzili bloklandi.')
  const res = await fetchFn(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${activeToken.accessToken}` },
    signal: makeSignal(timeoutMs, signal),
  })
  if (!res.ok) throw new Error(`Gmail API xat o‘qish xatosi (${res.status}).`)
  const m = await res.json()
  const mh = m.payload?.headers ?? []
  const fromRaw = getHeader(mh, 'From')
  return {
    ok: true,
    verified: true,
    authMode: 'oauth2',
    email,
    uid: m.id,
    threadId: m.threadId || null,
    unread: Array.isArray(m.labelIds) && m.labelIds.includes('UNREAD'),
    from: fromRaw,
    replyTo: extractEmailAddress(getHeader(mh, 'Reply-To') || fromRaw),
    subject: getHeader(mh, 'Subject') || '(mavzusiz)',
    date: getHeader(mh, 'Date') || '',
    messageId: getHeader(mh, 'Message-ID') || null,
    references: getHeader(mh, 'References') || null,
    body: redactOtpCodes(extractGmailPayloadText(m.payload)).slice(0, 2500),
  }
}

/** Send an email or threaded reply via Gmail REST API `messages/send`. */
export async function oauthSendEmail({
  email,
  credentials,
  token,
  onTokenUpdated = null,
  displayName = 'Firdavs',
  to,
  subject,
  body,
  inReplyTo = null,
  references = null,
  threadId = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  fetchFn = fetch,
}) {
  const ref = await refreshAccessToken({ credentials, token, fetchFn, timeoutMs })
  const activeToken = ref.token
  if (ref.refreshed && onTokenUpdated) onTokenUpdated(email, activeToken)

  const { raw, messageId } = buildMimeEmail({ from: email, displayName, to, subject, body, inReplyTo, references })
  const rawB64Url = Buffer.from(raw, 'utf8').toString('base64url')
  const sendUrl = `${GMAIL_API_BASE}/messages/send`
  if (!isAllowedOAuthUrl(sendUrl)) throw new Error('Gmail API manzili bloklandi.')

  const payload = { raw: rawB64Url }
  if (threadId) payload.threadId = String(threadId)

  const res = await fetchFn(sendUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${activeToken.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: makeSignal(timeoutMs, signal),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.id) {
    throw new Error(`Gmail API yuborish xatosi (${res.status}): ${String(data?.error?.message || 'unknown').slice(0, 120)}`)
  }
  return {
    ok: true,
    verified: true,
    authMode: 'oauth2',
    from: email,
    to: String(to).trim(),
    subject,
    messageId,
    gmailId: data.id,
    threadId: data.threadId || threadId || null,
    sentAt: new Date().toISOString(),
  }
}

/**
 * Mark unread Gmail inbox messages as read via official `messages/batchModify`
 * (chunks of up to 1000 IDs). Requires `gmail.modify` OAuth2 scope.
 */
export async function oauthMarkRead({
  email,
  credentials,
  token,
  onTokenUpdated = null,
  messageIds = null,
  maxMessages = 5000,
  timeoutMs = 20_000,
  signal,
  fetchFn = fetch,
}) {
  const ref = await refreshAccessToken({ credentials, token, fetchFn, timeoutMs })
  const activeToken = ref.token
  if (ref.refreshed && onTokenUpdated) onTokenUpdated(email, activeToken)

  const hdrs = { Authorization: `Bearer ${activeToken.accessToken}`, 'Content-Type': 'application/json' }
  const sig = makeSignal(timeoutMs, signal)

  let ids = Array.isArray(messageIds) && messageIds.length > 0 ? messageIds.map(String) : []
  if (ids.length === 0) {
    let pageToken = null
    const q = encodeURIComponent('is:unread in:inbox')
    while (ids.length < maxMessages) {
      const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      const u = `${GMAIL_API_BASE}/messages?q=${q}&maxResults=500${pageParam}`
      if (!isAllowedOAuthUrl(u)) throw new Error('Gmail API manzili bloklandi.')
      const r = await fetchFn(u, { method: 'GET', headers: hdrs, signal: sig })
      if (!r.ok) {
        if (r.status === 403) {
          throw new Error('gmail.modify ruxsati yetarli emas — node .\\scripts\\setup-gmail-oauth.mjs ni qayta ishga tushiring.')
        }
        throw new Error(`Gmail API ro‘yxat xatosi (${r.status}).`)
      }
      const d = await r.json()
      const batch = Array.isArray(d?.messages) ? d.messages.map((m) => m.id).filter(Boolean) : []
      ids.push(...batch)
      if (!d?.nextPageToken || batch.length === 0) break
      pageToken = d.nextPageToken
    }
    ids = ids.slice(0, maxMessages)
  }

  if (ids.length === 0) {
    return { ok: true, verified: true, authMode: 'oauth2', email, markedCount: 0 }
  }

  const batchUrl = `${GMAIL_API_BASE}/messages/batchModify`
  if (!isAllowedOAuthUrl(batchUrl)) throw new Error('Gmail API manzili bloklandi.')
  let markedCount = 0
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000)
    const r = await fetchFn(batchUrl, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ ids: chunk, removeLabelIds: ['UNREAD'] }),
      signal: sig,
    })
    if (!r.ok) {
      if (r.status === 403) {
        throw new Error('gmail.modify ruxsati yo‘q — node .\\scripts\\setup-gmail-oauth.mjs ni qayta ishga tushiring.')
      }
      throw new Error(`Gmail API batchModify xatosi (${r.status}).`)
    }
    markedCount += chunk.length
  }

  return { ok: true, verified: true, authMode: 'oauth2', email, markedCount }
}
