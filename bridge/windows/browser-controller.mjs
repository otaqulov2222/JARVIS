/**
 * Real Chromium CDP Browser Controller (Microsoft Edge & Google Chrome).
 *
 * Security & honesty invariants:
 *   - Binds STRICTLY to 127.0.0.1 loopback (never exposes remote debugging to LAN).
 *   - Uses an isolated persistent profile on C:\Users\VAKSINA\.jarvis\browser-profile
 *     so existing personal browser windows are never killed or disturbed.
 *   - NEVER reads, logs, or exports browser history, passwords, cookies, or tokens.
 *   - Uses ONLY public vetted http(s) URLs (via `vetTarget`).
 *   - Zero new npm dependencies: uses already-installed `ws` + Node built-ins.
 *   - NEVER fabricates `PLAYBACK_VERIFIED` — requires `/watch?v=` URL, `!paused`,
 *     `!muted`, `volume > 0`, AND measurable `currentTime` progression!
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { vetTarget } from '../net.mjs'
import { runWindowsScript } from './native-runner.mjs'

export const AUDIO_STATES = Object.freeze({
  VIDEO_PLAYING: 'VIDEO_PLAYING',
  BROWSER_AUDIO_ENABLED: 'BROWSER_AUDIO_ENABLED',
  AUDIO_SESSION_ACTIVE: 'AUDIO_SESSION_ACTIVE',
  AUDIO_SESSION_VOLUME: 'AUDIO_SESSION_VOLUME',
  AUDIO_SIGNAL_DETECTED: 'AUDIO_SIGNAL_DETECTED',
  AUDIO_OUTPUT_UNVERIFIED: 'AUDIO_OUTPUT_UNVERIFIED',
  PLAYBACK_VERIFIED: 'PLAYBACK_VERIFIED',
  AUDIO_OUTPUT_VERIFIED: 'AUDIO_OUTPUT_VERIFIED',
  FAILED: 'FAILED',
})

export const MEDIA_STATES = Object.freeze({
  PENDING: 'PENDING',
  APP_OPENED: 'APP_OPENED',
  SEARCHING: 'SEARCHING',
  RESULT_SELECTED: 'RESULT_SELECTED',
  PLAYER_WAITING: 'PLAYER_WAITING',
  PLAYER_READY: 'PLAYER_READY',
  PLAYER_OPENED: 'PLAYER_OPENED',
  PLAY_REQUESTED: 'PLAY_REQUESTED',
  PLAY_BLOCKED: 'PLAY_BLOCKED',
  PLAYING: 'PLAYING',
  PLAYING_VERIFIED: 'PLAYING_VERIFIED',
  VIDEO_PLAYING: 'VIDEO_PLAYING',
  BROWSER_AUDIO_ENABLED: 'BROWSER_AUDIO_ENABLED',
  AUDIO_SESSION_ACTIVE: 'AUDIO_SESSION_ACTIVE',
  AUDIO_SESSION_VOLUME: 'AUDIO_SESSION_VOLUME',
  AUDIO_SIGNAL_DETECTED: 'AUDIO_SIGNAL_DETECTED',
  AUDIO_OUTPUT_UNVERIFIED: 'AUDIO_OUTPUT_UNVERIFIED',
  PLAYBACK_VERIFIED: 'PLAYBACK_VERIFIED',
  AUDIO_OUTPUT_VERIFIED: 'AUDIO_OUTPUT_VERIFIED',
  PAUSED_VERIFIED: 'PAUSED_VERIFIED',
  MUTED_VERIFIED: 'MUTED_VERIFIED',
  UNMUTED_VERIFIED: 'UNMUTED_VERIFIED',
  VOLUME_VERIFIED: 'VOLUME_VERIFIED',
  STOPPING_PLAYBACK: 'STOPPING_PLAYBACK',
  PLAYBACK_STOPPED: 'PLAYBACK_STOPPED',
  CLOSING_TAB: 'CLOSING_TAB',
  TAB_CLOSED: 'TAB_CLOSED',
  BROWSER_CLOSED: 'BROWSER_CLOSED',
  PARTIAL_SUCCESS: 'PARTIAL_SUCCESS',
  NO_ACTIVE_MEDIA_TARGET: 'NO_ACTIVE_MEDIA_TARGET',
  NEEDS_PERMISSION: 'NEEDS_PERMISSION',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
})

export function buildManagedBrowserLaunchArgs({ port = DEFAULT_CDP_PORT, profileDir = DEFAULT_PROFILE_DIR } = {}) {
  return [
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-media-suspend',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ]
}

export function normalizeVolumePercent(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  if (n <= 0) return 0
  if (n > 0 && n < 1) return Math.round(n * 100)
  return Math.max(0, Math.min(100, Math.round(n)))
}

/**
 * Strictly READ-ONLY Windows Core Audio output & browser session verification.
 * NEVER modifies volume, mute, endpoints, drivers, services, or Registry.
 * NEVER claims physical speaker/headphone output is verified (`physicalOutputVerified: false`).
 */
export async function probeWindowsAudioOutput({ browser = 'edge', pid = null, runner = runWindowsScript } = {}) {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      audioSessionActive: false,
      audioSignalDetected: false,
      physicalOutputVerified: false,
      code: 'non_windows',
      defaultEndpoint: null,
      browserSession: null,
    }
  }
  const procMatch = String(browser ?? 'edge').toLowerCase().includes('chrome') ? 'chrome' : 'msedge'
  try {
    const out = await runner({
      input: { procMatch, pid: pid ? Number(pid) : 0 },
      timeoutMs: 4500,
      script: `
        Add-Type -TypeDefinition @"
        using System;
        using System.Diagnostics;
        using System.Runtime.InteropServices;
        public static class JarvisOutAudioProbe {
          [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EnumCo {}
          [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IEnumDev { int E(int f, int m, out IntPtr c); int GetDef(int f, int r, out IDev d); }
          [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IDev { int Act(ref Guid g, int c, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); int OpenPS(int a, out IPS s); int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); }
          [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IPS { int GC(out uint c); int GA(uint i, out PK k); int GV(ref PK k, out PV v); }
          [StructLayout(LayoutKind.Sequential)] struct PK { public Guid f; public uint p; }
          [StructLayout(LayoutKind.Sequential)] struct PV { public ushort vt, r1, r2, r3; public IntPtr p, p2; }
          [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IVol { int R1(); int R2(); int CC(out uint n); int R3(); int R4(); int R5(); int GetScalar(out float a); int R6(); int R7(); int R8(); int R9(); int R10(); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m); }
          [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IMeter { int Peak(out float p); }
          [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISM2 { int R1(); int R2(); int GetSE(out ISE e); }
          [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISE { int GC(out int c); int GS(int i, out ISess s); }
          [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISess { [PreserveSig] int GetState(out int st); }
          [Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISess2 {
            [PreserveSig] int A(out int st);
            [PreserveSig] int B([MarshalAs(UnmanagedType.LPWStr)] out string n);
            [PreserveSig] int C([MarshalAs(UnmanagedType.LPWStr)] string n, ref Guid g);
            [PreserveSig] int D([MarshalAs(UnmanagedType.LPWStr)] out string p);
            [PreserveSig] int E([MarshalAs(UnmanagedType.LPWStr)] string p, ref Guid g);
            [PreserveSig] int F(out Guid g);
            [PreserveSig] int G(ref Guid g, ref Guid c);
            [PreserveSig] int H(IntPtr p);
            [PreserveSig] int I(IntPtr p);
            [PreserveSig] int J([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int K([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int GetPid(out uint pid);
            [PreserveSig] int IsSys();
          }
          [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISVol { [PreserveSig] int SetV(float l, ref Guid g); [PreserveSig] int GetV(out float l); [PreserveSig] int SetM([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g); [PreserveSig] int GetM([MarshalAs(UnmanagedType.Bool)] out bool m); }
          [Guid("1C158861-B533-4B30-B1CF-E853E51C59B8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IChVol { [PreserveSig] int GetCount(out uint c); [PreserveSig] int SetCh(uint i, float l, ref Guid g); [PreserveSig] int GetCh(uint i, out float l); }

          public static string Check(string targetName, int targetPid, string allowedPidsCsv) {
            var allowed = new System.Collections.Generic.HashSet<uint>();
            if (!String.IsNullOrEmpty(allowedPidsCsv)) {
              foreach (var part in allowedPidsCsv.Split(',')) {
                uint ap; if (UInt32.TryParse(part.Trim(), out ap) && ap > 0) allowed.Add(ap);
              }
            }
            var en = (IEnumDev)new EnumCo();
            IDev dev; en.GetDef(0, 0, out dev);
            string id; dev.GetId(out id);
            string epName = "";
            try { IPS ps; dev.OpenPS(0, out ps); PK pk = new PK { f = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), p = 14 }; PV pv; ps.GV(ref pk, out pv); if (pv.vt == 31) epName = Marshal.PtrToStringUni(pv.p) ?? ""; } catch {}
            Guid gv = typeof(IVol).GUID, gm = typeof(IMeter).GUID, gs = typeof(ISM2).GUID;
            object ov; dev.Act(ref gv, 1, IntPtr.Zero, out ov);
            float mv = 0f; bool mm = false; ((IVol)ov).GetScalar(out mv); ((IVol)ov).GetMute(out mm);
            object om; dev.Act(ref gm, 1, IntPtr.Zero, out om);
            float epPeak = 0f; ((IMeter)om).Peak(out epPeak);
            bool found = false; bool active = false; uint spid = 0; float sv = 0f; bool sm = false; float spk = 0f; string chJson = "[]";
            try {
              object os; dev.Act(ref gs, 1, IntPtr.Zero, out os);
              ISE se; ((ISM2)os).GetSE(out se);
              int cnt; se.GC(out cnt);
              for (int i = 0; i < cnt; i++) {
                ISess s; se.GS(i, out s);
                var s2 = (ISess2)s;
                uint pid; s2.GetPid(out pid);
                if (pid == 0 || s2.IsSys() == 0) continue;
                bool matched = false;
                if (allowed.Count > 0) {
                  matched = allowed.Contains(pid);
                } else {
                  string pn = "";
                  try { pn = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch {}
                  matched = (pn == targetName);
                }
                if (matched) {
                  int st; s.GetState(out st);
                  float v; bool mu; ((ISVol)s).GetV(out v); ((ISVol)s).GetM(out mu);
                  float pk = 0f; try { ((IMeter)s).Peak(out pk); } catch {}
                  if (!found || st == 1 || pk > spk) {
                    found = true; active = (st == 1); spid = pid; sv = v; sm = mu; spk = pk;
                    try {
                      var cv = (IChVol)s; uint cc; cv.GetCount(out cc);
                      var ps2 = new string[cc];
                      for (uint ci = 0; ci < cc; ci++) { float cl; cv.GetCh(ci, out cl); ps2[ci] = cl.ToString(System.Globalization.CultureInfo.InvariantCulture); }
                      chJson = "[" + String.Join(",", ps2) + "]";
                    } catch { chJson = "[]"; }
                  }
                }
              }
            } catch {}
            string safeEp = epName.Replace("\\\\", "\\\\\\\\").Replace("\\"", "'");
            return String.Format("{{\\"ok\\":true,\\"endpointName\\":\\"{0}\\",\\"endpointId\\":\\"{1}\\",\\"masterVol\\":{2},\\"masterMute\\":{3},\\"epPeak\\":{4},\\"sessFound\\":{5},\\"sessActive\\":{6},\\"sessPid\\":{7},\\"sessVol\\":{8},\\"sessMute\\":{9},\\"sessPeak\\":{10},\\"sessChannels\\":{11}}}",
              safeEp, id, mv.ToString(System.Globalization.CultureInfo.InvariantCulture), mm.ToString().ToLowerInvariant(),
              epPeak.ToString(System.Globalization.CultureInfo.InvariantCulture), found.ToString().ToLowerInvariant(),
              active.ToString().ToLowerInvariant(), spid, sv.ToString(System.Globalization.CultureInfo.InvariantCulture),
              sm.ToString().ToLowerInvariant(), spk.ToString(System.Globalization.CultureInfo.InvariantCulture), chJson);
          }
        }
"@
        $targetPid = [int]$Params.pid
        $allowedPids = ''
        if ($targetPid -gt 0) {
          $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId
          $children = @{}
          foreach ($pr in $procs) {
            $pp = [int]$pr.ParentProcessId
            if (-not $children.ContainsKey($pp)) { $children[$pp] = New-Object System.Collections.Generic.List[int] }
            $children[$pp].Add([int]$pr.ProcessId)
          }
          $seen = New-Object System.Collections.Generic.HashSet[int]
          $q = New-Object System.Collections.Generic.Queue[int]
          [void]$seen.Add($targetPid); $q.Enqueue($targetPid)
          while ($q.Count -gt 0) {
            $cur = $q.Dequeue()
            if ($children.ContainsKey($cur)) {
              foreach ($ch in $children[$cur]) {
                if ($seen.Add($ch)) { $q.Enqueue($ch) }
              }
            }
          }
          $allowedPids = ($seen -join ',')
        }
        [JarvisOutAudioProbe]::Check([string]$Params.procMatch, [int]$Params.pid, $allowedPids)
      `,
    })
    if (!out || typeof out !== 'object') {
      return {
        ok: false,
        audioSessionActive: false,
        audioSignalDetected: false,
        physicalOutputVerified: false,
        code: 'probe_empty',
        defaultEndpoint: null,
        browserSession: null,
      }
    }
    const epPeak = Number(out.epPeak ?? 0)
    const sessPeak = Number(out.sessPeak ?? 0)
    const audioSessionActive = Boolean(out.sessFound && out.sessActive)
    const audioSignalDetected = epPeak > 0.001 || sessPeak > 0.001
    return {
      ok: true,
      defaultEndpoint: {
        name: out.endpointName || null,
        id: out.endpointId || null,
        masterVolume: Number(out.masterVol ?? 0),
        muted: Boolean(out.masterMute),
        endpointPeak: Number(epPeak.toFixed(5)),
      },
      browserSession: {
        found: Boolean(out.sessFound),
        pid: out.sessPid ? Number(out.sessPid) : null,
        processName: procMatch,
        active: Boolean(out.sessActive),
        volume: Number(out.sessVol ?? 0),
        perChannelVolume: Array.isArray(out.sessChannels) ? out.sessChannels.map((n) => Number(n)) : [],
        muted: Boolean(out.sessMute),
        peak: Number(sessPeak.toFixed(5)),
      },
      audioSessionVolume: out.sessFound ? Number(Number(out.sessVol ?? 0).toFixed(3)) : null,
      audioSessionActive,
      audioSignalDetected,
      physicalOutputVerified: false,
      checkedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      ok: false,
      audioSessionActive: false,
      audioSignalDetected: false,
      physicalOutputVerified: false,
      code: 'probe_error',
      error: String(err?.message ?? err).slice(0, 120),
      defaultEndpoint: null,
      browserSession: null,
    }
  }
}

/**
 * Adjust ONLY the matching browser's Core Audio session volume/mute (strictly clamped 0.0–1.0).
 * NEVER changes Windows master volume, Telegram, Registry, drivers, or audio services.
 */
export async function setBrowserAudioSessionVolume({
  browser = 'edge',
  pid = null,
  volume = null,
  muted = null,
  runner = runWindowsScript,
} = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, skipped: true, code: 'non_windows' }
  }
  const procMatch = String(browser ?? 'edge').toLowerCase().includes('chrome') ? 'chrome' : 'msedge'
  const hasVol = volume !== null && volume !== undefined && Number.isFinite(Number(volume))
  const clampedVol = hasVol ? Math.max(0, Math.min(1, Number(volume) > 1 ? Number(volume) / 100 : Number(volume))) : -1
  const muteMode = muted === null || muted === undefined ? -1 : muted ? 1 : 0
  try {
    const out = await runner({
      input: { procMatch, pid: pid ? Number(pid) : 0, vol: clampedVol, muteMode },
      timeoutMs: 4500,
      script: `
        Add-Type -TypeDefinition @"
        using System;
        using System.Diagnostics;
        using System.Runtime.InteropServices;
        public static class JarvisSetBrVol {
          [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EnumCo {}
          [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IEnumDev { int E(int f, int m, out IntPtr c); int GetDef(int f, int r, out IDev d); }
          [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface IDev { int Act(ref Guid g, int c, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
          [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISM2 { int R1(); int R2(); int GetSE(out ISE e); }
          [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISE { int GC(out int c); int GS(int i, out ISess s); }
          [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISess { [PreserveSig] int GetState(out int st); }
          [Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISess2 {
            [PreserveSig] int A(out int st); [PreserveSig] int B([MarshalAs(UnmanagedType.LPWStr)] out string n);
            [PreserveSig] int C([MarshalAs(UnmanagedType.LPWStr)] string n, ref Guid g); [PreserveSig] int D([MarshalAs(UnmanagedType.LPWStr)] out string p);
            [PreserveSig] int E([MarshalAs(UnmanagedType.LPWStr)] string p, ref Guid g); [PreserveSig] int F(out Guid g);
            [PreserveSig] int G(ref Guid g, ref Guid c); [PreserveSig] int H(IntPtr p); [PreserveSig] int I(IntPtr p);
            [PreserveSig] int J([MarshalAs(UnmanagedType.LPWStr)] out string id); [PreserveSig] int K([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int GetPid(out uint pid); [PreserveSig] int IsSys();
          }
          [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
          interface ISVol { [PreserveSig] int SetV(float l, ref Guid g); [PreserveSig] int GetV(out float l); [PreserveSig] int SetM([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g); [PreserveSig] int GetM([MarshalAs(UnmanagedType.Bool)] out bool m); }
          public static string Apply(string targetName, int targetPid, string allowedPidsCsv, float vol, int muteMode) {
            var allowed = new System.Collections.Generic.HashSet<uint>();
            if (!String.IsNullOrEmpty(allowedPidsCsv)) {
              foreach (var part in allowedPidsCsv.Split(',')) {
                uint ap; if (UInt32.TryParse(part.Trim(), out ap) && ap > 0) allowed.Add(ap);
              }
            }
            // STRICT safety: when targetPid is known, NEVER fall back to matching unrelated browsers by name!
            if (targetPid > 0 && allowed.Count == 0) {
              return "{\\"ok\\":false,\\"updated\\":0,\\"pid\\":0,\\"volume\\":0,\\"muted\\":false,\\"code\\":\\"BROWSER_AUDIO_SESSION_NOT_FOUND\\"}";
            }
            var en = (IEnumDev)new EnumCo();
            IDev dev; en.GetDef(0, 0, out dev);
            Guid gs = typeof(ISM2).GUID;
            object os; dev.Act(ref gs, 1, IntPtr.Zero, out os);
            ISE se; ((ISM2)os).GetSE(out se);
            int cnt; se.GC(out cnt);
            Guid ctx = Guid.Empty;
            int updated = 0; uint lastPid = 0; float lastVol = 0f; bool lastMute = false;
            for (int i = 0; i < cnt; i++) {
              ISess s; se.GS(i, out s);
              var s2 = (ISess2)s;
              uint pid; s2.GetPid(out pid);
              if (pid == 0 || s2.IsSys() == 0) continue;
              bool matched = false;
              if (allowed.Count > 0) {
                matched = allowed.Contains(pid);
              } else {
                string pn = "";
                try { pn = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch {}
                matched = (pn == targetName);
              }
              if (matched) {
                var sv = (ISVol)s;
                if (vol >= 0f && vol <= 1f) sv.SetV(vol, ref ctx);
                if (muteMode == 0) sv.SetM(false, ref ctx);
                else if (muteMode == 1) sv.SetM(true, ref ctx);
                sv.GetV(out lastVol); sv.GetM(out lastMute);
                lastPid = pid; updated++;
              }
            }
            if (updated == 0) {
              return "{\\"ok\\":false,\\"updated\\":0,\\"pid\\":0,\\"volume\\":0,\\"muted\\":false,\\"code\\":\\"BROWSER_AUDIO_SESSION_NOT_FOUND\\"}";
            }
            return String.Format("{{\\"ok\\":true,\\"updated\\":{0},\\"pid\\":{1},\\"volume\\":{2},\\"muted\\":{3}}}",
              updated, lastPid,
              lastVol.ToString(System.Globalization.CultureInfo.InvariantCulture),
              lastMute.ToString().ToLowerInvariant());
          }
        }
"@
        $targetPid = [int]$Params.pid
        $allowedPids = ''
        if ($targetPid -gt 0) {
          $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId
          $children = @{}
          foreach ($pr in $procs) {
            $pp = [int]$pr.ParentProcessId
            if (-not $children.ContainsKey($pp)) { $children[$pp] = New-Object System.Collections.Generic.List[int] }
            $children[$pp].Add([int]$pr.ProcessId)
          }
          $seen = New-Object System.Collections.Generic.HashSet[int]
          $q = New-Object System.Collections.Generic.Queue[int]
          [void]$seen.Add($targetPid); $q.Enqueue($targetPid)
          while ($q.Count -gt 0) {
            $cur = $q.Dequeue()
            if ($children.ContainsKey($cur)) {
              foreach ($ch in $children[$cur]) {
                if ($seen.Add($ch)) { $q.Enqueue($ch) }
              }
            }
          }
          $allowedPids = ($seen -join ',')
        }
        [JarvisSetBrVol]::Apply([string]$Params.procMatch, [int]$Params.pid, $allowedPids, [float]$Params.vol, [int]$Params.muteMode)
      `,
    })
    return out ?? { ok: false, updated: 0 }
  } catch (err) {
    return { ok: false, updated: 0, error: String(err?.message ?? err).slice(0, 120) }
  }
}

export function extractYoutubeVideoId(url = '') {
  try {
    const u = new URL(String(url))
    if (!/(?:^|\.)youtube\.com$/i.test(u.hostname)) return null
    if (u.pathname === '/watch') return u.searchParams.get('v') || null
    const m = /^\/shorts\/([^/?#]+)/.exec(u.pathname)
    return m ? m[1] : null
  } catch {
    return null
  }
}

const DEFAULT_CDP_PORT = 9222
const PROBE_PORTS = [9222, 9223, 9333]
const DEFAULT_PROFILE_DIR = join(homedir(), '.jarvis', 'browser-profile')
const CDP_TIMEOUT_MS = 12_000

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]
const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  join(homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
]

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function findFirstExisting(paths) {
  for (const p of paths) {
    try {
      if (existsSync(p)) return p
    } catch {
      /* ignore */
    }
  }
  return null
}

async function fetchJson(url, timeoutMs = 2000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function activateBrowserWindow({ pid = null, port = null, runner = runWindowsScript } = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, skipped: true, activationResult: 'non_windows' }
  }
  try {
    const out = await runner({
      input: { pid: pid ? Number(pid) : 0, port: port ? Number(port) : 0 },
      timeoutMs: 5000,
      script: `
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class JarvisBrFgWin32 {
          public delegate bool EnumProc(IntPtr h, IntPtr l);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
          [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int nCmd);
          [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
          public struct RECT { public int Left, Top, Right, Bottom; }
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
          public const int SW_SHOW = 5;
          public const int SW_RESTORE = 9;
          public static long Area(IntPtr h) {
            RECT r; if (!GetWindowRect(h, out r)) return 0;
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
        }
"@
        $targetPid = [int]$Params.pid
        if ($targetPid -le 0 -and [int]$Params.port -gt 0) {
          $conn = Get-NetTCPConnection -LocalPort ([int]$Params.port) -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
          if ($conn) { $targetPid = [int]$conn.OwningProcess }
        }
        if ($targetPid -le 0) {
          @{ ok = $false; activationResult = 'pid_unresolved'; pid = 0; hwnd = 0; isForeground = $false } | ConvertTo-Json -Compress
          exit 0
        }
        $script:brWins = New-Object System.Collections.Generic.List[object]
        $cb = [JarvisBrFgWin32+EnumProc]{
          param($h, $l)
          [uint32]$wp = 0
          [void][JarvisBrFgWin32]::GetWindowThreadProcessId($h, [ref]$wp)
          if ([int]$wp -eq $targetPid -and [JarvisBrFgWin32]::IsWindow($h)) {
            $tl = [JarvisBrFgWin32]::GetWindowTextLength($h)
            $vis = [JarvisBrFgWin32]::IsWindowVisible($h)
            $ico = [JarvisBrFgWin32]::IsIconic($h)
            $area = [JarvisBrFgWin32]::Area($h)
            if ($tl -gt 0 -and ($area -gt 10000 -or $ico -or $vis)) {
              $script:brWins.Add(@{ hwnd = [int64]$h; area = [int64]$area; visible = [bool]$vis; iconic = [bool]$ico })
            }
          }
          return $true
        }
        [void][JarvisBrFgWin32]::EnumWindows($cb, [IntPtr]::Zero)
        $best = $script:brWins | Sort-Object { -$_.area } | Select-Object -First 1
        if (-not $best) {
          @{ ok = $false; activationResult = 'window_not_found'; pid = $targetPid; hwnd = 0; isForeground = $false } | ConvertTo-Json -Compress
          exit 0
        }
        $hwnd = [IntPtr]([int64]$best.hwnd)
        $wasIconic = [JarvisBrFgWin32]::IsIconic($hwnd)
        if (-not [JarvisBrFgWin32]::IsWindowVisible($hwnd)) {
          [void][JarvisBrFgWin32]::ShowWindowAsync($hwnd, [JarvisBrFgWin32]::SW_SHOW)
          Start-Sleep -Milliseconds 120
        }
        if ($wasIconic) {
          [void][JarvisBrFgWin32]::ShowWindowAsync($hwnd, [JarvisBrFgWin32]::SW_RESTORE)
          Start-Sleep -Milliseconds 180
        }
        [void][JarvisBrFgWin32]::BringWindowToTop($hwnd)
        [void][JarvisBrFgWin32]::SetForegroundWindow($hwnd)
        Start-Sleep -Milliseconds 140
        $fg = [JarvisBrFgWin32]::GetForegroundWindow()
        if ($fg -ne $hwnd) {
          [uint32]$curTid = [JarvisBrFgWin32]::GetCurrentThreadId()
          [uint32]$tmpPid = 0
          [uint32]$fgTid = if ($fg -ne [IntPtr]::Zero) { [JarvisBrFgWin32]::GetWindowThreadProcessId($fg, [ref]$tmpPid) } else { 0 }
          [uint32]$tgTid = [JarvisBrFgWin32]::GetWindowThreadProcessId($hwnd, [ref]$tmpPid)
          $a1 = $false; $a2 = $false
          try {
            if ($fgTid -ne 0 -and $fgTid -ne $curTid) { $a1 = [JarvisBrFgWin32]::AttachThreadInput($curTid, $fgTid, $true) }
            if ($tgTid -ne 0 -and $tgTid -ne $curTid) { $a2 = [JarvisBrFgWin32]::AttachThreadInput($curTid, $tgTid, $true) }
            [void][JarvisBrFgWin32]::BringWindowToTop($hwnd)
            [void][JarvisBrFgWin32]::SetForegroundWindow($hwnd)
          } finally {
            if ($a2) { [void][JarvisBrFgWin32]::AttachThreadInput($curTid, $tgTid, $false) }
            if ($a1) { [void][JarvisBrFgWin32]::AttachThreadInput($curTid, $fgTid, $false) }
          }
          Start-Sleep -Milliseconds 140
          $fg = [JarvisBrFgWin32]::GetForegroundWindow()
        }
        [uint32]$fgPid = 0
        if ($fg -ne [IntPtr]::Zero) { [void][JarvisBrFgWin32]::GetWindowThreadProcessId($fg, [ref]$fgPid) }
        $isFg = ($fg -eq $hwnd -and [int]$fgPid -eq $targetPid)
        @{
          ok = [bool]$isFg
          pid = $targetPid
          hwnd = [int64]$hwnd
          wasIconic = [bool]$wasIconic
          visible = [bool][JarvisBrFgWin32]::IsWindowVisible($hwnd)
          isForeground = [bool]$isFg
          actualFgHwnd = [int64]$fg
          actualFgPid = [int]$fgPid
          activationResult = if ($isFg) { 'foreground_verified' } else { 'foreground_denied' }
        } | ConvertTo-Json -Compress
      `,
    })
    return out ?? { ok: false, activationResult: 'empty_result', isForeground: false }
  } catch (err) {
    return { ok: false, activationResult: 'error', error: String(err?.message ?? err).slice(0, 120), isForeground: false }
  }
}

export async function detectDefaultBrowser({ runner = runWindowsScript } = {}) {
  if (process.platform !== 'win32') {
    return { browser: 'unknown', progId: null, executablePath: null }
  }
  let progId = null
  try {
    const out = await runner({
      timeoutMs: 4000,
      script: `
        $h = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice' -ErrorAction SilentlyContinue).ProgId
        if (-not $h) { $h = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice' -ErrorAction SilentlyContinue).ProgId }
        @{ progId = [string]$h } | ConvertTo-Json -Compress
      `,
    })
    progId = out?.progId || null
  } catch {
    progId = null
  }

  const lower = String(progId ?? '').toLowerCase()
  const edgeExe = findFirstExisting(EDGE_PATHS)
  const chromeExe = findFirstExisting(CHROME_PATHS)
  if (lower.includes('chrome') && chromeExe) {
    return { browser: 'chrome', progId, executablePath: chromeExe, edgeExe, chromeExe }
  }
  if (lower.includes('msedge') && edgeExe) {
    return { browser: 'edge', progId, executablePath: edgeExe, edgeExe, chromeExe }
  }
  if (chromeExe) return { browser: 'chrome', progId, executablePath: chromeExe, edgeExe, chromeExe }
  if (edgeExe) return { browser: 'edge', progId, executablePath: edgeExe, edgeExe, chromeExe }
  return { browser: 'unavailable', progId, executablePath: null, edgeExe: null, chromeExe: null }
}

/**
 * Minimal promise-based CDP session over WebSocket (single target tab).
 */
export class CdpClient {
  constructor(wsUrl, { WebSocketImpl = WebSocket, timeoutMs = CDP_TIMEOUT_MS } = {}) {
    this.wsUrl = wsUrl
    this.WebSocketImpl = WebSocketImpl
    this.timeoutMs = timeoutMs
    this.ws = null
    this.seq = 0
    this.pending = new Map()
  }

  async connect() {
    if (this.ws && this.ws.readyState === 1) return
    await new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(this.wsUrl)
      const timer = setTimeout(() => {
        try { ws.close() } catch { /* ignore */ }
        reject(new Error('CDP WebSocket connection timed out.'))
      }, 5000)
      ws.once('open', () => {
        clearTimeout(timer)
        this.ws = ws
        resolve()
      })
      ws.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(String(data))
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)
            this.pending.delete(msg.id)
            clearTimeout(p.timer)
            if (msg.error) p.reject(new Error(msg.error.message || 'CDP command error.'))
            else p.resolve(msg.result ?? {})
          }
        } catch {
          /* ignore malformed event frame */
        }
      })
      ws.on('close', () => {
        for (const [, p] of this.pending) {
          clearTimeout(p.timer)
          p.reject(new Error('Browser CDP connection closed.'))
        }
        this.pending.clear()
        this.ws = null
      })
    })
  }

  send(method, params = {}, timeoutMs = this.timeoutMs) {
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('Browser CDP session is not connected.'))
    }
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP command timed out: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  onEvent(handler) {
    if (!this.ws || typeof handler !== 'function') return () => {}
    const listener = (data) => {
      try {
        const msg = JSON.parse(String(data))
        if (!msg.id && msg.method) handler(msg.method, msg.params ?? {})
      } catch {
        /* ignore malformed event */
      }
    }
    this.ws.on('message', listener)
    return () => {
      try { this.ws?.off?.('message', listener) } catch { /* ignore */ }
    }
  }

  async evaluate(expression, { userGesture = false, awaitPromise = true, timeoutMs = this.timeoutMs } = {}) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise,
        userGesture,
      },
      timeoutMs,
    )
    if (res?.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Page evaluation failed.'
      throw new Error(msg)
    }
    return res?.result?.value
  }

  close() {
    if (this.ws) {
      try { this.ws.close() } catch { /* ignore */ }
      this.ws = null
    }
  }
}

export class BrowserController {
  constructor({
    profileDir = DEFAULT_PROFILE_DIR,
    preferredPort = DEFAULT_CDP_PORT,
    probePorts = PROBE_PORTS,
    fetchJsonFn = fetchJson,
    spawnFn = spawn,
    detectBrowserFn = detectDefaultBrowser,
    activateWindowFn = activateBrowserWindow,
    probeAudioOutputFn = probeWindowsAudioOutput,
    setSessionVolumeFn = setBrowserAudioSessionVolume,
    closeTargetFn = null,
    createClientFn = (wsUrl) => new CdpClient(wsUrl),
  } = {}) {
    this.profileDir = profileDir
    this.preferredPort = preferredPort
    this.probePorts = probePorts
    this.fetchJsonFn = fetchJsonFn
    this.spawnFn = spawnFn
    this.detectBrowserFn = detectBrowserFn
    this.activateWindowFn = activateWindowFn
    this.probeAudioOutputFn = probeAudioOutputFn
    this.setSessionVolumeFn = setSessionVolumeFn
    this.closeTargetFn = closeTargetFn
    this.createClientFn = createClientFn
    this.activePort = null
    this.activeBrowser = null
    this.activePid = null
    this.activeHwnd = null
    this.activeTargetId = null
    this.managedTargetIds = new Set()
    this.mediaTargetContext = null
    this._mediaOpQueue = Promise.resolve()
  }

  _runSerialized(fn) {
    const next = this._mediaOpQueue.then(fn, fn)
    this._mediaOpQueue = next.catch(() => {})
    return next
  }

  _updateTargetContext(patch = {}) {
    const prev = this.mediaTargetContext ?? {}
    const nextVol = patch.lastKnownVolume !== undefined ? patch.lastKnownVolume : prev.lastKnownVolume ?? null
    const nextNonZero = patch.lastNonZeroVolume !== undefined
      ? (Number(patch.lastNonZeroVolume) > 0 ? Number(patch.lastNonZeroVolume) : prev.lastNonZeroVolume ?? null)
      : (Number(nextVol) > 0 ? Number(nextVol) : prev.lastNonZeroVolume ?? null)
    this.mediaTargetContext = Object.freeze({
      browserPid: patch.browserPid !== undefined ? patch.browserPid : (this.activePid ?? prev.browserPid ?? null),
      browserHwnd: patch.browserHwnd !== undefined ? patch.browserHwnd : (this.activeHwnd ?? prev.browserHwnd ?? null),
      targetId: patch.targetId !== undefined ? patch.targetId : (this.activeTargetId ?? prev.targetId ?? null),
      videoId: patch.videoId !== undefined ? patch.videoId : (prev.videoId ?? null),
      activeUrl: patch.activeUrl !== undefined ? patch.activeUrl : (prev.activeUrl ?? null),
      lastKnownVolume: nextVol !== null && Number.isFinite(Number(nextVol)) ? Number(nextVol) : null,
      lastNonZeroVolume: nextNonZero !== null && Number.isFinite(Number(nextNonZero)) ? Number(nextNonZero) : null,
      muted: patch.muted !== undefined ? Boolean(patch.muted) : (prev.muted ?? null),
      playbackState: patch.playbackState !== undefined ? patch.playbackState : (prev.playbackState ?? null),
      ownedByJarvis: patch.ownedByJarvis !== undefined ? Boolean(patch.ownedByJarvis) : (prev.ownedByJarvis ?? false),
      lastVerifiedAt: patch.lastVerifiedAt !== undefined ? patch.lastVerifiedAt : new Date().toISOString(),
    })
    return this.mediaTargetContext
  }

  async _activateWindow({ port = this.activePort, pid = this.activePid } = {}) {
    if (!this.activateWindowFn) return { ok: false, skipped: true }
    const res = await this.activateWindowFn({ pid, port })
    if (res?.pid) this.activePid = Number(res.pid)
    if (res?.hwnd) this.activeHwnd = Number(res.hwnd)
    return res
  }

  async _probeExistingCdp() {
    for (const port of this.probePorts) {
      const ver = await this.fetchJsonFn(`http://127.0.0.1:${port}/json/version`, 1200)
      if (ver?.webSocketDebuggerUrl) {
        this.activePort = port
        const bStr = String(ver.Browser ?? '').toLowerCase()
        this.activeBrowser = bStr.includes('edg') ? 'edge' : bStr.includes('chrome') ? 'chrome' : 'chromium'
        return { port, version: ver }
      }
    }
    return null
  }

  async getStatus() {
    const def = await this.detectBrowserFn()
    const cdp = await this._probeExistingCdp()
    if (!cdp) {
      return {
        available: false,
        status: 'unavailable',
        canLaunchManagedSession: Boolean(def?.executablePath),
        defaultBrowser: def.browser,
        browser: null,
        executablePath: def.executablePath,
        cdpUrl: null,
        pid: null,
        tabCount: 0,
        tabs: [],
      }
    }
    const targets = (await this.fetchJsonFn(`http://127.0.0.1:${cdp.port}/json/list`, 1500)) ?? []
    const pages = targets.filter((t) => t.type === 'page')
    return {
      available: true,
      status: 'connected',
      defaultBrowser: def.browser,
      browser: this.activeBrowser,
      browserVersion: cdp.version.Browser ?? null,
      executablePath: def.executablePath,
      cdpUrl: `http://127.0.0.1:${cdp.port}`,
      pid: this.activePid,
      tabCount: pages.length,
      tabs: pages.map((t) => ({ id: t.id, title: t.title, url: t.url })),
    }
  }

  async ensureBrowser({ preferBrowser = null, signal } = {}) {
    const existing = await this._probeExistingCdp()
    if (existing) {
      return {
        ok: true,
        reused: true,
        port: existing.port,
        browser: this.activeBrowser,
        pid: this.activePid,
      }
    }

    const def = await this.detectBrowserFn()
    let exePath = def.executablePath
    let browserName = def.browser
    if (preferBrowser === 'chrome') {
      if (!def.chromeExe) {
        return {
          ok: false,
          status: 'unavailable',
          code: 'preferred_browser_not_found',
          error: "Google Chrome topilmadi — tanlovingiz bo‘yicha Microsoft Edge’ga jim o‘tilmadi.",
        }
      }
      exePath = def.chromeExe
      browserName = 'chrome'
    } else if (preferBrowser === 'edge') {
      if (!def.edgeExe) {
        return {
          ok: false,
          status: 'unavailable',
          code: 'preferred_browser_not_found',
          error: "Microsoft Edge topilmadi — tanlovingiz bo‘yicha Google Chrome’ga jim o‘tilmadi.",
        }
      }
      exePath = def.edgeExe
      browserName = 'edge'
    }
    if (!exePath) {
      return {
        ok: false,
        status: 'unavailable',
        code: 'browser_not_found',
        error: 'C: diskda boshqariladigan Chrome yoki Edge brauzeri topilmadi.',
      }
    }

    mkdirSync(this.profileDir, { recursive: true })
    const port = this.preferredPort
    const args = buildManagedBrowserLaunchArgs({ port, profileDir: this.profileDir })
    const proc = this.spawnFn(exePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    })
    this.activePid = proc?.pid ?? null
    try { proc?.unref?.() } catch { /* ignore */ }

    const deadline = Date.now() + 12_000
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        return { ok: false, status: 'cancelled', code: 'cancelled', error: 'Brauzer ochish bekor qilindi.' }
      }
      const ver = await this.fetchJsonFn(`http://127.0.0.1:${port}/json/version`, 1200)
      if (ver?.webSocketDebuggerUrl) {
        this.activePort = port
        this.activeBrowser = browserName
        return {
          ok: true,
          reused: false,
          port,
          browser: browserName,
          executablePath: exePath,
          pid: this.activePid,
        }
      }
      await sleep(300)
    }

    return {
      ok: false,
      status: 'unavailable',
      code: 'cdp_connect_failed',
      error: `${browserName} CDP interfeysi (${port}) ga ulanib bo‘lmadi.`,
    }
  }

  async _getOrCreatePageTarget(port, matchUrlRe = null) {
    const targets = (await this.fetchJsonFn(`http://127.0.0.1:${port}/json/list`, 2000)) ?? []
    const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (matchUrlRe) {
      const hit = pages.find((t) => matchUrlRe.test(String(t.url ?? '')))
      if (hit) return hit
    }
    if (this.activeTargetId) {
      const same = pages.find((t) => t.id === this.activeTargetId)
      if (same) return same
    }
    const blank = pages.find((t) => /^about:blank/i.test(String(t.url ?? '')))
    if (blank) return blank
    // Create a fresh tab safely via CDP HTTP PUT endpoint.
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })
      if (res.ok) {
        const created = await res.json()
        if (created?.webSocketDebuggerUrl) return created
      }
    } catch {
      /* fallback to first page */
    }
    return pages[0] ?? null
  }

  async _findExistingPageTarget(port, matchUrlRe = null, preferredTargetId = null) {
    const targets = (await this.fetchJsonFn(`http://127.0.0.1:${port}/json/list`, 2000)) ?? []
    const pages = targets.filter((t) => t.type === 'page')
    const urlOk = (t) => !matchUrlRe || matchUrlRe.test(String(t.url ?? ''))
    // STRICT target binding: if caller supplied an explicit targetId and it disappeared,
    // return null (NO_ACTIVE_MEDIA_TARGET) instead of hijacking an unrelated YouTube tab!
    if (preferredTargetId) {
      return pages.find((t) => t.id === preferredTargetId && urlOk(t)) ?? null
    }
    if (this.activeTargetId) {
      const active = pages.find((t) => t.id === this.activeTargetId && urlOk(t))
      if (active) return active
    }
    if (this.managedTargetIds.size > 0) {
      const managedWatch = pages.find((t) => this.managedTargetIds.has(t.id) && /\/watch\?/i.test(String(t.url ?? '')) && urlOk(t))
      if (managedWatch) return managedWatch
      const managedAny = pages.find((t) => this.managedTargetIds.has(t.id) && urlOk(t))
      if (managedAny) return managedAny
      return null
    }
    if (matchUrlRe) {
      return pages.find((t) => urlOk(t)) ?? null
    }
    return null
  }

  async _closeTargetHttp(port, targetId) {
    if (this.closeTargetFn) {
      return await this.closeTargetFn({ port, targetId })
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(targetId)}`, {
        method: 'GET',
        signal: controller.signal,
      })
      return { ok: res.ok, status: res.status }
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err).slice(0, 120) }
    } finally {
      clearTimeout(timer)
    }
  }

  async _withPageClient(port, target, fn) {
    const client = this.createClientFn(target.webSocketDebuggerUrl)
    await client.connect()
    try {
      await client.send('Page.enable').catch(() => {})
      await client.send('Runtime.enable').catch(() => {})
      return await fn(client)
    } finally {
      client.close()
    }
  }

  async openUrl(url, { signal } = {}) {
    const vetted = vetTarget(url)
    const ensured = await this.ensureBrowser({ signal })
    if (!ensured.ok) {
      return {
        ok: false,
        opened: false,
        launched: false,
        state: 'failed',
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        status: 'unavailable',
        code: ensured.code,
        error: ensured.error,
        url: vetted.href,
      }
    }

    const isYt = /(?:^|\.)youtube\.com$/i.test(vetted.hostname)
    const target = await this._getOrCreatePageTarget(ensured.port, isYt ? /youtube\.com/i : null)
    if (!target) {
      return {
        ok: false,
        opened: false,
        state: 'failed',
        verified: false,
        code: 'no_browser_tab',
        error: 'Brauzerda boshqariladigan tab topilmadi.',
        url: vetted.href,
      }
    }
    this.activeTargetId = target.id
    this.managedTargetIds.add(target.id)

    return await this._withPageClient(ensured.port, target, async (client) => {
      await client.send('Page.bringToFront').catch(() => {})
      await client.send('Page.navigate', { url: vetted.href })
      const deadline = Date.now() + 12_000
      let info = null
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          return { ok: false, state: 'cancelled', verified: false, code: 'cancelled', error: 'Bekor qilindi.' }
        }
        info = await client
          .evaluate(`({ href: location.href, title: document.title, ready: document.readyState })`)
          .catch(() => null)
        if (info?.href && !/^about:blank/i.test(info.href) && info.ready !== 'loading') break
        await sleep(300)
      }
      const verified = Boolean(info?.href && !/^about:blank/i.test(info.href))
      return {
        ok: verified,
        opened: verified,
        launched: true,
        state: verified ? 'verified' : 'started',
        mediaState: verified ? MEDIA_STATES.APP_OPENED : MEDIA_STATES.FAILED,
        verified,
        browser: ensured.browser,
        targetId: target.id,
        pid: ensured.pid,
        tabId: target.id,
        url: info?.href ?? vetted.href,
        title: info?.title ?? '',
      }
    })
  }

  async _readVideoState(client) {
    return await client.evaluate(`(() => {
      const moviePlayer = document.querySelector('#movie_player');
      const ytdPlayer = document.querySelector('ytd-player');
      const playerDiv = document.querySelector('#player');
      const allVideos = Array.from(document.querySelectorAll('video'));
      const mainVideo =
        document.querySelector('#movie_player video.html5-main-video') ||
        document.querySelector('video.html5-main-video') ||
        allVideos.sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return (rb.width * rb.height) - (ra.width * ra.height);
        })[0] ||
        null;

      let videoId = null;
      try {
        const u = new URL(location.href);
        videoId = u.pathname === '/watch' ? u.searchParams.get('v') : null;
      } catch {}

      const rectOf = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) };
      };
      const vRect = rectOf(mainVideo);
      const mpRect = rectOf(moviePlayer);
      const playBtn = document.querySelector('.ytp-play-button');
      const largePlayBtn = document.querySelector('.ytp-large-play-button');
      const cuedOverlay = document.querySelector('.ytp-cued-thumbnail-overlay');
      const enforcement = document.querySelector('ytd-enforcement-message-view-model');
      const consent = document.querySelector('ytd-consent-bump-v2-lightbox');
      const modalDialog = document.querySelector('tp-yt-paper-dialog[aria-modal="true"]');
      const overlayBlocker = enforcement
        ? 'signin_or_bot_check'
        : consent
          ? 'consent'
          : modalDialog && rectOf(modalDialog)?.h > 0
            ? 'modal_dialog'
            : null;
      const adShowing = Boolean(moviePlayer && moviePlayer.classList.contains('ad-showing'));
      const unstarted = Boolean(moviePlayer && moviePlayer.classList.contains('unstarted-mode'));
      let playerStateApi = null;
      let playerErrorCode = null;
      let playerVideoDataId = null;
      try {
        if (moviePlayer && typeof moviePlayer.getPlayerState === 'function') {
          playerStateApi = Number(moviePlayer.getPlayerState());
        }
      } catch {}
      try {
        if (moviePlayer && typeof moviePlayer.getPlayerErrorCode === 'function') {
          playerErrorCode = moviePlayer.getPlayerErrorCode();
        }
      } catch {}
      try {
        if (moviePlayer && typeof moviePlayer.getVideoData === 'function') {
          playerVideoDataId = moviePlayer.getVideoData()?.video_id || null;
        }
      } catch {}
      let playability = null;
      try {
        const pr = window.ytInitialPlayerResponse?.playabilityStatus;
        if (pr) playability = { status: String(pr.status || ''), reason: pr.reason ? String(pr.reason).slice(0, 120) : null };
      } catch {}
      const playerDomReady = Boolean(moviePlayer || ytdPlayer || playerDiv || mainVideo);
      const playerInteractable = Boolean(
        (vRect && vRect.w > 40 && vRect.h > 40) ||
        (mpRect && mpRect.w > 40 && mpRect.h > 40) ||
        (largePlayBtn && rectOf(largePlayBtn)?.w > 0) ||
        (playBtn && rectOf(playBtn)?.w > 0)
      );

      if (!mainVideo) {
        return {
          hasVideo: false,
          videoConnected: false,
          hasMoviePlayer: Boolean(moviePlayer),
          hasYtdPlayer: Boolean(ytdPlayer),
          hasPlayerDiv: Boolean(playerDiv),
          playerDomReady,
          playerInteractable,
          videoCount: allVideos.length,
          overlayBlocker,
          adShowing,
          unstarted,
          playerStateApi,
          playerErrorCode,
          playerVideoDataId,
          playability,
          docReadyState: document.readyState,
          visibilityState: document.visibilityState,
          hasFocus: Boolean(document.hasFocus && document.hasFocus()),
          href: location.href,
          videoId,
          title: document.title,
        };
      }
      const rawSrc = mainVideo.currentSrc || mainVideo.src || '';
      const videoSrcKind = rawSrc
        ? (rawSrc.startsWith('blob:') ? 'blob_mse' : rawSrc.startsWith('https:') ? 'https_direct' : 'other')
        : 'empty';
      let playerMutedApi = null;
      let playerVolumeApi = null;
      try {
        if (moviePlayer && typeof moviePlayer.isMuted === 'function') playerMutedApi = Boolean(moviePlayer.isMuted());
      } catch {}
      try {
        if (moviePlayer && typeof moviePlayer.getVolume === 'function') playerVolumeApi = Number(moviePlayer.getVolume());
      } catch {}
      const audioTrackCount = mainVideo.audioTracks && typeof mainVideo.audioTracks.length === 'number' ? mainVideo.audioTracks.length : null;
      let audioTracksEnabled = null;
      try {
        if (audioTrackCount && audioTrackCount > 0) {
          audioTracksEnabled = false;
          for (let ti = 0; ti < audioTrackCount; ti++) {
            if (mainVideo.audioTracks[ti] && mainVideo.audioTracks[ti].enabled) audioTracksEnabled = true;
          }
        }
      } catch {}
      const hasUserActivation = Boolean(navigator.userActivation && navigator.userActivation.hasBeenActive);
      return {
        hasVideo: true,
        videoConnected: Boolean(mainVideo.isConnected),
        hasMoviePlayer: Boolean(moviePlayer),
        hasYtdPlayer: Boolean(ytdPlayer),
        hasPlayerDiv: Boolean(playerDiv),
        playerDomReady,
        playerInteractable,
        videoCount: allVideos.length,
        videoClass: String(mainVideo.className || ''),
        videoSrcPresent: Boolean(rawSrc),
        videoSrcKind,
        videoRect: vRect,
        moviePlayerRect: mpRect,
        hasPlayBtn: Boolean(playBtn),
        hasLargePlayBtn: Boolean(largePlayBtn),
        hasCuedOverlay: Boolean(cuedOverlay && rectOf(cuedOverlay)?.w > 0),
        overlayBlocker,
        adShowing,
        unstarted,
        playerStateApi,
        playerErrorCode,
        playerVideoDataId,
        playerMutedApi,
        playerVolumeApi,
        audioTrackCount,
        audioTracksEnabled,
        hasUserActivation,
        playability,
        docReadyState: document.readyState,
        visibilityState: document.visibilityState,
        hasFocus: Boolean(document.hasFocus && document.hasFocus()),
        href: location.href,
        videoId,
        title: document.title,
        paused: Boolean(mainVideo.paused),
        ended: Boolean(mainVideo.ended),
        muted: Boolean(mainVideo.muted),
        volume: Number(mainVideo.volume),
        currentTime: Number(mainVideo.currentTime),
        duration: Number.isFinite(mainVideo.duration) ? Number(mainVideo.duration) : null,
        readyState: Number(mainVideo.readyState),
        networkState: Number(mainVideo.networkState),
        error: mainVideo.error ? { code: Number(mainVideo.error.code), message: String(mainVideo.error.message || '') } : null,
      };
    })()`)
  }

  async _attemptPlayAndVerify(client, { expectedVideoId = null, verifyMs = 1800, bufferWaitMs = 10_000, mediaNet = null, signal } = {}) {
    // Activate BOTH CDP tab AND real Windows OS browser window (fixes background/occluded Edge deferral!).
    await client.send('Page.bringToFront').catch(() => {})
    const winActivation = await this._activateWindow({ port: this.activePort, pid: this.activePid }).catch(() => ({ ok: false, activationResult: 'error' }))

    // 1. Check current state, matching video ID & blockers BEFORE requesting Play.
    let s1 = await this._readVideoState(client)
    if (s1?.overlayBlocker === 'signin_or_bot_check' || s1?.playability?.status === 'LOGIN_REQUIRED') {
      return {
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        playing: false,
        code: 'auth_or_captcha_required',
        reason: 'YouTube autentifikatsiya yoki CAPTCHA tekshiruvini talab qilmoqda.',
        diagnostics: s1,
      }
    }
    if (expectedVideoId && s1?.videoId && s1.videoId !== expectedVideoId) {
      return {
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        playing: false,
        code: 'wrong_video_target',
        reason: `Kutilgan video (${expectedVideoId}) o‘rniga boshqa video (${s1.videoId}) ochiq.`,
        diagnostics: s1,
      }
    }
    if (s1?.error) {
      return {
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        playing: false,
        code: 'video_error',
        reason: `Video xatosi (code ${s1.error.code}): ${s1.error.message || 'media error'}`,
        diagnostics: s1,
      }
    }
    if (!s1?.hasVideo) {
      return {
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        playing: false,
        code: 'video_element_missing',
        reason: 'Watch sahifasida asosiy <video> elementi topilmadi.',
        diagnostics: s1,
      }
    }

    // 2. Ensure unmuted & audible volume > 0 on BOTH <video> and YouTube moviePlayer API.
    await client.evaluate(
      `(() => {
        const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video.html5-main-video') || document.querySelector('video');
        if (!v) return false;
        if (v.muted) v.muted = false;
        if (v.volume <= 0) v.volume = 0.8;
        const mp = document.querySelector('#movie_player');
        try {
          if (mp && typeof mp.isMuted === 'function' && mp.isMuted() && typeof mp.unMute === 'function') mp.unMute();
          if (mp && typeof mp.getVolume === 'function' && mp.getVolume() <= 0 && typeof mp.setVolume === 'function') mp.setVolume(80);
        } catch {}
        return true;
      })()`,
      { userGesture: true },
    )

    // 3. Request Play via native video.play() Promise FIRST and record exact resolve/reject outcome!
    let playPromiseResult = 'already_playing'
    let cdpClickPerformed = false
    let cdpClickTarget = null
    if (s1.paused) {
      playPromiseResult = await client
        .evaluate(
          `(() => {
            const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video.html5-main-video') || document.querySelector('video');
            if (!v || !v.isConnected) return 'no_video';
            return Promise.resolve(v.play())
              .then(() => 'resolved')
              .catch((e) => 'rejected:' + (e && e.name ? e.name : 'Error') + ':' + (e && e.message ? String(e.message).slice(0, 120) : String(e)));
          })()`,
          { userGesture: true, awaitPromise: true },
        )
        .catch((err) => `rejected:EvalError:${String(err?.message || err).slice(0, 120)}`)
      await sleep(450)
      s1 = await this._readVideoState(client)
    }

    // 4. If still paused (autoplay policy / NotAllowedError), send ONE real CDP mouse click on visible Play button (NEVER JS .click()!).
    if (s1?.hasVideo && s1.paused && !s1.error) {
      const box = await client.evaluate(`(() => {
        const candidates = [
          document.querySelector('.ytp-large-play-button'),
          document.querySelector('.ytp-cued-thumbnail-overlay'),
          document.querySelector('.ytp-play-button'),
          document.querySelector('#movie_player video.html5-main-video'),
        ].filter(Boolean);
        for (const el of candidates) {
          if (el.classList && el.classList.contains('ytp-play-button')) {
            const lbl = String(el.getAttribute('title') || el.getAttribute('aria-label') || '');
            if (/pause|пауза|to.xtat/i.test(lbl)) continue;
          }
          const r = el.getBoundingClientRect();
          if (r.width > 8 && r.height > 8) {
            const cx = Math.round(r.left + r.width / 2);
            const cy = Math.round(r.top + r.height / 2);
            const hit = document.elementFromPoint(cx, cy);
            return { x: cx, y: cy, target: String(el.className || el.tagName).slice(0, 80), hitTag: hit ? hit.tagName : null };
          }
        }
        return null;
      })()`)
      if (box) {
        cdpClickTarget = { x: box.x, y: box.y, target: box.target, hitTag: box.hitTag }
        await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
        await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
        cdpClickPerformed = true
        await sleep(550)
      }
      s1 = await this._readVideoState(client)
    }

    // 5. Wait boundedly for real MSE media stream & buffering (readyState 0/1 -> 2+ and currentSrc populated).
    const bufDeadline = Date.now() + bufferWaitMs
    while (s1?.hasVideo && !s1.error && !s1.paused && s1.readyState < 2 && Date.now() < bufDeadline) {
      if (signal?.aborted) {
        return { mediaState: MEDIA_STATES.CANCELLED, verified: false, playing: false, code: 'cancelled', reason: 'Bekor qilindi.' }
      }
      await sleep(400)
      s1 = await this._readVideoState(client)
    }

    const t1 = Number(s1?.currentTime || 0)
    const waitStart = Date.now()
    while (Date.now() - waitStart < verifyMs) {
      if (signal?.aborted) {
        return { mediaState: MEDIA_STATES.CANCELLED, verified: false, playing: false, code: 'cancelled', reason: 'Bekor qilindi.' }
      }
      await sleep(350)
    }
    const s2 = await this._readVideoState(client)
    const t2 = Number(s2?.currentTime || 0)

    const isWatchPage = /\/watch\?/.test(String(s2?.href ?? ''))
    const videoIdMatches = !expectedVideoId || s2?.videoId === expectedVideoId
    const hasReadyState = Number(s2?.readyState ?? 0) >= 2
    const isConnected = s2?.videoConnected !== false
    const isPlaying = Boolean(s2?.hasVideo && isConnected && !s2?.paused && !s2?.ended)
    const audible = !s2?.muted && Number(s2?.volume ?? 0) > 0
    const timeAdvanced = t2 > t1 + 0.05
    const noError = !s2?.error

    const failedChecks = []
    if (!s2?.hasVideo) failedChecks.push('hasVideo')
    if (!isConnected) failedChecks.push('videoDisconnected')
    if (!isWatchPage) failedChecks.push('isWatchPage')
    if (!videoIdMatches) failedChecks.push('videoIdMatches')
    if (!hasReadyState) failedChecks.push(`readyState=${s2?.readyState ?? 0}<2`)
    if (!isPlaying) failedChecks.push('paused')
    if (!audible) failedChecks.push(`audible(muted=${Boolean(s2?.muted)},vol=${s2?.volume ?? 0})`)
    if (!timeAdvanced) failedChecks.push(`currentTimeNotAdvancing(${t1.toFixed(2)}->${t2.toFixed(2)})`)
    if (!noError) failedChecks.push(`videoError(${s2?.error?.code})`)

    if (failedChecks.length === 0) {
      const audioProbe = this.probeAudioOutputFn
        ? await this.probeAudioOutputFn({ browser: this.activeBrowser, pid: this.activePid }).catch(() => ({
            ok: false,
            audioSessionActive: false,
            audioSignalDetected: false,
            physicalOutputVerified: false,
            code: 'probe_exception',
            defaultEndpoint: null,
            browserSession: null,
          }))
        : { ok: false, audioSessionActive: false, audioSignalDetected: false, physicalOutputVerified: false, defaultEndpoint: null, browserSession: null }
      const browserAudioEnabled = Boolean(!s2.muted && Number(s2.volume ?? 0) > 0 && s2.playerMutedApi !== true)
      const endpointAudible = Boolean(audioProbe?.defaultEndpoint && !audioProbe.defaultEndpoint.muted && Number(audioProbe.defaultEndpoint.masterVolume ?? 0) > 0)
      const sessionAudible = Boolean(audioProbe?.browserSession?.found && !audioProbe.browserSession.muted && Number(audioProbe.browserSession.volume ?? 0) > 0)
      // NEVER return AUDIO_OUTPUT_VERIFIED without active browser audio session + detected digital peak signal!
      const audioOutputVerified = Boolean(
        browserAudioEnabled &&
        endpointAudible &&
        sessionAudible &&
        audioProbe?.audioSessionActive &&
        audioProbe?.audioSignalDetected,
      )
      const audioOutputState = audioOutputVerified
        ? AUDIO_STATES.AUDIO_OUTPUT_VERIFIED
        : AUDIO_STATES.AUDIO_OUTPUT_UNVERIFIED
      return {
        mediaState: MEDIA_STATES.PLAYBACK_VERIFIED,
        audioOutputState,
        audioVerification: {
          videoPlaying: true,
          browserAudioEnabled,
          audioSessionActive: Boolean(audioProbe?.audioSessionActive),
          audioSessionVolume: audioProbe?.audioSessionVolume ?? (audioProbe?.browserSession?.found ? Number(audioProbe.browserSession.volume ?? 0) : null),
          audioSignalDetected: Boolean(audioProbe?.audioSignalDetected),
          audioOutputVerified,
          physicalOutputVerified: false,
          defaultEndpoint: audioProbe?.defaultEndpoint ?? null,
          browserSession: audioProbe?.browserSession ?? null,
          playerMutedApi: s2.playerMutedApi ?? null,
          playerVolumeApi: s2.playerVolumeApi ?? null,
          audioTrackCount: s2.audioTrackCount ?? null,
          audioTracksEnabled: s2.audioTracksEnabled ?? null,
          checkedAt: audioProbe?.checkedAt ?? new Date().toISOString(),
        },
        verified: true,
        playing: true,
        playPromiseResult,
        cdpClickPerformed,
        cdpClickTarget,
        t1,
        t2,
        deltaSec: Number((t2 - t1).toFixed(2)),
        readyState: s2.readyState,
        networkState: s2.networkState,
        videoSrcKind: s2.videoSrcKind ?? null,
        muted: false,
        volume: s2.volume,
        videoId: s2.videoId,
        url: s2.href,
        title: s2.title,
        windowActivation: winActivation,
        mediaNetwork: mediaNet ? mediaNet.summary() : null,
      }
    }

    // Honest state classification: NEVER report `FAILED (PLAYING)` when readyState=0 or currentTime is stuck at 0!
    const isBlocked = Boolean(s2?.paused && (/rejected:NotAllowedError/i.test(playPromiseResult) || s2?.overlayBlocker != null))
    const genuinelyPlaying = Boolean(isPlaying && hasReadyState && timeAdvanced)
    const nextMediaState = isBlocked
      ? MEDIA_STATES.PLAY_BLOCKED
      : !hasReadyState
        ? MEDIA_STATES.PLAYER_WAITING
        : genuinelyPlaying
          ? MEDIA_STATES.PLAYING
          : MEDIA_STATES.PLAYER_READY
    const netSummary = mediaNet ? mediaNet.summary() : null
    const netNote = netSummary
      ? `, mediaReq=${netSummary.requests}, mediaRes200=${netSummary.responses200}, mediaFail=${netSummary.failures}`
      : ''
    return {
      mediaState: nextMediaState,
      verified: false,
      playing: genuinelyPlaying,
      playPromiseResult,
      cdpClickPerformed,
      cdpClickTarget,
      failedChecks,
      t1,
      t2,
      deltaSec: Number((t2 - t1).toFixed(2)),
      readyState: Number(s2?.readyState ?? 0),
      networkState: Number(s2?.networkState ?? 0),
      videoSrcKind: s2?.videoSrcKind ?? null,
      visibilityState: s2?.visibilityState ?? null,
      playerStateApi: s2?.playerStateApi ?? null,
      playerErrorCode: s2?.playerErrorCode ?? null,
      windowActivation: winActivation,
      mediaNetwork: netSummary,
      muted: Boolean(s2?.muted),
      volume: Number(s2?.volume ?? 0),
      videoId: s2?.videoId ?? null,
      url: s2?.href ?? '',
      title: s2?.title ?? '',
      code: isBlocked ? 'play_blocked' : !noError ? 'video_error' : !hasReadyState ? 'media_stream_not_loaded' : 'playback_not_verified',
      reason: isBlocked
        ? `Play bloklandi (${playPromiseResult}${s2?.overlayBlocker ? `, overlay=${s2.overlayBlocker}` : ''}${netNote}).`
        : !noError
          ? `Video xatosi (code ${s2.error.code}).`
          : `Ijro tasdiqlanmadi: ${failedChecks.join(', ')}${netNote}`,
    }
  }

  async youtubeSearchAndPlay({ query, pickIndex = 0, play = true, verifyMs = 1800, signal } = {}) {
    const cleanQuery = String(query ?? '').trim()
    if (!cleanQuery) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        code: 'missing_query',
        error: 'Qidirish uchun musiqa yoki video nomi ko‘rsatilmadi.',
      }
    }

    const lifecycle = [MEDIA_STATES.PENDING]
    const ensured = await this.ensureBrowser({ signal })
    if (!ensured.ok) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        lifecycle,
        verified: false,
        status: 'unavailable',
        code: ensured.code,
        error: ensured.error,
      }
    }
    lifecycle.push(MEDIA_STATES.APP_OPENED)

    const target = await this._getOrCreatePageTarget(ensured.port, /youtube\.com/i)
    if (!target) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        lifecycle,
        verified: false,
        code: 'no_browser_tab',
        error: 'Brauzerda boshqariladigan tab topilmadi.',
      }
    }
    this.activeTargetId = target.id
    this.managedTargetIds.add(target.id)

    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}`
    return await this._withPageClient(ensured.port, target, async (client) => {
      await client.send('Page.bringToFront').catch(() => {})
      lifecycle.push(MEDIA_STATES.SEARCHING)
      await client.send('Page.navigate', { url: searchUrl })

      // Wait for real search result video items in DOM.
      const deadline = Date.now() + 14_000
      let results = []
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          return { ok: false, mediaState: MEDIA_STATES.CANCELLED, lifecycle, verified: false, code: 'cancelled', error: 'Bekor qilindi.' }
        }
        results =
          (await client
            .evaluate(`(() => {
              const items = Array.from(document.querySelectorAll('ytd-video-renderer a#video-title'));
              return items
                .map((a) => {
                  const href = a.getAttribute('href') || '';
                  if (!href.startsWith('/watch?v=')) return null;
                  const title = (a.textContent || a.getAttribute('title') || '').trim();
                  if (!title) return null;
                  return { title, url: 'https://www.youtube.com' + href.split('&')[0] };
                })
                .filter(Boolean)
                .slice(0, 8);
            })()`)
            .catch(() => [])) || []
        if (results.length > 0) break
        await sleep(450)
      }

      if (!results.length) {
        return {
          ok: false,
          mediaState: MEDIA_STATES.FAILED,
          lifecycle,
          verified: false,
          browser: ensured.browser,
          query: cleanQuery,
          code: 'no_youtube_results',
          error: `YouTube qidiruvida "${cleanQuery}" bo‘yicha video natija topilmadi.`,
        }
      }

      const idx = Math.max(0, Math.min(results.length - 1, Number(pickIndex) || 0))
      const chosen = results[idx]
      lifecycle.push(MEDIA_STATES.RESULT_SELECTED)

      // Navigate directly to the real watch page (NEVER treat search results page as playback!).
      const expectedVideoId = extractYoutubeVideoId(chosen.url)
      lifecycle.push(MEDIA_STATES.PLAYER_WAITING)
      await client.send('Page.navigate', { url: chosen.url })
      const watchDeadline = Date.now() + 16_000
      let watchReady = false
      let lastWatchDiag = null
      while (Date.now() < watchDeadline) {
        if (signal?.aborted) {
          return { ok: false, mediaState: MEDIA_STATES.CANCELLED, lifecycle, verified: false, code: 'cancelled', error: 'Bekor qilindi.' }
        }
        const st = await this._readVideoState(client).catch(() => null)
        lastWatchDiag = st
        if (st?.overlayBlocker === 'signin_or_bot_check') {
          return {
            ok: false,
            mediaState: MEDIA_STATES.FAILED,
            lifecycle,
            verified: false,
            browser: ensured.browser,
            query: cleanQuery,
            selectedTitle: chosen.title,
            selectedUrl: chosen.url,
            code: 'auth_or_captcha_required',
            diagnostics: st,
            error: 'YouTube autentifikatsiya yoki CAPTCHA tekshiruvini talab qilmoqda.',
          }
        }
        if (st?.error) {
          return {
            ok: false,
            mediaState: MEDIA_STATES.FAILED,
            lifecycle,
            verified: false,
            browser: ensured.browser,
            query: cleanQuery,
            selectedTitle: chosen.title,
            selectedUrl: chosen.url,
            code: 'video_error',
            diagnostics: st,
            error: `Video xatosi (code ${st.error.code}): ${st.error.message || 'media error'}`,
          }
        }
        const urlOk = expectedVideoId ? st?.videoId === expectedVideoId : /\/watch\?/.test(String(st?.href ?? ''))
        // Accept player as READY when matching watch page has the main player DOM + video/interactable controls
        // — even when readyState is still 0 (YouTube cued poster state before Play kicks MSE buffering!).
        if (urlOk && ((st?.hasVideo && (st.readyState >= 1 || st.playerInteractable)) || (st?.hasMoviePlayer && st.playerInteractable))) {
          watchReady = true
          break
        }
        await sleep(400)
      }

      if (!watchReady) {
        return {
          ok: false,
          mediaState: MEDIA_STATES.FAILED,
          lifecycle,
          verified: false,
          browser: ensured.browser,
          query: cleanQuery,
          selectedTitle: chosen.title,
          selectedUrl: chosen.url,
          expectedVideoId,
          results,
          code: 'player_not_ready',
          diagnostics: lastWatchDiag,
          error: `"${chosen.title}" watch sahifasida video player tayyor bo‘lmadi (videoId=${lastWatchDiag?.videoId ?? 'yo‘q'}, hasVideo=${Boolean(lastWatchDiag?.hasVideo)}, hasMoviePlayer=${Boolean(lastWatchDiag?.hasMoviePlayer)}, readyState=${lastWatchDiag?.readyState ?? 'n/a'}).`,
        }
      }
      lifecycle.push(MEDIA_STATES.PLAYER_READY)
      lifecycle.push(MEDIA_STATES.PLAYER_OPENED)

      if (!play) {
        return {
          ok: true,
          mediaState: MEDIA_STATES.PLAYER_READY,
          lifecycle,
          verified: false,
          state: 'completed',
          browser: ensured.browser,
          query: cleanQuery,
          selectedTitle: chosen.title,
          selectedUrl: chosen.url,
          expectedVideoId,
          results,
        }
      }

      // Attach sanitized googlevideo.com media network tracker (NO query strings, NO cookies, NO tokens!).
      await client.send('Network.enable').catch(() => {})
      const reqHosts = new Map()
      let mediaRequests = 0
      let mediaResponses200 = 0
      let mediaFailures = 0
      const recentMediaEvents = []
      const detachNet = client.onEvent ? client.onEvent((method, params) => {
        if (method === 'Network.requestWillBeSent') {
          let host = ''
          try { host = new URL(String(params?.request?.url || '')).hostname } catch {}
          if (host) reqHosts.set(params.requestId, host)
          if (/googlevideo/i.test(host)) {
            mediaRequests += 1
            if (recentMediaEvents.length < 12) recentMediaEvents.push({ ev: 'req', host, type: params.type })
          }
        } else if (method === 'Network.responseReceived') {
          let host = ''
          try { host = new URL(String(params?.response?.url || '')).hostname } catch {}
          if (/googlevideo/i.test(host)) {
            const st = Number(params?.response?.status || 0)
            if (st >= 200 && st < 300) mediaResponses200 += 1
            if (recentMediaEvents.length < 12) recentMediaEvents.push({ ev: 'res', host, type: params.type, status: st })
          }
        } else if (method === 'Network.loadingFailed') {
          const host = reqHosts.get(params.requestId) || ''
          if (/googlevideo/i.test(host)) {
            mediaFailures += 1
            if (recentMediaEvents.length < 12) {
              recentMediaEvents.push({ ev: 'fail', host, errorText: params.errorText || null, blockedReason: params.blockedReason || null, canceled: Boolean(params.canceled) })
            }
          }
        }
      }) : () => {}
      const mediaNet = {
        summary: () => ({ requests: mediaRequests, responses200: mediaResponses200, failures: mediaFailures, events: recentMediaEvents.slice(-8) }),
      }

      try {
        lifecycle.push(MEDIA_STATES.PLAY_REQUESTED)
        const playback = await this._attemptPlayAndVerify(client, { expectedVideoId, verifyMs, mediaNet, signal })
        if (playback.mediaState === MEDIA_STATES.PLAY_BLOCKED) lifecycle.push(MEDIA_STATES.PLAY_BLOCKED)
        if (playback.playing) lifecycle.push(MEDIA_STATES.PLAYING)
        if (playback.mediaState === MEDIA_STATES.PLAYBACK_VERIFIED) lifecycle.push(MEDIA_STATES.PLAYBACK_VERIFIED)

        return {
          ok: playback.verified,
          mediaState: playback.mediaState,
          ...(playback.audioOutputState ? { audioOutputState: playback.audioOutputState } : {}),
          ...(playback.audioVerification ? { audioVerification: playback.audioVerification } : {}),
          lifecycle,
          verified: playback.verified,
          state: playback.verified ? 'verified' : 'failed',
          browser: ensured.browser,
          pid: this.activePid ?? ensured.pid,
          hwnd: this.activeHwnd ?? null,
          targetId: target.id,
          windowActivation: playback.windowActivation ?? null,
          query: cleanQuery,
          selectedTitle: chosen.title,
          selectedUrl: playback.url || chosen.url,
          expectedVideoId,
          results,
          playPromiseResult: playback.playPromiseResult,
          cdpClickPerformed: Boolean(playback.cdpClickPerformed),
          cdpClickTarget: playback.cdpClickTarget ?? null,
          failedChecks: playback.failedChecks ?? [],
          readyState: playback.readyState ?? null,
          networkState: playback.networkState ?? null,
          videoSrcKind: playback.videoSrcKind ?? null,
          mediaNetwork: playback.mediaNetwork ?? mediaNet.summary(),
          muted: playback.muted,
          volume: playback.volume,
          currentTimeStart: playback.t1,
          currentTimeEnd: playback.t2,
          deltaSec: playback.deltaSec,
          ...(playback.code ? { code: playback.code } : {}),
          ...(playback.reason ? { error: playback.reason } : {}),
        }
      } finally {
        detachNet()
      }
    })
  }

  async _pauseVideoOnClient(client) {
    const s = await client.evaluate(`(() => {
      const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video');
      if (!v) return { hasVideo: false, paused: false };
      const mp = document.querySelector('#movie_player');
      const wasPaused = Boolean(v.paused);
      if (mp && typeof mp.pauseVideo === 'function') { try { mp.pauseVideo(); } catch {} }
      try { v.pause(); } catch {}
      let playerStateApi = null;
      try { if (mp && typeof mp.getPlayerState === 'function') playerStateApi = Number(mp.getPlayerState()); } catch {}
      return {
        hasVideo: true,
        wasPaused,
        paused: Boolean(v.paused),
        playerStateApi,
        currentTime: Number(v.currentTime ?? 0),
        title: document.title,
        href: location.href,
      };
    })()`)
    if (!s || !s.hasVideo) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        code: 'NO_ACTIVE_MEDIA_TARGET',
        error: 'YouTube oynasida video elementi topilmadi.',
      }
    }
    let finalState = s
    let timeStopped = true
    const needsRecheck = !finalState.paused || finalState.playerStateApi === 1 || !finalState.wasPaused
    if (needsRecheck) {
      const t1 = Number(finalState.currentTime ?? 0)
      await sleep(220)
      const recheck = await client.evaluate(`(() => {
        const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video');
        if (!v) return null;
        const mp = document.querySelector('#movie_player');
        if (!v.paused) {
          if (mp && typeof mp.pauseVideo === 'function') { try { mp.pauseVideo(); } catch {} }
          try { v.pause(); } catch {}
        }
        let playerStateApi = null;
        try { if (mp && typeof mp.getPlayerState === 'function') playerStateApi = Number(mp.getPlayerState()); } catch {}
        return { paused: Boolean(v.paused), playerStateApi, currentTime: Number(v.currentTime ?? 0), title: document.title, href: location.href };
      })()`).catch(() => null)
      if (recheck) {
        finalState = { ...finalState, ...recheck }
        timeStopped = Math.abs(Number(recheck.currentTime ?? 0) - t1) <= 0.05
      }
    }
    const playerPausedOk = finalState.playerStateApi === null || finalState.playerStateApi === undefined || finalState.playerStateApi !== 1
    const ok = Boolean(finalState.paused === true && playerPausedOk && timeStopped)
    if (ok) {
      this._updateTargetContext({
        videoId: extractYoutubeVideoId(finalState.href),
        activeUrl: finalState.href,
        playbackState: MEDIA_STATES.PAUSED_VERIFIED,
      })
    }
    return {
      ok,
      mediaState: ok ? MEDIA_STATES.PAUSED_VERIFIED : MEDIA_STATES.FAILED,
      verified: ok,
      state: ok ? 'verified' : 'failed',
      alreadyPaused: Boolean(finalState.wasPaused),
      paused: Boolean(finalState.paused),
      playerStateApi: finalState.playerStateApi ?? null,
      timeStopped,
      currentTime: Number(finalState.currentTime ?? 0),
      title: finalState.title ?? '',
      href: finalState.href ?? '',
      ...(ok ? {} : { code: 'pause_not_verified', error: 'Video ijrosi pauzaga tushganini tasdiqlab bo‘lmadi.' }),
    }
  }

  async mediaControl({ action, value = null, targetId = null, verifyMs = 1200, signal } = {}) {
    return this._runSerialized(() => this._mediaControlInner({ action, value, targetId, verifyMs, signal }))
  }

  async _mediaControlInner({ action, value = null, targetId = null, verifyMs = 1200, signal } = {}) {
    const act = String(action ?? '').toLowerCase()
    if (!act) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        code: 'missing_media_action',
        error: 'Aniq media amali ko‘rsatilmadi.',
      }
    }
    const existing = await this._probeExistingCdp()
    if (!existing) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        status: 'unavailable',
        code: 'browser_disconnected',
        error: 'Faol boshqariladigan brauzer sessiyasi topilmadi.',
      }
    }
    const matchRe = (act === 'pause' || act === 'stop') ? /youtube\.com/i : /youtube\.com\/watch/i
    const watchTarget = await this._findExistingPageTarget(existing.port, /youtube\.com\/watch/i, targetId)
    const target = watchTarget ?? (act === 'pause' || act === 'stop'
      ? await this._findExistingPageTarget(existing.port, matchRe, targetId)
      : null)
    if (!target || !target.webSocketDebuggerUrl) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        verified: false,
        code: 'NO_ACTIVE_MEDIA_TARGET',
        error: 'Faol boshqariladigan YouTube video tabi topilmadi.',
      }
    }
    this.activeTargetId = target.id

    return await this._withPageClient(existing.port, target, async (client) => {
      if (act === 'play' || act === 'resume') {
        await client.send('Page.bringToFront').catch(() => {})
      }
      if (act === 'state') {
        const s = await this._readVideoState(client)
        const isPlaying = Boolean(s?.hasVideo && !s.paused && !s.ended)
        return {
          ok: Boolean(s?.hasVideo),
          mediaState: isPlaying ? MEDIA_STATES.PLAYING_VERIFIED : s?.hasVideo ? MEDIA_STATES.PAUSED_VERIFIED : MEDIA_STATES.FAILED,
          verified: Boolean(s?.hasVideo),
          targetId: target.id,
          ...s,
        }
      }
      if (act === 'play' || act === 'resume') {
        const p = await this._attemptPlayAndVerify(client, { verifyMs, signal })
        if (p.verified) {
          this._updateTargetContext({
            targetId: target.id,
            videoId: extractYoutubeVideoId(p.url || target.url),
            activeUrl: p.url || target.url,
            playbackState: MEDIA_STATES.PLAYBACK_VERIFIED,
            ownedByJarvis: true,
          })
        }
        return { ok: p.verified, ...p, targetId: target.id, state: p.verified ? 'verified' : 'failed' }
      }
      if (act === 'pause' || act === 'stop') {
        const paused = await this._pauseVideoOnClient(client)
        return { ...paused, targetId: target.id }
      }
      if (act === 'mute') {
        const s = await client.evaluate(`(() => {
          const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video');
          if (!v) return null;
          const mp = document.querySelector('#movie_player');
          const hasMp = Boolean(mp && typeof mp.mute === 'function' && typeof mp.isMuted === 'function');
          const beforeVol = (mp && typeof mp.getVolume === 'function') ? Math.round(Number(mp.getVolume())) : Math.round(Number(v.volume) * 100);
          const alreadyMuted = hasMp ? Boolean(mp.isMuted()) : Boolean(v.muted);
          if (hasMp) { try { mp.mute(); } catch {} }
          v.muted = true;
          const playerMuted = hasMp ? Boolean(mp.isMuted()) : null;
          const videoMuted = Boolean(v.muted);
          const afterVol = (mp && typeof mp.getVolume === 'function') ? Math.round(Number(mp.getVolume())) : Math.round(Number(v.volume) * 100);
          return {
            hasPlayerApi: hasMp,
            alreadyMuted,
            playerMuted,
            videoMuted,
            muted: playerMuted !== null ? (playerMuted && videoMuted) : videoMuted,
            beforeVolume: beforeVol,
            actualVolume: afterVol,
            volume: Number((afterVol / 100).toFixed(2)),
            paused: Boolean(v.paused),
            title: document.title,
            href: location.href,
          };
        })()`)
        if (!s) {
          return { ok: false, mediaState: MEDIA_STATES.FAILED, verified: false, code: 'NO_ACTIVE_MEDIA_TARGET', error: 'YouTube video elementi topilmadi.' }
        }
        const ok = Boolean(s.videoMuted === true && (s.playerMuted === null || s.playerMuted === true))
        if (!ok) {
          return { ok: false, mediaState: MEDIA_STATES.FAILED, verified: false, code: 'mute_not_verified', targetId: target.id, ...s, error: 'YouTube ovozini o‘chirganini tasdiqlab bo‘lmadi.' }
        }
        const savedNonZero = Number(s.beforeVolume) > 0 ? Number(s.beforeVolume) : (this.mediaTargetContext?.lastNonZeroVolume ?? 80)
        this._updateTargetContext({
          targetId: target.id,
          videoId: extractYoutubeVideoId(s.href),
          activeUrl: s.href,
          lastKnownVolume: s.actualVolume,
          lastNonZeroVolume: savedNonZero,
          muted: true,
        })
        let sessionResult = null
        if (this.setSessionVolumeFn) {
          sessionResult = await this.setSessionVolumeFn({
            browser: this.activeBrowser,
            pid: this.activePid,
            volume: null,
            muted: true,
          }).catch(() => ({ ok: false, updated: 0, code: 'BROWSER_AUDIO_SESSION_NOT_FOUND' }))
        }
        return {
          ok: true,
          mediaState: MEDIA_STATES.MUTED_VERIFIED,
          verified: true,
          state: 'verified',
          targetId: target.id,
          lastNonZeroVolume: savedNonZero,
          playbackContinuing: !s.paused,
          ...(sessionResult ? { browserSession: sessionResult } : {}),
          ...s,
        }
      }
      if (act === 'unmute') {
        const candidateRestore = normalizeVolumePercent(value) ?? this.mediaTargetContext?.lastNonZeroVolume ?? 80
        const restorePct = candidateRestore > 0 ? candidateRestore : 80
        const valJson = JSON.stringify({ restorePct })
        const s = await client.evaluate(`(() => {
          const { restorePct } = ${valJson};
          const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video');
          if (!v) return null;
          const mp = document.querySelector('#movie_player');
          const hasMp = Boolean(mp && typeof mp.unMute === 'function' && typeof mp.isMuted === 'function');
          if (hasMp) {
            try { mp.unMute(); } catch {}
            if (typeof mp.setVolume === 'function') { try { mp.setVolume(restorePct); } catch {} }
          } else {
            v.volume = restorePct / 100;
          }
          v.muted = false;
          const playerMuted = hasMp ? Boolean(mp.isMuted()) : null;
          const videoMuted = Boolean(v.muted);
          const actualVolume = (mp && typeof mp.getVolume === 'function') ? Math.round(Number(mp.getVolume())) : Math.round(Number(v.volume) * 100);
          return {
            hasPlayerApi: hasMp,
            playerMuted,
            videoMuted,
            muted: playerMuted !== null ? (playerMuted || videoMuted) : videoMuted,
            restoredVolume: restorePct,
            actualVolume,
            volume: Number((actualVolume / 100).toFixed(2)),
            paused: Boolean(v.paused),
            title: document.title,
            href: location.href,
          };
        })()`)
        if (!s) {
          return { ok: false, mediaState: MEDIA_STATES.FAILED, verified: false, code: 'NO_ACTIVE_MEDIA_TARGET', error: 'YouTube video elementi topilmadi.' }
        }
        const ok = Boolean(s.videoMuted === false && (s.playerMuted === null || s.playerMuted === false))
        if (!ok) {
          return { ok: false, mediaState: MEDIA_STATES.FAILED, verified: false, code: 'unmute_not_verified', targetId: target.id, ...s, error: 'YouTube ovozini qayta yoqishni tasdiqlab bo‘lmadi.' }
        }
        this._updateTargetContext({
          targetId: target.id,
          videoId: extractYoutubeVideoId(s.href),
          activeUrl: s.href,
          lastKnownVolume: s.actualVolume,
          lastNonZeroVolume: s.actualVolume > 0 ? s.actualVolume : restorePct,
          muted: false,
        })
        let sessionResult = null
        if (this.setSessionVolumeFn) {
          sessionResult = await this.setSessionVolumeFn({
            browser: this.activeBrowser,
            pid: this.activePid,
            volume: 1,
            muted: false,
          }).catch(() => ({ ok: false, updated: 0, code: 'BROWSER_AUDIO_SESSION_NOT_FOUND' }))
        }
        return {
          ok: true,
          mediaState: MEDIA_STATES.UNMUTED_VERIFIED,
          verified: true,
          state: 'verified',
          targetId: target.id,
          ...(sessionResult ? { browserSession: sessionResult } : {}),
          ...s,
        }
      }
      if (act === 'volume_up' || act === 'volume_down' || act === 'set_volume') {
        const requestedPct = act === 'set_volume' ? normalizeVolumePercent(value) : null
        if (act === 'set_volume' && requestedPct === null) {
          return {
            ok: false,
            mediaState: MEDIA_STATES.FAILED,
            verified: false,
            code: 'invalid_volume_value',
            error: 'Ovoz foizi noto‘g‘ri ko‘rsatildi (0–100 oralig‘ida bo‘lishi kerak).',
          }
        }
        const valJson = JSON.stringify({ act, requestedPct })
        const s = await client.evaluate(`(() => {
          const { act, requestedPct } = ${valJson};
          const v = document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video');
          if (!v) return null;
          const mp = document.querySelector('#movie_player');
          const hasMpVol = Boolean(mp && typeof mp.setVolume === 'function' && typeof mp.getVolume === 'function');
          const beforePlayerVolume = hasMpVol ? Math.round(Number(mp.getVolume())) : null;
          const beforeHtmlVolume = Number(v.volume);
          const beforeMuted = hasMpVol && typeof mp.isMuted === 'function' ? Boolean(mp.isMuted()) : Boolean(v.muted);
          let targetPct = requestedPct;

          if (act === 'volume_up') {
            const base = beforePlayerVolume !== null ? beforePlayerVolume : Math.round(beforeHtmlVolume * 100);
            targetPct = Math.max(0, Math.min(100, base + 20));
            if (hasMpVol) {
              try { if (typeof mp.unMute === 'function') mp.unMute(); mp.setVolume(targetPct); } catch {}
            } else {
              v.muted = false;
              v.volume = targetPct / 100;
            }
          } else if (act === 'volume_down') {
            const base = beforePlayerVolume !== null ? beforePlayerVolume : Math.round(beforeHtmlVolume * 100);
            targetPct = Math.max(0, Math.min(100, base - 20));
            if (hasMpVol) {
              try { mp.setVolume(targetPct); } catch {}
            } else {
              v.volume = targetPct / 100;
            }
          } else if (act === 'set_volume') {
            if (hasMpVol) {
              try {
                if (targetPct > 0 && typeof mp.unMute === 'function') mp.unMute();
                mp.setVolume(targetPct);
              } catch {}
            } else {
              v.volume = targetPct / 100;
              if (targetPct > 0) v.muted = false;
            }
          }

          const playerVolume = hasMpVol ? Math.round(Number(mp.getVolume())) : null;
          let playerMuted = null;
          try { if (mp && typeof mp.isMuted === 'function') playerMuted = Boolean(mp.isMuted()); } catch {}
          const actualVolume = playerVolume !== null ? playerVolume : Math.round(Number(v.volume) * 100);
          return {
            hasPlayerApi: hasMpVol,
            requestedVolume: targetPct,
            actualVolume,
            beforePlayerVolume,
            beforeHtmlVolume,
            beforeMuted,
            playerVolume,
            playerMuted,
            htmlVideoVolume: Number(v.volume),
            volume: Number((actualVolume / 100).toFixed(2)),
            muted: playerMuted !== null ? playerMuted : Boolean(v.muted),
            paused: Boolean(v.paused),
            title: document.title,
            href: location.href,
          };
        })()`)
        if (!s) {
          return {
            ok: false,
            mediaState: MEDIA_STATES.FAILED,
            verified: false,
            code: 'NO_ACTIVE_MEDIA_TARGET',
            error: 'YouTube video elementi topilmadi.',
          }
        }
        if (act === 'set_volume' && Math.abs(Number(s.actualVolume) - Number(requestedPct)) > 1) {
          return {
            ok: false,
            mediaState: MEDIA_STATES.FAILED,
            verified: false,
            state: 'failed',
            code: 'volume_readback_mismatch',
            targetId: target.id,
            ...s,
            error: `YouTube ovozini ${requestedPct}% ga sozlab bo‘lmadi (haqiqiy qiymat: ${s.actualVolume}%).`,
          }
        }
        this._updateTargetContext({
          targetId: target.id,
          videoId: extractYoutubeVideoId(s.href),
          activeUrl: s.href,
          lastKnownVolume: s.actualVolume,
          ...(Number(s.actualVolume) > 0 ? { lastNonZeroVolume: s.actualVolume } : {}),
          muted: s.muted,
        })
        let sessionResult = null
        if (this.setSessionVolumeFn && Number(s.actualVolume) > 0) {
          sessionResult = await this.setSessionVolumeFn({
            browser: this.activeBrowser,
            pid: this.activePid,
            volume: 1,
            muted: false,
          }).catch(() => ({ ok: false, updated: 0, code: 'BROWSER_AUDIO_SESSION_NOT_FOUND' }))
        }
        return {
          ok: true,
          mediaState: MEDIA_STATES.VOLUME_VERIFIED,
          verified: true,
          state: 'verified',
          targetId: target.id,
          browser: this.activeBrowser,
          browserPid: this.activePid,
          ...(sessionResult ? { browserSession: sessionResult } : {}),
          ...s,
        }
      }
      if (act === 'next') {
        const before = await this._readVideoState(client)
        const clicked = await client.evaluate(`(() => { const b = document.querySelector('.ytp-next-button'); if (!b) return false; b.click(); return true; })()`, { userGesture: true })
        if (!clicked) {
          return { ok: false, mediaState: MEDIA_STATES.FAILED, verified: false, error: 'Keyingi video tugmasi topilmadi.' }
        }
        await sleep(1600)
        const p = await this._attemptPlayAndVerify(client, { verifyMs, signal })
        const changed = Boolean(p.url && before?.href && p.url !== before.href)
        return { ok: p.verified && changed, changed, ...p, targetId: target.id, state: p.verified && changed ? 'verified' : 'failed' }
      }
      return { ok: false, mediaState: MEDIA_STATES.FAILED, verified: false, error: `Noma’lum media amali: ${act}` }
    })
  }

  /**
   * Close ONLY managed CDP browser tab(s) — NEVER kills external/personal browser windows!
   * When `stopPlaybackFirst` is true, pauses YouTube playback and verifies `video.paused === true`
   * BEFORE closing the managed tab, and verifies the target ID is gone from `/json/list`.
   */
  async closeManagedTarget({ target = 'youtube', targetId = null, stopPlaybackFirst = false, signal } = {}) {
    const scope = String(target ?? 'youtube').toLowerCase()
    const lifecycle = []
    const existing = await this._probeExistingCdp()
    if (!existing) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        lifecycle,
        verified: false,
        playbackStopped: false,
        tabClosed: false,
        status: 'unavailable',
        code: 'browser_disconnected',
        error: 'Faol boshqariladigan brauzer sessiyasi topilmadi.',
      }
    }

    const targets = (await this.fetchJsonFn(`http://127.0.0.1:${existing.port}/json/list`, 2000)) ?? []
    const pages = targets.filter((t) => t.type === 'page')
    const isYtUrl = (u) => /(?:^https?:\/\/)?(?:www\.|music\.|m\.)?youtube\.com\b/i.test(String(u ?? ''))
    const isBlank = (u) => /^about:blank/i.test(String(u ?? ''))

    let toClose = []
    if (scope === 'browser') {
      // STRICT isolation: close ONLY tabs registered as managed by JARVIS (or YouTube/blank tabs if restarted).
      toClose = pages.filter((p) =>
        this.managedTargetIds.has(p.id) ||
        (targetId && p.id === targetId) ||
        (this.activeTargetId && p.id === this.activeTargetId) ||
        (this.managedTargetIds.size === 0 && (isYtUrl(p.url) || isBlank(p.url))),
      )
    } else if (scope === 'tab') {
      const hit =
        (targetId ? pages.find((p) => p.id === targetId && (this.managedTargetIds.size === 0 || this.managedTargetIds.has(p.id) || isYtUrl(p.url))) : null) ??
        (this.activeTargetId ? pages.find((p) => p.id === this.activeTargetId) : null) ??
        pages.find((p) => this.managedTargetIds.has(p.id))
      if (hit) toClose = [hit]
    } else {
      // Default: 'youtube' — STRICTLY only a YouTube tab on the managed loopback CDP port!
      const hit =
        (targetId ? pages.find((p) => p.id === targetId && isYtUrl(p.url)) : null) ??
        (this.activeTargetId ? pages.find((p) => p.id === this.activeTargetId && isYtUrl(p.url)) : null) ??
        pages.find((p) => isYtUrl(p.url) && /\/watch\?/i.test(String(p.url ?? ''))) ??
        pages.find((p) => isYtUrl(p.url))
      if (hit) toClose = [hit]
    }

    if (toClose.length === 0) {
      return {
        ok: false,
        mediaState: MEDIA_STATES.FAILED,
        lifecycle,
        verified: false,
        playbackStopped: false,
        tabClosed: false,
        code: 'no_managed_tab',
        error: scope === 'browser'
          ? 'Yopiladigan boshqariladigan brauzer oynasi topilmadi.'
          : 'Yopiladigan boshqariladigan YouTube tabi topilmadi.',
      }
    }

    let playbackStopped = false
    if (stopPlaybackFirst) {
      const ytPages = toClose.filter((p) => isYtUrl(p.url) && p.webSocketDebuggerUrl)
      if (ytPages.length > 0) {
        lifecycle.push(MEDIA_STATES.STOPPING_PLAYBACK)
        let allPaused = true
        let lastPauseErr = null
        for (const yp of ytPages) {
          if (signal?.aborted) {
            return { ok: false, mediaState: MEDIA_STATES.CANCELLED, lifecycle, verified: false, playbackStopped: false, tabClosed: false, code: 'cancelled', error: 'Bekor qilindi.' }
          }
          const pauseRes = await this._withPageClient(existing.port, yp, (client) => this._pauseVideoOnClient(client)).catch((err) => ({
            ok: false,
            error: String(err?.message ?? err).slice(0, 120),
          }))
          if (!pauseRes?.ok) {
            allPaused = false
            lastPauseErr = pauseRes?.error || 'Ijroni to‘xtatib bo‘lmadi.'
          }
        }
        playbackStopped = allPaused
        if (!allPaused) {
          return {
            ok: false,
            mediaState: MEDIA_STATES.FAILED,
            lifecycle,
            verified: false,
            state: 'failed',
            playbackStopped: false,
            tabClosed: false,
            code: 'stop_playback_failed',
            error: `Musiqa to‘xtatilmadi: ${lastPauseErr}`,
          }
        }
        lifecycle.push(MEDIA_STATES.PLAYBACK_STOPPED)
      }
    }

    if (signal?.aborted) {
      return { ok: false, mediaState: MEDIA_STATES.CANCELLED, lifecycle, verified: false, playbackStopped, tabClosed: false, code: 'cancelled', error: 'Bekor qilindi.' }
    }

    lifecycle.push(MEDIA_STATES.CLOSING_TAB)
    const targetIds = toClose.map((p) => p.id)
    const closeErrors = []
    for (const t of toClose) {
      const res = await this._closeTargetHttp(existing.port, t.id)
      if (!res?.ok) {
        closeErrors.push(res?.error || `HTTP ${res?.status ?? 'error'}`)
      }
    }

    // Verify closed target IDs are genuinely absent from /json/list (never fake TAB_CLOSED!).
    let remainingIds = [...targetIds]
    let remainingPages = pages
    const verifyDeadline = Date.now() + 2500
    while (Date.now() < verifyDeadline) {
      const after = await this.fetchJsonFn(`http://127.0.0.1:${existing.port}/json/list`, 1200)
      if (after === null) {
        // Managed browser closed entirely when its last tab closed!
        remainingIds = []
        remainingPages = []
        break
      }
      remainingPages = after.filter((p) => p.type === 'page')
      const presentSet = new Set(remainingPages.map((p) => p.id))
      remainingIds = targetIds.filter((id) => presentSet.has(id))
      if (remainingIds.length === 0) break
      await sleep(150)
    }

    const tabClosed = remainingIds.length === 0
    for (const id of targetIds) {
      if (!remainingIds.includes(id)) {
        this.managedTargetIds.delete(id)
        if (this.activeTargetId === id) this.activeTargetId = null
      }
    }

    if (!tabClosed) {
      return {
        ok: false,
        mediaState: playbackStopped ? MEDIA_STATES.PARTIAL_SUCCESS : MEDIA_STATES.FAILED,
        lifecycle,
        verified: false,
        state: 'failed',
        playbackStopped,
        tabClosed: false,
        targetIds,
        remainingIds,
        remainingTabCount: remainingPages.length,
        code: 'tab_close_not_verified',
        error: closeErrors[0]
          ? `Tab yopilmadi: ${closeErrors[0]}`
          : 'Tab yopilganini tasdiqlab bo‘lmadi.',
      }
    }

    const closedState = scope === 'browser' ? MEDIA_STATES.BROWSER_CLOSED : MEDIA_STATES.TAB_CLOSED
    lifecycle.push(closedState)
    return {
      ok: true,
      mediaState: closedState,
      lifecycle,
      verified: true,
      state: 'verified',
      playbackStopped,
      tabClosed: true,
      ...(scope === 'browser' ? { browserClosed: true } : {}),
      closedTargetIds: targetIds,
      closedCount: targetIds.length,
      remainingTabCount: remainingPages.length,
    }
  }
}

export const defaultBrowserController = new BrowserController()
