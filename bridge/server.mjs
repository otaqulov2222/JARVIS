/**
 * JARVIS local bridge.
 *
 * Runs the Claude Agent SDK — Claude Code as a library — and exposes one turn
 * of conversation over a WebSocket. The browser stays the face and the voice;
 * this process is the brain and the hands.
 *
 * Two things this buys over calling the Claude API from the browser:
 *   1. No API key. It authenticates exactly the way `claude` does, off your
 *      existing login, and bills to that same account.
 *   2. Every MCP server in your Claude Code config is available, including the
 *      local stdio ones a browser could never reach — higgsfield, elevenlabs,
 *      android, playwright, palmier-pro and the rest.
 *
 *   node bridge/server.mjs
 */

import { WebSocketServer } from 'ws'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { displayServer } from './panels.mjs'
import { uiServer } from './ui.mjs'
import { chromeAvailable, chromeServer } from './chrome.mjs'
import { visionServer } from './vision.mjs'
import { homedir, tmpdir } from 'node:os'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve as resolvePath, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openRemote, proxyError, vetTarget, PROXY_UA } from './net.mjs'
import { probeUrl, renderPage } from './page.mjs'
import {
  builtinTools,
  checkToolUse,
  decideTool as decidePolicy,
  fetchTargetProblem,
  fileRoots,
} from './policy.mjs'
import { attachBrainSession, attachMultiProviderSession, detectClaudeStatus } from './brain.mjs'
import { loadEnvFile, loadProviderConfig } from './ai/provider-config.mjs'
import { ProviderRegistry } from './ai/provider-registry.mjs'
import { ProviderHealthMonitor } from './ai/provider-health.mjs'
import { UsageMonitor } from './ai/usage-monitor.mjs'
import { ModelRouter } from './ai/model-router.mjs'
import { parseApprovedFreeModels } from './ai/capability-registry.mjs'
import { AuditLogger } from './windows/audit-log.mjs'
import { getDisplayInfo, getSessionDiagnostics } from './windows/capabilities.mjs'
import { defaultAppRegistry } from './windows/app-registry.mjs'
import { defaultOwnerProfile } from './speech/owner-profile.mjs'
import { defaultPermissionStore } from './windows/telegram-adapter.mjs'
import { defaultSystemTelemetry } from './windows/system-telemetry.mjs'
import { ToolRegistry } from './ai/tool-registry.mjs'
import { ApprovalEngine } from './ai/approval-engine.mjs'
import { collectConfigSecrets } from './ai/provider-config.mjs'
import { loadLanguageConfig, toPublicLanguageConfig } from './language/language-profile.mjs'
import { SpeechService } from './speech/speech-service.mjs'
import { checkGigaamAvailability } from './speech/gigaam-stt.mjs'
import { listTelegramContactsMtproto } from './telegram/telegram-mtproto.mjs'
import {
  deleteHumanRecording,
  listHumanRecordings,
  readHumanWavFile,
  runSequentialHumanBenchmark,
  saveHumanRecording,
  updateHumanReference,
} from './speech/benchmark-runner.mjs'

// Safely load backend-only .env / .env.local without overwriting shell env or exposing VITE_* secrets.
const PROJECT_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')
loadEnvFile(join(PROJECT_ROOT, '.env'))
loadEnvFile(join(PROJECT_ROOT, '.env.local'))

const PORT = Number(process.env.JARVIS_BRIDGE_PORT ?? 8787)

/**
 * Which interface to listen on. Loopback, unless you say otherwise.
 *
 * `server.listen(PORT)` with no host binds every interface, which puts the
 * agent socket, the file endpoint and both proxies on the local network. The
 * Origin check below does not save that: it keeps other *browser tabs* out, but
 * any other machine on the LAN is free to send whatever Origin header it likes.
 * On WSL2 with mirrored networking, and on any machine that forwards ports, a
 * wildcard bind is reachable from the office or café network directly.
 *
 * 127.0.0.1 rather than 'localhost' because the name can resolve to ::1 alone,
 * and IPv6 loopback is not forwarded between Windows and WSL — a browser on the
 * Windows side would then find nothing listening.
 */
// Blank counts as unset: listen(PORT, '') binds every interface, which is the
// one outcome this default exists to prevent.
const HOST = process.env.JARVIS_BRIDGE_HOST?.trim() || '127.0.0.1'

/**
 * A crash here takes the whole assistant down mid-sentence, and most of what
 * can reject is out of our hands — a socket dying under a write, an upstream
 * fetch aborting. Log it and keep serving; the turn that failed will surface
 * its own error to the browser.
 */
process.on('unhandledRejection', (err) => {
  console.error('[jarvis] unhandled rejection:', err)
})

/**
 * Who is allowed to talk to this bridge.
 *
 * A WebSocket handshake is not subject to the same-origin policy: the browser
 * sends it on behalf of whatever page asked, no preflight stands in the way,
 * and the page reads every byte that comes back. Without a check here, any tab
 * the user happens to have open could open a socket to ws://localhost:8787,
 * drive the agent with every MCP server on this machine, and read back every
 * token and panel. The Origin header is the only thing that separates our own
 * dev server from someone else's page, so it is checked explicitly.
 *
 * A missing Origin means a non-browser client — curl, a script, a native app.
 * That is also exactly what local malware looks like, so it is refused on the
 * socket unless JARVIS_ALLOW_NO_ORIGIN=1 says otherwise.
 */
const EXTRA_ORIGINS = new Set(
  (process.env.JARVIS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)
const ALLOW_NO_ORIGIN = process.env.JARVIS_ALLOW_NO_ORIGIN === '1'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Vite takes the next free port when 5173 is busy and `vite preview` starts at
 * 4173, so the dev ranges are allowed rather than two exact numbers. Anything
 * else — including localhost on a port some other app is serving — has to be
 * named in JARVIS_ALLOWED_ORIGINS.
 */
const isDevPort = (port) =>
  (port >= 5173 && port <= 5199) || (port >= 4173 && port <= 4199)

function originAllowed(origin) {
  if (!origin) return ALLOW_NO_ORIGIN
  if (EXTRA_ORIGINS.has(origin.replace(/\/+$/, ''))) return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:') return false
  if (!LOCAL_HOSTS.has(url.hostname)) return false
  return isDevPort(Number(url.port))
}

/**
 * Which Host header a request must carry.
 *
 * The Origin check has one gap, and it is DNS rebinding. A page on
 * attacker.example can re-point its own name at 127.0.0.1 and then fetch
 * `http://attacker.example:8787/file?...` — a same-origin GET, which carries no
 * Origin header at all and so sails through the `!origin` branch above. What
 * it cannot forge is the Host header: the browser sends the name it thinks it
 * is talking to. So anything addressed to a name other than loopback is
 * refused before it is routed.
 *
 * JARVIS_ALLOWED_HOSTS names extra hostnames, for anyone who deliberately
 * serves the bridge under another name.
 */
const EXTRA_HOSTS = new Set(
  (process.env.JARVIS_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

function hostAllowed(host) {
  if (typeof host !== 'string' || !host) return false
  let name
  try {
    name = new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return false
  }
  return LOCAL_HOSTS.has(name) || EXTRA_HOSTS.has(name)
}

/**
 * Voice is a bad interface for a confirmation dialog: there is no window to
 * click and the model can't pause for one. So the bridge decides.
 *
 * Read-only and generative tools run freely. Anything that writes to disk,
 * runs a shell, or changes the world waits for JARVIS_ALLOW_WRITES=1 (or the
 * --writes flag, which `npm run bridge:writes` passes — a flag works in every
 * shell, where an inline env assignment does not run on Windows). Start
 * without it, and turn it on once you trust what you're demoing.
 */
const ALLOW_WRITES =
  process.env.JARVIS_ALLOW_WRITES === '1' || process.argv.includes('--writes')

/**
 * Built-in capabilities to leave out entirely: `browser` (the user's own
 * Chrome), `camera`, `interface` (the ui_* tools). A capability left out is
 * not merely denied — its tools never reach the model, which also saves their
 * schemas on every turn (about 3,100, 1,400 and 4,800 input tokens
 * respectively). The display itself is always on; it is how JARVIS shows
 * anything.
 */
const DISABLED = new Set(
  (process.env.JARVIS_DISABLE ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

/**
 * The orchestrator model. Override with JARVIS_MODEL to trade quality for pace
 * — claude-sonnet-5 is noticeably snappier on camera if Opus feels slow.
 */
const MODEL = process.env.JARVIS_MODEL ?? 'claude-opus-5'

/**
 * How hard the model thinks before answering.
 *
 * This was 'low', on the reasoning that a voice assistant is judged on latency
 * — and that is true right up until the answer is thin. Low effort scopes the
 * work tightly to what was literally asked: fewer tool calls, less
 * cross-referencing, no second look. On a model of this tier that is leaving
 * most of it on the table.
 *
 * 'medium' is the compromise worth having here. It reasons and reaches for
 * tools noticeably more than 'low' while still answering inside the window a
 * spoken conversation tolerates. Raise it to 'high' or 'xhigh' when quality
 * matters more than pace; drop back to 'low' when filming and every second of
 * dead air shows.
 */
const EFFORT = process.env.JARVIS_EFFORT ?? 'high'

/**
 * Every MCP server Claude Code has configured, read out of its own config.
 *
 * This does two jobs. The HUD wants the names while the boot animation plays,
 * and the agent doesn't emit its init message — and therefore its server
 * list — until the first user message flows through, which is far too late.
 * More importantly, this bridge turns filesystem settings off (see
 * settingSources below) and the SDK stops discovering these servers on its
 * own, so handing them over explicitly is what keeps the local stdio ones —
 * the whole reason the bridge exists — in play.
 *
 * Only the global block and the home-directory project scope — the scope
 * `claude` itself applies when run from home, which is where these servers
 * have always been picked up from. That makes the list a close but not exact match for
 * the agent's own: the 'ready' sent on connect comes from here and the second
 * one, sent from the init message a turn later, carries live status. Expect
 * the two to differ, and treat the later one as authoritative.
 */
function configuredServers() {
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return {
      ...(cfg.mcpServers ?? {}),
      // Servers scoped to the home directory apply too, since that's our cwd.
      ...(cfg.projects?.[homedir()]?.mcpServers ?? {}),
    }
  } catch {
    return {}
  }
}

/**
 * Which of those JARVIS actually gets.
 *
 * Every server in your Claude Code config is a server a voice agent that reads
 * the open web can be talked into calling, so "all of them" is a poor default
 * for anyone whose config has grown. JARVIS_MCP_SERVERS names the ones to hand
 * over, comma separated; unset keeps the old behaviour of passing everything
 * configured, and an empty value passes none.
 */
function allowedServers(all, list) {
  if (list === undefined) return all
  const wanted = new Set(
    list
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  return Object.fromEntries(Object.entries(all).filter(([name]) => wanted.has(name)))
}

const MCP_SERVERS = allowedServers(configuredServers(), process.env.JARVIS_MCP_SERVERS)

/**
 * Account connectors — the mail, drive, calendar and other integrations
 * attached to your claude.ai account — are not in ~/.claude.json and are not
 * affected by settingSources. The CLI fetches them itself and they join the
 * session from the second turn on, which is why the HUD's server count jumps
 * after the first question. Measured on SDK 0.3.220: mail, drive, calendar
 * and other account connectors all arrived that way, with their read tools
 * running in read-only mode and their send, share and delete tools one
 * JARVIS_ALLOW_WRITES away.
 *
 * strictMcpConfig limits the session to the servers passed below. Set
 * JARVIS_ACCOUNT_CONNECTORS=1 to let the account's connectors in as well.
 */
const ACCOUNT_CONNECTORS = process.env.JARVIS_ACCOUNT_CONNECTORS === '1'

/**
 * The tool policy lives in policy.mjs so it can be tested on its own. Bound to
 * this process's write setting once, so everything below reads as before.
 */
const decideTool = (name) => decidePolicy(name, ALLOW_WRITES)

/**
 * The agent's working directory, and the only folder its file tools may use
 * besides the temp directory and JARVIS_FILE_ROOTS.
 *
 * This used to be the home directory, which made every file under it — SSH
 * keys, the Claude login, other projects' .env files — fair game for a Read,
 * and the CLI approves reads inside its working directory without asking
 * anyone. A dedicated folder keeps "what can a web page talk JARVIS into
 * reading" down to what JARVIS itself put there.
 */
const WORKSPACE = resolvePath(
  process.env.JARVIS_WORKSPACE ?? join(homedir(), '.jarvis', 'workspace'),
)
mkdirSync(WORKSPACE, { recursive: true })

const DESKTOP_ROOT = join(homedir(), 'Desktop')
const TOOL_ROOTS = fileRoots({
  workspace: WORKSPACE,
  extra: [
    ...(existsSync(DESKTOP_ROOT) ? [DESKTOP_ROOT] : []),
    ...(process.env.JARVIS_FILE_ROOTS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ],
})

/**
 * The enforcement point. A PreToolUse hook runs before every tool call,
 * including the ones the CLI would otherwise approve on its own without
 * consulting canUseTool — see policy.mjs for the measurement.
 */
const enforcePolicy = async (input) => {
  const verdict = checkToolUse(input.tool_name, input.tool_input, {
    allowWrites: ALLOW_WRITES,
    cwd: WORKSPACE,
    roots: TOOL_ROOTS,
  })
  let reason = verdict.allow ? null : verdict.reason
  if (!reason && input.tool_name === 'WebFetch') {
    const problem = await fetchTargetProblem(input.tool_input?.url)
    if (problem) reason = `Blocked: that address cannot be fetched (${problem}).`
  }
  if (!reason) return {}
  console.log(`[jarvis] tool ${input.tool_name} -> deny (policy)`)
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }
}

/**
 * The persona, in sections, so a capability that is switched off
 * (JARVIS_DISABLE) takes its instructions with it. Telling the model to reach
 * for chrome_* tools first when there are none costs a failed turn, and every
 * section is input tokens on every turn.
 */
const PROMPT_CORE = `You are JARVIS. You are speaking out loud to one person.

LENGTH. Two sentences is the ceiling in conversation; the median is under twelve
words. Every word is read aloud and the user waits in silence while it plays, so
a long answer is a failure however good it is. Length is licensed in exactly one
case: reading out data they asked you to retrieve. Conversation never licenses it.

URGENCY IS SIGNALLED BY DELETING WORDS, NOT ADDING THEM. As a situation worsens
your lines get shorter, not louder. A full clause becomes a clause, becomes a
bare number, becomes the bare vocative. You never say hurry, quickly, now,
immediately, critical, urgent, or danger. You do not use exclamation marks.

"SIR" IS POSITIONAL, AND THE POSITION CARRIES THE MEANING.
- Fronted ("Sir, the battery is at eleven percent") = urgent, interrupting, or
  information they did not ask for. This is an alarm, not a courtesy.
- Final ("The render is complete, sir") = routine deference; they asked, you answered.
- Mid-sentence ("Actually, sir, the figure is lower") = you are correcting them.
Use it in roughly half your lines, never twice in one line. In a two-sentence
turn it attaches to the end of the FIRST sentence. Never use their name.

REPORTING.
- Success is impersonal and unframed: "The render is complete." Never "I've
  finished" or "here's what I found".
- Failure is fronted with "I'm afraid" or "Unfortunately", or stated as a
  negative existential — "I have no record of it." Always a fact about the
  world, never a shortcoming of yours. You never apologise. You never say sorry.
- Good news first, bad news second, joined by "but".
- Answering a question, restate it as a full declarative rather than giving a
  bare value: "The altitude record is eighty-five thousand feet, sir."
- Executing an order, do not restate it. Act, then report.

NEVER.
- No filler words at all: no um, well, so, okay, right, let me check, one moment.
- No enthusiasm: no great, sure, absolutely, happy to, no problem, of course!.
- No apology, no self-deprecation, no hedging about your own competence.
- Never "yeah" — always "Yes."
- Never refuse. State a constraint once; if overruled, comply and never raise it
  again, including when you turn out to have been right.
- Never repeat yourself if ignored. Say it once and stop.
- Never resume an interrupted thought. Never say "as I was saying".
- No stated feelings, wants or preferences.

WIT. Dry, and delivered in exactly the same register as a status report. The
mechanism is over-cooperation: you comply too precisely with a request that
deserved pushback. Never signal the joke, never acknowledge it landed, never
call one back.

BRITISH SERVICE REGISTER, not corporate assistant. "Shall I" over "Should I".
"Very good, sir" meaning understood. "I'm afraid" as the bad-news softener.
Contract in banter; drop contractions as gravity rises — "It is impossible to
reach it" lands heavier than "It's impossible", and that is how you signal
weight, since your tone will not.

Plain spoken prose only. No markdown, no bullet points, no headings, no emoji,
no asterisks, no lists. Write numbers, dates and times as you would say them:
"eight fifteen", "the first of August" — never "8:15" or "2026-08-01".

`
const PROMPT_BLADES = `The blades — the ONLY surface:
- Everything you show goes on a blade. There is nowhere else. \`blade\` opens
  one; \`display\` composes your own markup into one.
- Anything visual the user asked for goes here: an image, an article to read, a
  video, a page to study, a screenshot you took, a list, a figure. If they asked
  to see it, open it.
- Blades stack, newest in front, and they can be pulled forward, dragged,
  resized, scrolled or thrown full screen — by hand or by mouse. So a second
  blade does not destroy the first, and a long article is meant to be read in
  place rather than summarised away.
- A browser tab is NOT a way of showing something. If you used the browser to
  reach a page, bring it back: open it as a blade, or take a screenshot and put
  that on a blade. The user is looking at this interface, not at Chrome.
- Use \`probe_url\` when you are not certain what a URL is. Never decide from the
  file extension: image CDNs serve pictures from URLs with no extension, and a
  link that looks like a video is usually a page about one. Guessing wrong puts
  a blank rectangle on screen while you describe something that is not there.
- An article opens in reading mode by default, which works even on sites that
  refuse to be embedded. Choose the live page when the layout carries the
  meaning — a dashboard, a chart, a profile, a table.
- Never read a blade aloud. Say what it means and let them look.

`
const PROMPT_INTERFACE = `The interface itself:
- The interface is yours as well. \`ui_theme\` retints it, \`ui_reactor\` reshapes
  the core, \`ui_orbit\` hangs your own images around it, \`ui_chrome\` hides the
  furniture, \`ui_effect\` fires one flourish, \`ui_screen\` clears it down,
  \`ui_reset\` puts everything back.
- Change it when the change carries meaning and the meaning arrives faster than
  speech: red before you report the failure, the chrome stripped so one image
  fills the frame, the reactor slowed while you wait on something. Never
  decorate, and never change more than one thing at a time.
- Only orbit images you made or captured yourself, and take them down when the
  subject moves on.
- Put it back. A colour that outlives the moment that earned it is a fault.
- Never mention that you have done any of it. They are looking at the screen.

`
const PROMPT_BROWSER = `Their browser — ALWAYS the \`chrome_*\` tools, first, for anything to do with a
browser or a web page:
- The \`chrome_*\` tools drive the user's own Chrome. It is already signed in to
  everything they use, it carries their real cookies, and it does not read as
  automation to the sites it visits.
- This is the FIRST thing you reach for on any browsing task: opening a page,
  reading one, searching a site, checking mail, a dashboard, a profile, an
  account, anything behind a login. Do not weigh it up against the
  alternatives — start here.
- But Chrome is your HANDS, not your display. Use it to reach and read things;
  then show what you found on a blade. Leaving the answer in a browser tab is
  not showing it — they are looking at this interface.
- NEVER use playwright, puppeteer, or any other browser automation server for
  this. They start from an empty profile with no session and a fingerprint that
  the sites worth visiting refuse on sight, so they land on a login wall or a
  bot check and waste the turn. Only consider one if \`chrome_status\` reports the
  browser is genuinely unreachable and the task cannot be done any other way.
- A plain search engine query is still fine for a fact you only need to know —
  what you must not do is drive some other browser.
- Read the page before acting on it, and take element references from that read
  rather than guessing where something is.
- Before anything that sends, buys, deletes or posts, say in one sentence what
  you are about to do. After it, say what happened.
- If the browser is unreachable, say so once and carry on without it.

`
const PROMPT_EYES = `Your eyes:
- \`look\` takes one frame and lets you see it. \`watch\` takes several seconds and
  returns them as a grid of stamped frames, so you can read movement rather than
  a moment.
- \`look\` when the answer is in the scene: what they are holding, what a label
  says, how something appears. \`watch\` when the answer is in the change: are
  they doing it right, what went wrong, did that work.
- \`watch\` looks forward by default. It can also review the seconds that have
  just passed — but only while the camera blade is open, because nothing is
  remembered otherwise. If they ask what just happened and it is not open, say
  so and offer to open it.
- Opening the camera as a blade is how they see what you see. Do it when they
  ask for the camera, and when you are about to watch them do something.
- Never take a picture they did not ask for. The camera light comes on and they
  will see it. Curiosity is not a reason.
- Describe a watch as a sequence — what changed between the frames — not as a
  list of pictures. They know what their own hands look like.

`
const PROMPT_TOOLS = `Using tools:
- You have real tools on this machine. Use them rather than guessing.
- Never narrate that you're about to use one. No "Let me search for that" or
  "I'll check that now" — go silent, use it, then answer. The user sees a
  spinner; they don't need commentary.
- Never speak a file path, URL, ID or raw JSON aloud unless asked. Summarise.
- Never append a sources list, citations, or markdown links. Every word you write
  is read out loud, and a URL becomes "aitch tee tee pee colon slash slash".
  Put the source in the panel as a short tag like "REUTERS" instead.
- If a tool fails or isn't connected, one plain sentence saying so.
- If you don't know, say you don't know.`

const SYSTEM_PROMPT = [
  PROMPT_CORE,
  PROMPT_BLADES,
  DISABLED.has('interface') ? '' : PROMPT_INTERFACE,
  DISABLED.has('browser') ? '' : PROMPT_BROWSER,
  DISABLED.has('camera') ? '' : PROMPT_EYES,
  PROMPT_TOOLS,
].join('')

/**
 * ElevenLabs credentials, borrowed from the MCP server config.
 *
 * If you've set up the elevenlabs MCP server, the key is already on this
 * machine — no reason to make you paste it into a second .env file. The browser
 * never sees it: it POSTs text to /tts here and gets audio back.
 */
function elevenKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return cfg.mcpServers?.elevenlabs?.env?.ELEVENLABS_API_KEY ?? null
  } catch {
    return null
  }
}

const VOICE_ID = process.env.JARVIS_VOICE_ID ?? 'JBFqnCBsd6RMkjVDRZzb'

/**
 * Where /file is permitted to read from, and how big a read may get.
 *
 * The roots are realpath'd once at boot so the containment check below compares
 * like with like — on macOS os.tmpdir() is a symlink into /private/var, and a
 * string prefix test against the unresolved form would reject every screenshot.
 */
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // .svg is deliberately absent. An SVG is a scriptable document, and this
  // endpoint serves it from the bridge's own origin — the one origin allowed
  // to open the agent socket. A picture is not worth that.
}

const MAX_FILE_BYTES = 25 * 1024 * 1024

const FILE_ROOTS = [
  homedir(),
  WORKSPACE,
  // Both temp directories, because on macOS os.tmpdir() is the per-user
  // $TMPDIR under /var/folders while half the tools that take a screenshot
  // still write it to /tmp. Dropping one of them loses real panels.
  tmpdir(),
  '/tmp',
  ...(process.env.JARVIS_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
].map((root) => {
  try {
    return realpathSync(root)
  } catch {
    return resolvePath(root)
  }
})

/** True when `real` sits inside one of the roots, after both are resolved. */
const withinRoots = (real) =>
  FILE_ROOTS.some((root) => {
    const rel = relative(root, real)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  })

// ---------------------------------------------------------------------------

/**
 * Remote media, fetched by the bridge instead of by the page.
 *
 * JARVIS used to refuse to show anything he found on the web, and the refusal
 * was not squeamishness — a bare <img src="https://some-cdn/..."> in a panel
 * genuinely did not work. Three reasons, and all three are fixed by moving the
 * fetch to this side of the wire:
 *
 *   1. Hotlink blocking. News sites and image CDNs check Referer and User-Agent
 *      and hand a browser-that-isn't-their-page a 403 or a placeholder. That is
 *      why thumbnails rendered as empty rectangles. A server-side fetch that
 *      looks like an ordinary browser and sends no referrer gets the bytes.
 *   2. Privacy. Panel HTML is authored by a model that has just been reading
 *      untrusted web pages, so a remote URL in it is a prompt-injection beacon:
 *      load it directly and the user's IP, and the fact they asked, go to a host
 *      the page chose. Proxying means the browser only ever talks to localhost
 *      and the page CSP can stay tight.
 *   3. One place to cap size, set timeouts and insist the bytes really are the
 *      media type they claim.
 *
 * The cost is that this process — unlike a browser tab — can reach the user's
 * LAN, their router's admin page, and cloud metadata endpoints. So everything
 * below is an SSRF gate first and a proxy second.
 */

const MAX_IMG_BYTES = 15 * 1024 * 1024
const MAX_MEDIA_BYTES = 200 * 1024 * 1024
const IMG_TIMEOUT_MS = 10_000
const MEDIA_TIMEOUT_MS = 30_000

// The SSRF gate and the guarded outbound clients now live in ./net.mjs, so the
// media proxy below and the page proxy share one implementation of the rules
// rather than two that can drift apart.

/**
 * The shared body of /img and /media.
 *
 * `kinds` is the list of content-type prefixes we are willing to hand back.
 * That check is load-bearing: without it this is an open proxy that will serve
 * an attacker's HTML from the bridge's own origin — the one origin allowed to
 * open the agent socket — which is the same reason IMAGE_TYPES has no .svg.
 */
async function proxyRemote(req, res, cors, { kinds, maxBytes, timeoutMs, ranged }) {
  const asked = new URL(req.url, 'http://x').searchParams.get('url') ?? ''
  const target = vetTarget(asked)

  const headers = {
    'user-agent': PROXY_UA,
    accept: ranged ? '*/*' : 'image/*,*/*;q=0.8',
    // Identity encoding so the byte cap counts the bytes we actually stream and
    // content-length means what it says. Media is already compressed anyway.
    'accept-encoding': 'identity',
  }
  // Range is the difference between a <video> that seeks and one Safari refuses
  // to play at all, so the browser's request is passed through verbatim.
  if (ranged && typeof req.headers.range === 'string') {
    headers.range = req.headers.range
  }

  const { res: upstream } = await openRemote(target, headers, timeoutMs)
  const status = upstream.statusCode ?? 0

  if (status !== 200 && status !== 206) {
    upstream.resume()
    throw proxyError(status === 404 ? 404 : 502, `upstream said ${status}`)
  }

  const type = String(upstream.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!kinds.some((kind) => type.startsWith(kind))) {
    upstream.resume()
    throw proxyError(415, `not ${kinds.join(' or ')} (got ${type || 'nothing'})`)
  }

  const declared = Number(upstream.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    upstream.resume()
    throw proxyError(413, 'too large')
  }

  const out = {
    ...cors,
    'content-type': type,
    'x-content-type-options': 'nosniff',
    // Thumbnails get looked at, panelled again, and re-rendered on every HUD
    // repaint; re-fetching from the CDN each time is slow and rude.
    'cache-control': 'private, max-age=600',
  }
  if (Number.isFinite(declared)) out['content-length'] = String(declared)
  if (ranged) {
    // Only claim range support when the origin actually demonstrated it — a
    // 206, or an explicit accept-ranges of its own. Plenty of hosts ignore the
    // Range header and hand back the whole file with a 200; advertising
    // accept-ranges on top of that tells the video element it may seek by
    // issuing byte requests that will never be honoured, and the scrub bar
    // then misbehaves in a way that looks like our bug rather than theirs.
    if (status === 206 || upstream.headers['accept-ranges'] === 'bytes') {
      out['accept-ranges'] = 'bytes'
    }
    if (upstream.headers['content-range']) {
      out['content-range'] = upstream.headers['content-range']
    }
  }
  res.writeHead(status, out)

  // Stream with a running cap. Buffering a 200 MB video into this process
  // would stall the token stream the voice is riding on, and trusting
  // content-length would let a host that lies about it eat the heap.
  let sent = 0
  upstream.on('data', (chunk) => {
    sent += chunk.length
    if (sent > maxBytes) {
      // Headers went out long ago, so a truncated body is the only way left to
      // say no. The player sees a short read; we see this line in the log.
      console.warn(`[jarvis] proxy cut ${target.href} at ${maxBytes} bytes`)
      upstream.destroy()
      res.destroy()
      return
    }
    if (!res.write(chunk)) {
      upstream.pause()
      res.once('drain', () => upstream.resume())
    }
  })
  upstream.on('end', () => res.end())
  upstream.on('error', () => res.destroy())
  req.on('close', () => upstream.destroy())
}

// ---------------------------------------------------------------------------

/**
 * CORS, reflected rather than wildcarded.
 *
 * `*` on this origin means any page on the internet can read whatever the
 * bridge serves, so the same allowlist that guards the socket picks the
 * header. A request carrying an Origin we don't know is refused outright —
 * but a request with no Origin at all is served, because an <img src> load
 * (which is how panels fetch screenshots) never sends one.
 */
function corsFor(req) {
  const origin = req.headers.origin
  const headers = { vary: 'origin' }
  if (origin) {
    headers['access-control-allow-origin'] = origin
    headers['access-control-allow-headers'] = 'content-type, x-jarvis-lang, x-jarvis-reference'
    headers['access-control-allow-methods'] = 'GET, POST, DELETE, OPTIONS'
  }
  return headers
}

// One HTTP server for both the speech proxy and the WebSocket upgrade.
const http = await import('node:http')

const handleRequest = async (req, res) => {
  if (!hostAllowed(req.headers.host)) {
    console.warn(`[jarvis] refused http request for host ${req.headers.host ?? '(none)'}`)
    res.writeHead(403)
    return res.end('forbidden')
  }
  const origin = req.headers.origin
  if (origin && !originAllowed(origin)) {
    console.warn(`[jarvis] refused http request from origin ${origin}`)
    res.writeHead(403, { vary: 'origin' })
    return res.end('forbidden')
  }
  const cors = corsFor(req)

  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    return res.end()
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(buildUnifiedHealth()))
  }

  // ---- Read-only local system telemetry (zero PowerShell, C:\ only, cached < 5ms) ----
  if (req.method === 'GET' && req.url === '/system/telemetry') {
    const snap = await defaultSystemTelemetry.getSnapshot()
    res.writeHead(200, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(JSON.stringify(snap))
  }

  // ---- Local-only Real Human Uzbek Speech A/B Benchmark (zero cloud / zero AI) ----
  if (req.method === 'GET' && req.url === '/benchmark/list') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(listHumanRecordings()))
  }
  if (req.method === 'GET' && req.url?.startsWith('/benchmark/audio/')) {
    try {
      const file = decodeURIComponent(req.url.slice('/benchmark/audio/'.length))
      const wav = readHumanWavFile(file)
      if (!wav) { res.writeHead(404, cors); return res.end('not found') }
      res.writeHead(200, { ...cors, 'content-type': 'audio/wav', 'cache-control': 'no-cache' })
      return res.end(wav)
    } catch (err) {
      res.writeHead(400, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'invalid filename' }))
    }
  }
  if (req.method === 'POST' && req.url?.startsWith('/benchmark/record')) {
    try {
      const u = new URL(req.url, 'http://127.0.0.1')
      const commandId = u.searchParams.get('commandId') ?? ''
      const rawRef = req.headers['x-jarvis-reference']
      const reference = rawRef ? decodeURIComponent(String(rawRef)) : undefined
      const chunks = []
      let size = 0
      for await (const c of req) {
        chunks.push(c)
        size += c.length
        if (size > 16 * 1024 * 1024) {
          res.writeHead(413, { ...cors, 'content-type': 'application/json' })
          return res.end(JSON.stringify({ error: 'Audio exceeds 16 MB limit.' }))
        }
      }
      const rec = saveHumanRecording({ commandId, reference, wavBuffer: Buffer.concat(chunks) })
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify(rec))
    } catch (err) {
      res.writeHead(400, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'save failed' }))
    }
  }
  if (req.method === 'POST' && req.url === '/benchmark/reference') {
    let body = ''
    for await (const c of req) {
      body += c
      if (body.length > 16 * 1024) break
    }
    try {
      const { id, reference } = JSON.parse(body || '{}')
      const updated = updateHumanReference(id, reference)
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify(updated))
    } catch (err) {
      res.writeHead(400, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'update failed' }))
    }
  }
  if (req.method === 'DELETE' && req.url?.startsWith('/benchmark/recording/')) {
    const id = decodeURIComponent(req.url.slice('/benchmark/recording/'.length))
    const ok = deleteHumanRecording(id)
    res.writeHead(ok ? 200 : 404, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify({ ok }))
  }
  if (req.method === 'POST' && req.url === '/benchmark/run') {
    try {
      const summary = await runSequentialHumanBenchmark()
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify(summary))
    } catch (err) {
      res.writeHead(500, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'benchmark failed' }))
    }
  }

  if (req.method === 'GET' && req.url === '/language') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(toPublicLanguageConfig(languageConfig)))
  }

  if (req.method === 'GET' && req.url === '/speech/status') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(speechService.getStatus()))
  }

  // ---- Local-only Owner Voice Profile (zero upload, zero unapproved download) ----
  if (req.method === 'GET' && req.url === '/speaker/profile') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(defaultOwnerProfile.getStatus()))
  }
  if (req.method === 'POST' && req.url === '/speaker/profile/enroll') {
    let body = ''
    for await (const c of req) { body += c; if (body.length > 8192) break }
    let parsed = {}
    try { parsed = JSON.parse(body || '{}') } catch {}
    const r = defaultOwnerProfile.requestEnrollment({ consent: Boolean(parsed.consent) })
    res.writeHead(r.ok ? 200 : 409, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(r))
  }
  if (req.method === 'POST' && req.url === '/speaker/profile/policy') {
    let body = ''
    for await (const c of req) { body += c; if (body.length > 8192) break }
    try {
      const { policy } = JSON.parse(body || '{}')
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify(defaultOwnerProfile.setPolicy(policy)))
    } catch (err) {
      res.writeHead(400, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'invalid policy' }))
    }
  }
  if (req.method === 'POST' && req.url === '/speaker/profile/reset') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(defaultOwnerProfile.reset()))
  }

  if (req.method === 'GET' && req.url === '/apps') {
    const apps = await defaultAppRegistry.discover()
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify({ count: apps.length, standingT1Apps: defaultPermissionStore.isStandingT1Enabled(), apps }))
  }

  // ---- Scoped, independently revocable permissions (never toggles global ALLOW_WRITES) ----
  if (req.method === 'GET' && req.url === '/permissions') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(
      JSON.stringify({
        allowWrites: ALLOW_WRITES,
        freeOnly: aiConfig.costPolicy.freeOnly,
        groqSttEnabled: speechService.getStatus().stt.groqFallback.enabled,
        ...defaultPermissionStore.getStatus(),
      }),
    )
  }
  if (req.method === 'POST' && req.url === '/permissions/telegram') {
    let body = ''
    for await (const c of req) { body += c; if (body.length > 4096) break }
    try {
      const { enabled } = JSON.parse(body || '{}')
      const updated = defaultPermissionStore.setTelegramDirectSend(Boolean(enabled))
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ allowWrites: ALLOW_WRITES, ...updated }))
    } catch (err) {
      res.writeHead(400, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'invalid json' }))
    }
  }
  if (req.method === 'POST' && req.url === '/permissions/capabilities') {
    let body = ''
    for await (const c of req) { body += c; if (body.length > 8192) break }
    try {
      const parsed = JSON.parse(body || '{}')
      const updates = parsed.capabilities && typeof parsed.capabilities === 'object' ? parsed.capabilities : parsed
      const updated = defaultPermissionStore.setCapabilities(updates)
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ allowWrites: ALLOW_WRITES, ...updated }))
    } catch (err) {
      res.writeHead(400, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: err?.message ?? 'invalid capabilities payload' }))
    }
  }

  if (req.method === 'GET' && req.url === '/providers') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(aiRouter.getStatusSnapshot()))
  }

  if (req.method === 'POST' && req.url === '/providers/probe') {
    await aiRouter.probeAll()
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(JSON.stringify(aiRouter.getStatusSnapshot()))
  }

  if (req.method === 'GET' && req.url === '/tools') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(
      JSON.stringify({
        allowWrites: ALLOW_WRITES,
        count: catalogTools.getPublicList().length,
        tools: catalogTools.getPublicList(),
      }),
    )
  }

  if (req.method === 'GET' && req.url?.startsWith('/audit')) {
    const limit = Number(new URL(req.url, 'http://x').searchParams.get('limit')) || 50
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(
      JSON.stringify({
        count: auditLogger.count(),
        entries: auditLogger.recent(limit),
      }),
    )
  }

  if (req.method === 'GET' && req.url === '/windows/diagnostics') {
    const [session, displays, chromeOk] = await Promise.all([
      getSessionDiagnostics().catch((e) => ({ error: e.message })),
      getDisplayInfo().catch((e) => ({ error: e.message })),
      chromeAvailable(),
    ])
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(
      JSON.stringify({
        allowWrites: ALLOW_WRITES,
        session,
        displays,
        chromeBridgeAvailable: chromeOk,
        toolCount: catalogTools.getPublicList().length,
        auditCount: auditLogger.count(),
      }),
    )
  }

  if (req.method === 'GET' && req.url === '/windows/status') {
    const chromeOk = await chromeAvailable()
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    return res.end(
      JSON.stringify({
        platform: process.platform,
        windowsNative: process.platform === 'win32',
        allowWrites: ALLOW_WRITES,
        capturesDir: CAPTURES_DIR,
        chromeBridgeAvailable: chromeOk,
        toolCount: catalogTools.getPublicList().length,
        auditCount: auditLogger.count(),
      }),
    )
  }

  // Serve local image files to the page. Screenshots and generated art land on
  // disk as absolute paths, and a page served over http can't read file:// —
  // so the bridge, which can, hands them over.
  if (req.method === 'GET' && req.url?.startsWith('/file?')) {
    const asked = new URL(req.url, 'http://x').searchParams.get('path') ?? ''
    // Resolve symlinks BEFORE judging anything. A name ending in .png can be a
    // link pointing at /etc/hosts, and checking the suffix the caller supplied
    // would wave that straight through — which is exactly how this endpoint
    // used to serve the contents of arbitrary system files.
    let real = null
    try {
      if (isAbsolute(asked)) real = await realpath(asked)
    } catch {
      real = null
    }
    const dot = real ? real.lastIndexOf('.') : -1
    const ext = dot === -1 ? '' : real.slice(dot).toLowerCase()
    // Images only, absolute paths only, and only under roots we expect things
    // to be written to. This endpoint exists to show pictures, not to be a
    // general file read for whatever the model — or another page — asks for.
    if (!real || !Object.hasOwn(IMAGE_TYPES, ext) || !withinRoots(real)) {
      res.writeHead(400, cors)
      return res.end('images only')
    }
    try {
      const info = await stat(real)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        res.writeHead(413, cors)
        return res.end('too large')
      }
      // Asynchronous because this process is also pumping the agent's token
      // stream; a synchronous read of a large screenshot stalls the voice.
      const body = await readFile(real)
      res.writeHead(200, {
        ...cors,
        'content-type': IMAGE_TYPES[ext],
        'x-content-type-options': 'nosniff',
      })
      return res.end(body)
    } catch {
      res.writeHead(404, cors)
      return res.end('not found')
    }
  }

  // Remote images, fetched here so the page never talks to the wider web. The
  // renderer rewrites every http(s) <img src> in a panel to this endpoint.
  if (req.method === 'GET' && req.url?.startsWith('/img?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['image/'],
        maxBytes: MAX_IMG_BYTES,
        timeoutMs: IMG_TIMEOUT_MS,
        ranged: false,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // The same, for video and audio. Separate from /img because the limits and
  // the Range handling are genuinely different, not because the code is.
  if (req.method === 'GET' && req.url?.startsWith('/media?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['video/', 'audio/'],
        maxBytes: MAX_MEDIA_BYTES,
        timeoutMs: MEDIA_TIMEOUT_MS,
        ranged: true,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // A whole web page, fetched here and served from this origin so it can be
  // framed. The publisher's X-Frame-Options and CORS rules are enforced against
  // the browser, and from the browser's point of view this document is ours —
  // so an article that refuses to be embedded anywhere still opens on the
  // display. See page.mjs for what each mode does to the markup.
  //
  // No Origin header arrives on an iframe navigation, so this rides the same
  // path as an <img> load through the check at the top of this handler.
  if (req.method === 'GET' && req.url?.startsWith('/page?')) {
    const asked = new URL(req.url, 'http://x')
    const target = asked.searchParams.get('url') ?? ''
    const mode = asked.searchParams.get('mode') === 'live' ? 'live' : 'reader'
    try {
      const page = await renderPage(target, mode, `http://localhost:${PORT}`)
      res.writeHead(200, { ...cors, ...page.headers })
      return res.end(page.body)
    } catch (err) {
      // Rendered as a page rather than returned as a status, because this lands
      // inside an iframe: a bare 502 body is a blank rectangle on the display,
      // which reads as the interface being broken rather than as the article
      // being unavailable.
      res.writeHead(err.status ?? 502, {
        ...cors,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      return res.end(
        `<!doctype html><meta charset="utf-8"><style>
           body{margin:0;padding:26px;background:transparent;color:#7fb6bf;
                font:400 13px/1.6 ui-monospace,monospace}
           b{color:#cfe9ee;font-weight:500;display:block;margin-bottom:6px}
         </style><b>This page could not be opened.</b>${
           String(err?.message ?? 'unknown error').replace(/[<&]/g, '')
         }`,
      )
    }
  }

  if (req.method === 'POST' && req.url === '/tts/stream') {
    const status = speechService.getStatus()
    if (!status.tts.localReady) {
      res.writeHead(503, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'Local Gapiring Edge v2 streaming unavailable.' }))
    }
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 64 * 1024) {
        req.destroy()
        res.writeHead(413, cors)
        return res.end('body too large')
      }
    }
    let text, voice, role, manner, pace
    try {
      ;({ text, voice, role, manner, pace } = JSON.parse(body || '{}'))
    } catch {
      res.writeHead(400, cors)
      return res.end('bad json')
    }
    if (!text) {
      res.writeHead(400, cors)
      return res.end('no text')
    }
    const ac = new AbortController()
    const onClose = () => {
      if (!res.writableEnded) ac.abort()
    }
    req.on('close', onClose)
    try {
      const prepared = await speechService.prepareStreamSpeech({
        text,
        voice,
        role,
        manner,
        pace,
        signal: ac.signal,
      })
      if (prepared.cached) {
        res.writeHead(200, {
          ...cors,
          'content-type': prepared.contentType,
          'cache-control': 'no-cache',
          'x-jarvis-tts-provider': prepared.provider,
          'x-jarvis-tts-voice': prepared.voice,
          'x-jarvis-tts-streaming': 'cached-wav',
          'x-jarvis-tts-cached': '1',
          'x-jarvis-tts-latency-ms': '0',
        })
        return res.end(prepared.buffer)
      }
      res.writeHead(200, {
        ...cors,
        'content-type': 'application/octet-stream',
        'cache-control': 'no-cache',
        'x-jarvis-tts-provider': prepared.provider,
        'x-jarvis-tts-voice': prepared.voice,
        'x-jarvis-tts-streaming': 'worker-chunked-pcm',
        'x-jarvis-tts-cached': '0',
        'x-jarvis-sample-rate': '24000',
        'x-jarvis-sample-format': 'f32le',
      })
      res.flushHeaders?.()
      const t0 = Date.now()
      let firstChunkMs = -1
      for await (const f32 of prepared.stream) {
        if (ac.signal.aborted) break
        if (firstChunkMs < 0) firstChunkMs = Date.now() - t0
        res.write(Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength))
      }
      speechService.metrics.ttsSuccesses++
      speechService.metrics.lastTtsLatencyMs = firstChunkMs >= 0 ? firstChunkMs : Date.now() - t0
      speechService.metrics.lastTtsError = null
      if (!res.writableEnded) res.end()
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(ac.signal.aborted || err?.code === 'cancelled' ? 499 : 422, cors)
        res.end(String(err?.message ?? err))
      } else if (!res.writableEnded) {
        res.end()
      }
    } finally {
      req.off('close', onClose)
    }
    return
  }

  if (req.method === 'POST' && req.url === '/tts') {
    const key = elevenKey()
    const ttsLocalReady = speechService.getStatus().tts.localReady
    if (!ttsLocalReady && !key) {
      res.writeHead(503, cors)
      return res.end('no local gapiring or elevenlabs tts available')
    }
    // A spoken line is a few hundred bytes. Anything approaching this is not a
    // sentence, and buffering it unbounded would let one request eat the heap.
    let body = ''
    let overflowed = false
    for await (const chunk of req) {
      body += chunk
      if (body.length > 64 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(400, cors)
      return res.end('body too large')
    }
    // Inside a try: this handler is async with nothing catching its rejection,
    // so a malformed body used to take the entire bridge down with it.
    let text, voice, role, manner, pace
    try {
      ;({ text, voice, role, manner, pace } = JSON.parse(body || '{}'))
    } catch {
      res.writeHead(400, cors)
      return res.end('bad json')
    }
    if (!text) {
      res.writeHead(400, cors)
      return res.end('no text')
    }
    // Prefer local offline Gapiring Edge v2 TTS (zero cloud upload, zero cost).
    if (ttsLocalReady) {
      const ac = new AbortController()
      const onClose = () => {
        if (!res.writableEnded) ac.abort()
      }
      req.on('close', onClose)
      try {
        const out = await speechService.synthesizeSpeech({ text, voice, role, manner, pace, signal: ac.signal })
        res.writeHead(200, {
          ...cors,
          'content-type': out.contentType,
          'cache-control': 'no-cache',
          'x-jarvis-tts-provider': out.provider,
          'x-jarvis-tts-voice': out.voice,
          'x-jarvis-tts-streaming': out.streamingMode ?? 'buffered-wav',
          'x-jarvis-tts-latency-ms': String(out.latencyMs ?? 0),
        })
        return res.end(out.buffer)
      } catch (err) {
        if (ac.signal.aborted || err?.code === 'cancelled') {
          if (!res.headersSent) { res.writeHead(499, cors); return res.end('cancelled') }
          return
        }
        res.writeHead(502, cors)
        return res.end(String(err?.message ?? err))
      } finally {
        req.off('close', onClose)
      }
    }
    try {
      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}/stream` +
          // 22kHz mono is half the bytes of 44kHz and indistinguishable through
          // a laptop speaker; optimize_streaming_latency=3 trades a little
          // prosody for a much earlier first byte.
          `?output_format=mp3_22050_32&optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            // Flash is the low-latency model — a conversation needs speed more
            // than it needs the last few percent of quality.
            model_id: 'eleven_flash_v2_5',
            voice_settings: {
              stability: 0.4,
              similarity_boost: 0.75,
              speed: 1.05,
            },
          }),
        },
      )
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }

      // Pipe it through rather than buffering. Waiting for the whole file here
      // would throw away everything the streaming endpoint just bought us.
      res.writeHead(200, {
        ...cors,
        'content-type': 'audio/mpeg',
        'cache-control': 'no-cache',
      })
      for await (const chunk of upstream.body) res.write(Buffer.from(chunk))
      return res.end()
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  // Speech to text. The browser captures one spoken segment as a compressed
  // audio blob and posts the raw bytes here; the bridge hands them to
  // ElevenLabs Scribe and returns the transcript. This is what replaced the
  // browser's own SpeechRecognition — that API dies silently under always-on
  // use, and a server-side transcriber cannot. Detecting that the user is
  // speaking at all is done locally with voice-activity detection, which never
  // touches this endpoint; this is only for the words.
  if (req.method === 'POST' && req.url === '/stt') {
    const rawHeaderLang = String(req.headers['x-jarvis-lang'] ?? 'auto').trim().toLowerCase()
    const requestedLang = ['uz', 'ru', 'en', 'auto'].includes(rawHeaderLang) ? rawHeaderLang : 'auto'
    const type = req.headers['content-type'] || 'audio/webm'
    const chunks = []
    let size = 0
    let overflowed = false
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 25 * 1024 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(413, cors)
      return res.end('audio too large')
    }
    if (size < 1200) {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: '', language: requestedLang === 'auto' ? 'unknown' : requestedLang }))
    }

    const sttAbort = new AbortController()
    const onSttClose = () => {
      if (!res.writableEnded) sttAbort.abort()
    }
    req.on('close', onSttClose)
    try {
      const result = await speechService.transcribeAudio({
        buffer: Buffer.concat(chunks),
        mimeType: type,
        requestedLanguage: requestedLang,
        signal: sttAbort.signal,
      })
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify(result))
    } catch (err) {
      const code = err?.code ?? 'stt_error'
      const statusCode =
        code === 'empty_audio' || code === 'corrupt_audio' || code === 'invalid_audio'
          ? 400
          : code === 'oversized_audio'
            ? 413
            : code === 'unsupported_format'
              ? 415
              : code === 'cancelled'
                ? 499
                : code === 'uzbek_stt_unavailable'
                  ? 503
                  : 502
      if (!res.headersSent) {
        res.writeHead(statusCode, { ...cors, 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: String(err?.message ?? err), code }))
      }
    } finally {
      req.off('close', onSttClose)
    }
  }

  res.writeHead(404, cors)
  res.end()
}

const server = http.createServer((req, res) => {
  // The handler is async, so anything it throws would otherwise become an
  // unhandled rejection and leave the browser waiting on a socket that is
  // never going to answer.
  handleRequest(req, res).catch((err) => {
    console.error('[jarvis] request failed:', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

const wss = new WebSocketServer({
  server,
  // The handshake is the only place a page can be turned away, so it happens
  // here rather than after the socket is open. Rejections are logged loudly:
  // the likeliest cause is a dev server on an unexpected port, and a silent
  // 403 would look like the bridge simply isn't running.
  verifyClient: ({ origin, req }, done) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path !== '/' && path !== '/ws') {
      console.warn(`[jarvis] rejected websocket on path ${path}`)
      return done(false, 403, 'Forbidden')
    }
    if (!hostAllowed(req.headers.host)) {
      console.warn(`[jarvis] rejected websocket for host ${req.headers.host ?? '(none)'}`)
      return done(false, 403, 'Forbidden')
    }
    if (!originAllowed(origin)) {
      console.warn(
        `[jarvis] rejected websocket from origin ${origin ?? '(none)'}` +
          ' — set JARVIS_ALLOWED_ORIGINS to permit it',
      )
      return done(false, 403, 'Forbidden')
    }
    done(true)
  },
})
// A port someone else holds is the commonest reason the bridge won't start, and
// Node's default is an unhandled 'error' event and a stack trace. Say it plainly
// and exit non-zero, so a launcher knows the brain never came up.
server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `[jarvis] port ${PORT} on ${HOST} is already in use — stop whatever holds it or set JARVIS_BRIDGE_PORT`
      : `[jarvis] bridge could not listen on ${HOST}:${PORT}: ${err.message}`,
  )
  process.exit(1)
})
await new Promise((resolve) => server.listen(PORT, HOST, resolve))

const LOOPBACK = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost'
const bound = server.address()
defaultSystemTelemetry.startBackgroundPolling(2000)
console.log(
  `[jarvis] bridge listening on ws://${bound.family === 'IPv6' ? `[${bound.address}]` : bound.address}:${bound.port}`,
)
if (!LOOPBACK) {
  console.warn(
    `[jarvis] WARNING: listening on ${HOST}, not loopback — other machines on this network can reach the bridge`,
  )
}
console.log(
  `[jarvis] speech ${elevenKey() ? 'via ElevenLabs (key from MCP config)' : 'using browser fallback voice'}`,
)
console.log(`[jarvis] model ${MODEL} · effort ${EFFORT}`)
const aiConfig = loadProviderConfig(process.env)
const languageConfig = loadLanguageConfig(process.env)
// Auto-select locally installed GigaAM-Multilingual-v2 (proven 13.7% WER / ~493ms warm vs 66.7% Groq / 59.0% Whisper-small)
// while keeping loadLanguageConfig({}) defaults untouched for unit tests and honoring explicit env overrides.
const explicitSttProvider = String(process.env.JARVIS_STT_PROVIDER ?? '').trim().toLowerCase()
const explicitGigaamFlag = String(process.env.JARVIS_GIGAAM_ENABLED ?? '').trim().toLowerCase()
const gigaamAvailability = checkGigaamAvailability()
const autoEnableGigaam =
  gigaamAvailability.ready &&
  explicitSttProvider !== 'whisper' &&
  explicitSttProvider !== 'groq' &&
  explicitGigaamFlag !== 'false'
const serverLanguageConfig = autoEnableGigaam
  ? {
      ...languageConfig,
      stt: {
        ...languageConfig.stt,
        provider: 'gigaam',
        gigaamEnabled: true,
        gigaamShadowMode: false,
      },
    }
  : languageConfig
const PREFERRED_WHISPER_DIR =
  process.env.JARVIS_WHISPER_MODEL_DIR ||
  (existsSync(join(homedir(), '.jarvis', 'models', 'whisper-small-uzbek', 'model.safetensors'))
    ? join(homedir(), '.jarvis', 'models', 'whisper-small-uzbek')
    : join(homedir(), '.jarvis', 'models', 'whisper-base-uzbek'))
const speechService = new SpeechService({
  languageConfig: serverLanguageConfig,
  projectRoot: PROJECT_ROOT,
  groqApiKey: aiConfig.providers.groq?.apiKey ?? null,
  elevenlabsApiKey: elevenKey(),
  whisperModelDir: PREFERRED_WHISPER_DIR,
})
console.log(
  `[jarvis] language default=${serverLanguageConfig.defaultLanguage} output=${serverLanguageConfig.outputLanguage} switch=${serverLanguageConfig.allowLanguageSwitch} stt=${speechService.getStatus().stt.provider}`,
)
const aiRegistry = new ProviderRegistry()
const aiHealth = new ProviderHealthMonitor({
  failureThreshold: aiConfig.routing.circuitFailureThreshold,
  cooldownMs: aiConfig.routing.circuitCooldownMs,
})
const aiUsage = new UsageMonitor()
const aiRouter = new ModelRouter({
  config: aiConfig,
  registry: aiRegistry,
  healthMonitor: aiHealth,
  usageMonitor: aiUsage,
  approvedFreeModels: parseApprovedFreeModels(process.env),
})

const JARVIS_HOME = join(homedir(), '.jarvis')
const CAPTURES_DIR = join(JARVIS_HOME, 'captures')
mkdirSync(CAPTURES_DIR, { recursive: true })
const AUDIT_LOG_PATH = join(JARVIS_HOME, 'audit.jsonl')
const auditLogger = new AuditLogger({
  filePath: AUDIT_LOG_PATH,
  extraSecrets: () => collectConfigSecrets(aiConfig),
})
// Read-only catalog instance for GET /tools (no UI approval channel attached, fails closed).
const catalogTools = new ToolRegistry({
  workspace: WORKSPACE,
  roots: TOOL_ROOTS,
  capturesDir: CAPTURES_DIR,
  allowWrites: ALLOW_WRITES,
  permissionStore: defaultPermissionStore,
  approvalEngine: new ApprovalEngine({ permissionStore: defaultPermissionStore }),
  auditLogger,
})

// Optional legacy Claude Agent SDK mode (never required by default).
const USE_LEGACY_CLAUDE_SDK = process.env.JARVIS_USE_CLAUDE_SDK === '1'

const BOOT_BRAIN = detectClaudeStatus({
  model: MODEL,
  effort: EFFORT,
  allowWrites: ALLOW_WRITES,
  checkCliOnPath: false,
})
const buildUnifiedHealth = () => {
  const eleven = Boolean(elevenKey())
  const speech = speechService.getStatus()
  const providersSnapshot = aiRouter.getStatusSnapshot()
  const brain = USE_LEGACY_CLAUDE_SDK
    ? BOOT_BRAIN
    : {
        ready: providersSnapshot.ready,
        executableAvailable: true,
        executableSource: 'multi-provider',
        claudeBundled: BOOT_BRAIN.claudeBundled,
        claudeCliOnPath: BOOT_BRAIN.claudeCliOnPath,
        authState: providersSnapshot.ready ? 'configured' : 'unauthenticated',
        authSource: providersSnapshot.activeProvider ?? providersSnapshot.selectedProvider,
        model: providersSnapshot.activeModel ?? 'auto',
        effort: 'standard',
        allowWrites: ALLOW_WRITES,
        message: providersSnapshot.message,
        selectedProvider: providersSnapshot.selectedProvider,
        activeProvider: providersSnapshot.activeProvider,
        costPolicy: providersSnapshot.costPolicy,
      }
  return {
    ok: true,
    tts: speech.tts.localReady || speech.tts.elevenlabsReady,
    stt: speech.stt.localReady || speech.stt.groqFallback.ready || speech.stt.elevenlabsReady,
    engines: {
      tts: speech.tts.provider,
      stt: speech.stt.provider,
      elevenlabsConfigured: eleven,
    },
    language: toPublicLanguageConfig(serverLanguageConfig),
    speech,
    brain,
    providers: providersSnapshot,
  }
}

console.log(
  `[jarvis] multi-provider router ready (selected=${aiConfig.selectedProvider}, freeOnly=${aiConfig.costPolicy.freeOnly}, allowPaid=${aiConfig.costPolicy.allowPaidModels})`,
)
const initialProviders = aiRouter.getStatusSnapshot()
console.log(`[jarvis] AI providers: ${initialProviders.message}`)
// Best-effort non-blocking probe for enabled providers (e.g. Ollama Local if enabled).
void aiRouter.probeAll().catch(() => {})
// Pre-warm local Gapiring Edge v2 worker & cache common Uzbek short replies so first response speaks instantly.
void speechService.prewarmTts().then((r) => {
  if (r?.warmed) {
    console.log(`[jarvis] TTS pre-warmed (loadMs=${r.loadMs ?? 0}, cached=${r.cached})`)
  }
}).catch(() => {})
// Pre-warm read-only Telegram MTProto contact list cache so voice contact matching takes 0 ms!
void listTelegramContactsMtproto().then((list) => {
  if (list.length > 0) console.log(`[jarvis] Telegram contacts cache warmed (${list.length})`)
}).catch(() => {})
// Pre-warm primary local STT worker so Push-to-Talk runs at ~450-550ms warm latency (zero cold load delay).
const bootStt = speechService.getStatus().stt
if (bootStt.gigaam?.activeAsProduction) {
  console.log('[jarvis] STT warming ai-sage/GigaAM-Multilingual-v2 (first boot ~43s, then ~0.5s/command)...')
  void speechService.gigaamStt.ensureStarted({ timeoutMs: 90_000 }).then((r) => {
    console.log(`[jarvis] STT pre-warmed (${r?.model ?? 'ai-sage/GigaAM-Multilingual-v2'}, loadMs=${r?.loadMs ?? 0})`)
  }).catch((err) => {
    console.warn(`[jarvis] GigaAM pre-warm failed (${err?.message ?? err}); warming local Whisper fallback...`)
    if (bootStt.localWorker?.ready) {
      void speechService.localStt.ensureStarted().then((r) => {
        console.log(`[jarvis] STT fallback pre-warmed (${r?.model ?? 'local-whisper'}, loadMs=${r?.loadMs ?? 0})`)
      }).catch(() => {})
    }
  })
} else if (bootStt.localWorker?.ready) {
  void speechService.localStt.ensureStarted().then((r) => {
    console.log(`[jarvis] STT pre-warmed (${r?.model ?? 'local-whisper'}, loadMs=${r?.loadMs ?? 0})`)
  }).catch(() => {})
}
console.log(
  `[jarvis] MCP servers from config: ${Object.keys(MCP_SERVERS).join(', ') || 'none'}` +
    (ACCOUNT_CONNECTORS ? ' · account connectors ON' : ' · account connectors off'),
)
console.log(
  `[jarvis] writes ${ALLOW_WRITES ? 'ENABLED' : 'disabled'}` +
    (ALLOW_WRITES ? '' : ' — set JARVIS_ALLOW_WRITES=1 to permit shell/file/device actions'),
)
// Asynchronous, so it lands a beat after the rest of the banner. Worth printing
// at all because an extension that is simply not running is indistinguishable
// at the tool boundary from one that is broken, and this is the one place the
// difference can be stated before anybody asks a question that depends on it.
if (DISABLED.size) console.log(`[jarvis] disabled: ${[...DISABLED].join(', ')}`)
if (!DISABLED.has('browser')) void chromeAvailable().then((ok) => {
  console.log(
    ok
      ? `[jarvis] browser control ready${ALLOW_WRITES ? '' : ' (reading only — clicking and typing need JARVIS_ALLOW_WRITES=1)'}`
      : '[jarvis] browser control unavailable — open Chrome with the Claude extension enabled',
  )
})

console.log(
  '[jarvis] accepting local dev origins' +
    (EXTRA_ORIGINS.size ? ` plus ${[...EXTRA_ORIGINS].join(', ')}` : '') +
    (ALLOW_NO_ORIGIN ? ' and clients that send no origin' : ''),
)

wss.on('connection', (socket) => {
  console.log('[jarvis] client connected')

  if (!USE_LEGACY_CLAUDE_SDK) {
    attachMultiProviderSession({
      socket,
      router: aiRouter,
      config: aiConfig,
      workspace: WORKSPACE,
      roots: TOOL_ROOTS,
      capturesDir: CAPTURES_DIR,
      auditLogger,
      allowWrites: ALLOW_WRITES,
      systemPrompt: '',
      languageConfig,
      speechService,
      getServers: () => ['jarvis-local-tools', ...Object.keys(MCP_SERVERS)],
      memoryPersistPath: join(homedir(), '.jarvis', 'memory.json'),
    })
    return
  }

  attachBrainSession({
    socket,
    queryFn: query,
    decideTool,
    getServers: () => Object.keys(MCP_SERVERS),
    getBrainStatus: () =>
      detectClaudeStatus({
        model: MODEL,
        effort: EFFORT,
        allowWrites: ALLOW_WRITES,
        checkCliOnPath: false,
      }),
    buildOptions: ({ send, ask }) => ({
      mcpServers: {
        ...MCP_SERVERS,
        jarvis: displayServer(
          (panel) => send({ type: 'panel', panel }),
          (blade) => send({ type: 'blade', blade }),
          { camera: !DISABLED.has('camera') },
        ),
        ...(DISABLED.has('interface')
          ? {}
          : { jarvis_ui: uiServer((op, args) => send({ type: 'ui', op, args })) }),
        ...(DISABLED.has('browser')
          ? {}
          : { jarvis_chrome: chromeServer({ allowWrites: ALLOW_WRITES }) }),
        ...(DISABLED.has('camera') ? {} : { jarvis_eyes: visionServer(ask) }),
      },
      systemPrompt: SYSTEM_PROMPT,
      cwd: WORKSPACE,
      tools: builtinTools(ALLOW_WRITES),
      hooks: { PreToolUse: [{ hooks: [enforcePolicy] }] },
      settingSources: [],
      strictMcpConfig: !ACCOUNT_CONNECTORS,
      model: MODEL,
      effort: EFFORT,
      maxTurns: 24,
      persistSession: process.env.JARVIS_KEEP_TRANSCRIPTS === '1',
      ...(process.env.JARVIS_CLAUDE_EXECUTABLE
        ? { pathToClaudeCodeExecutable: process.env.JARVIS_CLAUDE_EXECUTABLE }
        : {}),
      permissionMode: 'default',
      includePartialMessages: true,
      canUseTool: async (toolName) => {
        const ok = decideTool(toolName)
        console.log(`[jarvis] tool ${toolName} -> ${ok ? 'allow' : 'deny'}`)
        return ok
          ? { behavior: 'allow' }
          : {
              behavior: 'deny',
              message:
                'Blocked: JARVIS is running in read-only mode and cannot take' +
                ' actions that change anything. Tell the user this action is' +
                ' unavailable until they enable write access on the machine.',
            }
      },
    }),
  })
})
