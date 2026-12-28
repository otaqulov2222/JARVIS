import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import {
  buildGmailReportUz,
  buildMimeEmail,
  classifyEmail,
  decodeMimeWords,
  extractEmailBodyText,
  isValidEmailAddress,
  redactOtpCodes,
} from '../bridge/gmail/gmail-codec.mjs'
import { GmailService, resolveAccountQuery } from '../bridge/gmail/gmail-service.mjs'
import {
  buildGoogleAuthUrl,
  generatePkcePair,
  isAllowedOAuthUrl,
  oauthListInbox,
  oauthMarkRead,
  oauthSendEmail,
  parseGoogleCredentialsJson,
} from '../bridge/gmail/gmail-oauth.mjs'
import { parseImapFetchBuffer } from '../bridge/gmail/gmail-client.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES, extractSafeReadOnlyToolCall } from '../bridge/ai/orchestrator.mjs'

test('gmail codec decodes RFC 2047 UTF-8/Q headers, strips HTML, redacts OTPs, and blocks header injection', () => {
  assert.equal(
    decodeMimeWords('=?UTF-8?B?0J7Qv9C+0LLQtdGJ0LXQvdC40LUg0YHQuNGB0YLQtdC80Ys=?='),
    'Оповещение системы',
  )
  assert.equal(decodeMimeWords('=?UTF-8?Q?Salom_Firdavs!?='), 'Salom Firdavs!')
  assert.equal(isValidEmailAddress('otaqulov2222@gmail.com'), true)
  assert.equal(isValidEmailAddress('bad\r\nBcc: evil@x.com'), false)

  const body = extractEmailBodyText('<html><style>.x{color:red}</style><body><p>Salom <b>Firdavs</b>!</p></body></html>')
  assert.equal(body, 'Salom Firdavs !')

  assert.equal(redactOtpCodes('Код подтверждения: 482913'), 'Код подтверждения: [MAXFIY_KOD]')
  assert.equal(redactOtpCodes('Your OTP code is 993012.'), 'Your OTP code is [MAXFIY_KOD].')

  assert.equal(classifyEmail({ subject: 'Blocked deployment to vaksinamed-website' }).key, 'texnik_kritik')
  assert.equal(classifyEmail({ subject: 'Оповещение системы безопасности' }).key, 'xavfsizlik')
  assert.equal(classifyEmail({ subject: 'Sale extended: 50% off a year of Pro' }).key, 'yangilik_aksiya')

  const mime = buildMimeEmail({
    from: 'otaqulov2222@gmail.com',
    to: 'partner@example.com',
    subject: 'Salom — loyiha haqida',
    body: 'Assalomu alaykum, ertaga tayyor bo‘ladi.',
    inReplyTo: '<abc123@example.com>',
  })
  assert.ok(mime.raw.includes('In-Reply-To: <abc123@example.com>'))
  assert.ok(mime.raw.includes('To: partner@example.com'))
  assert.throws(() => buildMimeEmail({ from: 'otaqulov2222@gmail.com', to: 'x@y.com\r\nBcc: z@y.com', subject: 'hi', body: 'hi' }))

  // Byte-accurate IMAP FETCH literal parser
  const hdr = 'From: Vercel <notifications@vercel.com>\r\nSubject: Blocked deployment\r\n'
  const txt = 'Your deployment was blocked.'
  const raw = Buffer.from(`* 1 FETCH (UID 42 FLAGS () BODY[HEADER.FIELDS (FROM SUBJECT)] {${Buffer.byteLength(hdr)}}\r\n${hdr} BODY[TEXT]<0> {${Buffer.byteLength(txt)}}\r\n${txt})\r\nA1 OK Success\r\n`)
  const parsed = parseImapFetchBuffer(raw)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].uid, 42)
  assert.equal(parsed[0].unread, true)
  assert.ok(parsed[0].headerRaw.includes('Blocked deployment'))
})

test('gmail service resolves accounts, reports honestly when unconfigured, and never leaks passwords', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-gmail-test-'))
  try {
    const cfg = join(dir, 'accounts.json')
    const svc = new GmailService({
      configPath: cfg,
      credentialsPath: join(dir, 'credentials.json'),
      tokensPath: join(dir, 'tokens.json'),
    })
    const unconf = await svc.readInbox()
    assert.equal(unconf.ok, false)
    assert.equal(unconf.code, 'gmail_not_configured')

    svc.saveAccount({ email: 'otaqulov2222@gmail.com', alias: 'ish', appPassword: 'abcd efgh ijkl mnop' })
    svc.saveAccount({ email: 'saydirasulovfirdavs040507@gmail.com', alias: 'shaxsiy', appPassword: 'qrst uvwx yz12 3456' })
    const status = svc.getStatus()
    assert.equal(status.configuredCount, 2)
    assert.equal(JSON.stringify(status).includes('abcd'), false)
    assert.equal(resolveAccountQuery('otaqulovdan'), 'otaqulov2222@gmail.com')
    assert.equal(resolveAccountQuery('shaxsiy'), 'saydirasulovfirdavs040507@gmail.com')
    assert.equal(resolveAccountQuery('ikkala'), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gmail routing, executive report, two-step safe send confirmation, and write-recovery block', async () => {
  // Intent routing — NEVER hijacks Telegram!
  assert.equal(resolveLanguageTurn({ userText: 'gmaillarimni tekshir' }).intent, 'gmail_read_query')
  assert.equal(resolveLanguageTurn({ userText: 'otaqulov pochtasida nima yangiliklar bor?' }).intent, 'gmail_read_query')
  assert.equal(resolveLanguageTurn({ userText: 'otaqulovdan ali@example.com ga salom deb xat yoz' }).intent, 'gmail_send_query')
  assert.equal(resolveLanguageTurn({ userText: 'oxirgi xatga javob yoz: rahmat, tekshirdim' }).intent, 'gmail_send_query')
  assert.equal(resolveLanguageTurn({ userText: 'telegramdan Ali ga salom deb yoz' }).intent, 'telegram_send')

  // Safe read-only JSON recovery allows gmail_read_inbox, HARD-BLOCKS gmail_send_email!
  assert.equal(extractSafeReadOnlyToolCall('{"tool":"gmail_read_inbox","params":{"unreadOnly":true}}')?.name, 'gmail_read_inbox')
  assert.equal(extractSafeReadOnlyToolCall('{"tool":"gmail_send_email","params":{"to":"a@b.com","subject":"x","body":"y","confirmed":true}}'), null)

  const dir = mkdtempSync(join(tmpdir(), 'jarvis-gmail-orch-'))
  try {
    const cfg = join(dir, 'accounts.json')
    const sent = []
    const svc = new GmailService({
      configPath: cfg,
      credentialsPath: join(dir, 'credentials.json'),
      tokensPath: join(dir, 'tokens.json'),
      listFn: async ({ email }) => ({
        ok: true,
        verified: true,
        email,
        unreadCount: 2,
        totalCount: 10,
        messages: [
          {
            uid: 101,
            unread: true,
            fromName: 'Vercel',
            fromEmail: 'notifications@vercel.com',
            subject: 'Blocked deployment to vaksinamed-website',
            messageId: '<v1@vercel.com>',
            category: { key: 'texnik_kritik', label: 'Shoshilinch / Texnik', priority: 1 },
          },
          {
            uid: 102,
            unread: true,
            fromName: 'Google',
            fromEmail: 'no-reply@accounts.google.com',
            subject: 'Kod 482913 tasdiqlash',
            messageId: '<g1@google.com>',
            category: { key: 'xavfsizlik', label: 'Xavfsizlik', priority: 2 },
          },
        ],
      }),
      sendFn: async (args) => {
        sent.push(args)
        return { ok: true, verified: true, from: args.email, to: args.to, subject: args.subject, sentAt: new Date().toISOString() }
      },
    })
    svc.saveAccount({ email: 'otaqulov2222@gmail.com', alias: 'ish', appPassword: 'abcd efgh ijkl mnop' })
    svc.saveAccount({ email: 'saydirasulovfirdavs040507@gmail.com', alias: 'shaxsiy', appPassword: 'qrst uvwx yz12 3456' })

    const report = buildGmailReportUz([await svc.listFn({ email: 'otaqulov2222@gmail.com', appPassword: 'x' })])
    assert.ok(report.text.includes('Shoshilinch / Texnik'))
    assert.equal(report.text.includes('482913'), false, 'OTP must be redacted from report')

    const orch = new AgentOrchestrator({
      router: null,
      memory: new MemoryStore(),
      toolRegistry: new ToolRegistry({
        workspace: process.cwd(),
        allowWrites: false,
        approvalEngine: new ApprovalEngine(),
        gmailService: svc,
      }),
      useUzbekPrompt: true,
    })

    // 1. Read both accounts
    const r1 = await orch.runTurn({ userText: 'gmaillarimni tekshir' })
    assert.equal(r1.taskState, TASK_STATES.COMPLETED)
    assert.equal(r1.verified, true)
    assert.ok(r1.text.includes('otaqulov2222@gmail.com'))
    assert.ok(r1.text.includes('saydirasulovfirdavs040507@gmail.com'))
    assert.equal(r1.text.includes('482913'), false)

    // 2. Draft email — MUST NOT send before confirmation!
    const r2 = await orch.runTurn({ userText: 'otaqulovdan partner@example.com ga ertaga tayyor deb xat yoz' })
    assert.equal(r2.taskState, TASK_STATES.NEEDS_CLARIFICATION)
    assert.equal(sent.length, 0, 'email MUST NOT send before explicit owner confirmation')
    assert.ok(r2.text.includes('partner@example.com'))
    assert.ok(r2.text.includes('ertaga tayyor'))

    // 3. Cancel draft — zero emails sent
    const r3 = await orch.runTurn({ userText: "yo'q" })
    assert.equal(r3.taskState, TASK_STATES.CANCELLED)
    assert.equal(sent.length, 0)

    // 4. Draft reply to last read message + confirm "ha, yubor"
    const r4 = await orch.runTurn({ userText: 'oxirgi xatga javob yoz: rahmat, tekshirdim' })
    assert.equal(r4.taskState, TASK_STATES.NEEDS_CLARIFICATION)
    assert.equal(sent.length, 0)
    const r5 = await orch.runTurn({ userText: 'ha, yubor' })
    assert.equal(r5.taskState, TASK_STATES.COMPLETED)
    assert.equal(r5.verified, true)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].to, 'notifications@vercel.com')
    assert.equal(sent[0].inReplyTo, '<v1@vercel.com>')
    assert.equal(sent[0].body, 'rahmat, tekshirdim')

    // 5. Direct unconfirmed call MUST be blocked (cannot self-approve!)
    const directBlocked = await orch.toolRegistry.execute('gmail_send_email', {
      to: 'victim@example.com',
      subject: 'Oops',
      body: 'Unconfirmed',
      confirmed: true, // even if an LLM tries passing confirmed: true!
    })
    assert.equal(directBlocked.ok, false)
    assert.equal(sent.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gmail OAuth2 (zero-2FA) enforces HTTPS allowlist, PKCE S256, token refresh, GET-only read, and threaded send', async () => {
  assert.equal(isAllowedOAuthUrl('https://gmail.googleapis.com/gmail/v1/users/me/messages'), true)
  assert.equal(isAllowedOAuthUrl('http://gmail.googleapis.com/gmail/v1/users/me/messages'), false)
  assert.equal(isAllowedOAuthUrl('https://127.0.0.1/token'), false)

  const pkce = generatePkcePair()
  assert.ok(pkce.verifier.length >= 43 && pkce.challenge.length >= 43)
  const url = buildGoogleAuthUrl({
    clientId: '123.apps.googleusercontent.com',
    redirectUri: 'http://127.0.0.1:5555/oauth2callback',
    state: 'st1',
    codeChallenge: pkce.challenge,
    loginHint: 'otaqulov2222@gmail.com',
  })
  assert.ok(url.includes('code_challenge_method=S256'))
  assert.ok(url.includes('access_type=offline'))
  assert.ok(url.includes('gmail.readonly'))
  assert.ok(url.includes('gmail.send'))

  const creds = parseGoogleCredentialsJson({
    installed: {
      client_id: '12345.apps.googleusercontent.com',
      client_secret: 'sec-test-only',
      token_uri: 'https://oauth2.googleapis.com/token',
    },
  })
  let refreshedCount = 0
  let sendBody = null
  const mockFetch = async (target, opts) => {
    if (target.includes('oauth2.googleapis.com/token')) {
      refreshedCount++
      return { ok: true, status: 200, json: async () => ({ access_token: 'new-tok', expires_in: 3600 }) }
    }
    if (target.includes('/labels/INBOX')) {
      return { ok: true, status: 200, json: async () => ({ messagesUnread: 1, messagesTotal: 40 }) }
    }
    if (target.includes('/messages?q=')) {
      assert.equal(opts.method, 'GET')
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'm1' }] }) }
    }
    if (target.includes('/messages/m1?')) {
      assert.equal(opts.method, 'GET')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'm1',
          threadId: 'th1',
          labelIds: ['INBOX', 'UNREAD'],
          snippet: 'Your verification code 771122',
          payload: {
            headers: [
              { name: 'From', value: 'Google <no-reply@accounts.google.com>' },
              { name: 'Subject', value: 'Security alert' },
              { name: 'Message-ID', value: '<g1@google.com>' },
            ],
          },
        }),
      }
    }
    if (target.includes('/messages/send')) {
      sendBody = JSON.parse(opts.body)
      return { ok: true, status: 200, json: async () => ({ id: 'sent1', threadId: 'th1' }) }
    }
    throw new Error(`Unexpected URL: ${target}`)
  }

  let savedToken = null
  const inbox = await oauthListInbox({
    email: 'otaqulov2222@gmail.com',
    credentials: creds,
    token: { accessToken: 'old', refreshToken: 'ref1', expiresAt: 0 },
    onTokenUpdated: (_, t) => { savedToken = t },
    fetchFn: mockFetch,
  })
  assert.equal(refreshedCount, 1)
  assert.equal(savedToken?.accessToken, 'new-tok')
  assert.equal(inbox.ok, true)
  assert.equal(inbox.unreadCount, 1)
  assert.equal(inbox.messages[0].threadId, 'th1')
  assert.equal(inbox.messages[0].snippet.includes('771122'), false, 'OTP must be redacted')

  const sentRes = await oauthSendEmail({
    email: 'otaqulov2222@gmail.com',
    credentials: creds,
    token: savedToken,
    to: 'partner@example.com',
    subject: 'Re: Security alert',
    body: 'Tekshirdim, rahmat.',
    inReplyTo: '<g1@google.com>',
    threadId: 'th1',
    fetchFn: mockFetch,
  })
  assert.equal(sentRes.ok, true)
  assert.equal(sentRes.verified, true)
  assert.equal(sendBody?.threadId, 'th1')
  assert.ok(sendBody?.raw && sendBody.raw.length > 20)

  // Mark-all-read batchModify test (1200 IDs split into 2 chunks of 1000 + 200)
  const modifiedChunks = []
  const markRes = await oauthMarkRead({
    email: 'otaqulov2222@gmail.com',
    credentials: creds,
    token: savedToken,
    fetchFn: async (target, opts) => {
      if (target.includes('/messages?q=')) {
        const ids = Array.from({ length: 1200 }, (_, i) => ({ id: `id_${i}` }))
        return { ok: true, status: 200, json: async () => ({ messages: ids }) }
      }
      if (target.includes('/messages/batchModify')) {
        const body = JSON.parse(opts.body)
        modifiedChunks.push(body)
        return { ok: true, status: 200, json: async () => ({}) }
      }
      throw new Error(`Unexpected URL: ${target}`)
    },
  })
  assert.equal(markRes.ok, true)
  assert.equal(markRes.markedCount, 1200)
  assert.equal(modifiedChunks.length, 2)
  assert.deepEqual(modifiedChunks[0].removeLabelIds, ['UNREAD'])
  assert.equal(modifiedChunks[0].ids.length, 1000)
  assert.equal(modifiedChunks[1].ids.length, 200)

  // Intent + 2-step confirmation + unconfirmed direct call block
  assert.equal(resolveLanguageTurn({ userText: 'hammasini oqilgan deb belgila' }).intent, 'gmail_mark_read_query')
  assert.equal(extractSafeReadOnlyToolCall('{"tool":"gmail_mark_read","params":{}}'), null)
})
