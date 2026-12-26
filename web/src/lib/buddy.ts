import { useCallback, useEffect, useRef, useState } from "react"

export type BuddyState =
  | "offline"
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "searching"
  | "calculating"
  | "speaking"

export type Profile = {
  voice: boolean; words: string[]; enrolling: boolean; upgraded: string[]; corrections: number
  settings: Settings; replyLanguages: Record<string, string>
}

export type Settings = Record<string, boolean | number | string>
export type Enroll = { step: number; total: number; done: boolean; problem: string; sentences: string[] }

export type SearchResult = { title: string; href: string; body: string }

export type TimelineItem =
  | { kind: "user"; id: string; text: string; corrected?: boolean }
  | { kind: "assistant"; id: string; text: string; interrupted?: boolean }
  | { kind: "search"; id: string; query: string; results: SearchResult[] }
  | { kind: "thought"; id: string; text: string; done: boolean }
  | { kind: "code"; id: string; code: string; output: string; ok: boolean }

/** Captures the mic, downsamples to 16 kHz mono int16 and posts ~60 ms chunks. */
const MIC_WORKLET = `
class Mic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / 16000
    this.pos = 0; this.acc = 0; this.cnt = 0
    this.buf = new Int16Array(960); this.n = 0
  }
  process(inputs) {
    const ch = inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.cnt++; this.pos++
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio
        const s = Math.max(-1, Math.min(1, this.acc / this.cnt))
        this.acc = 0; this.cnt = 0
        this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff
        if (this.n === this.buf.length) {
          this.port.postMessage(this.buf.buffer.slice(0))
          this.n = 0
        }
      }
    }
    return true
  }
}
registerProcessor("mic", Mic)
`

const MIC_SILENT = "VibeBuddy is only getting silence from your microphone. Open System Settings → Privacy & Security → Microphone, turn on VibeBuddy, then quit and reopen VibeBuddy."

export type Role = { character: string; name: string; voice: string }
export type ChatSummary = { id: string; title: string; updated: number; count: number }

function rms(analyser: AnalyserNode, data: Float32Array<ArrayBuffer>) {
  analyser.getFloatTimeDomainData(data)
  let sum = 0
  for (const v of data) sum += v * v
  return Math.sqrt(sum / data.length)
}

/** A newer release is out (the app only tells you; it never installs it). */
export type Update = { version: string; current: string; page: string; download: string }

export function useBuddy() {
  const [state, setState] = useState<BuddyState>("offline")
  const [connected, setConnected] = useState(false)
  const [started, setStarted] = useState(false)
  const [muted, setMuted] = useState(false)
  const [query, setQuery] = useState("")
  const [timeline, setTimeline] = useState<TimelineItem[]>([])
  const [error, setError] = useState<string | null>(null)
  /** True when another tab took over the connection. */
  const [elsewhere, setElsewhere] = useState(false)
  const [profile, setProfile] = useState<Profile>({
    voice: false, words: [], enrolling: false, upgraded: [], corrections: 0,
    settings: {}, replyLanguages: { auto: "Auto (match me)" },
  })
  const [enroll, setEnroll] = useState<Enroll | null>(null)
  /** Why the assistant just ignored something: "voice" (not your voice) or a reason to show. */
  const [ignored, setIgnored] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Past conversations (newest first) and which one is open. */
  const [role, setRole] = useState<Role | null>(null)
  const [meeting, setMeeting] = useState<string | null>(null)
  const [update, setUpdate] = useState<Update | null>(null)
  const [chats, setChats] = useState<{ current: string; items: ChatSummary[] }>({ current: "", items: [] })
  const ignoredTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  /** Live audio levels (0..~0.3), read by animations without re-rendering. */
  const levels = useRef({ mic: 0, out: 0 })

  const ws = useRef<WebSocket | null>(null)
  const ctx = useRef<AudioContext | null>(null) // mic capture
  // The assistant's voice gets its own context so it can be paused (suspended) without pausing the mic.
  const outCtx = useRef<AudioContext | null>(null)
  const connectRef = useRef<() => void>(() => {})
  const outNode = useRef<AnalyserNode | null>(null)
  const micStream = useRef<MediaStream | null>(null)
  const mutedRef = useRef(false)
  const gen = useRef(0)
  const nextTime = useRef(0)
  const sources = useRef(new Set<AudioBufferSourceNode>())

  const upsert = useCallback((item: TimelineItem) => {
    setTimeline((t) => {
      const i = t.findIndex((x) => x.id === item.id)
      if (i === -1) return [...t, item]
      const copy = t.slice()
      copy[i] = item
      return copy
    })
  }, [])

  const stopPlayback = useCallback(() => {
    for (const s of sources.current) {
      try {
        s.stop()
      } catch {
        /* already stopped */
      }
    }
    sources.current.clear()
    nextTime.current = 0
    if (outCtx.current?.state === "suspended") void outCtx.current.resume()
  }, [])

  const playChunk = useCallback((data: ArrayBuffer) => {
    const audio = outCtx.current
    const out = outNode.current
    if (!audio || !out) return
    const chunkGen = new DataView(data).getUint32(0, true)
    if (chunkGen < gen.current) return // from a reply that was interrupted
    const samples = new Float32Array(data, 4)
    const buffer = audio.createBuffer(1, samples.length, 24000)
    buffer.copyToChannel(samples, 0)
    const src = audio.createBufferSource()
    src.buffer = buffer
    src.connect(out)
    const at = Math.max(audio.currentTime + 0.03, nextTime.current)
    src.start(at)
    nextTime.current = at + buffer.duration
    sources.current.add(src)
    src.onended = () => sources.current.delete(src)
  }, [])

  // Connect (and keep reconnecting) to the Python backend.
  useEffect(() => {
    let closed = false
    let retry: ReturnType<typeof setTimeout>

    const connect = () => {
      setElsewhere(false)
      const proto = location.protocol === "https:" ? "wss" : "ws"
      const sock = new WebSocket(`${proto}://${location.host}/ws`)
      sock.binaryType = "arraybuffer"
      ws.current = sock

      sock.onopen = () => {
        setConnected(true)
        setState("idle")
        setError(null)
        if (ctx.current) sock.send(JSON.stringify({ type: "start" }))
      }
      sock.onclose = (e) => {
        if (ws.current !== sock) return
        setConnected(false)
        setState("offline")
        stopPlayback()
        if (e.code === 4001) setElsewhere(true) // another tab took over: don't fight it
        else if (!closed) retry = setTimeout(connect, 1000)
      }
      sock.onmessage = (e) => {
        if (e.data instanceof ArrayBuffer) return playChunk(e.data)
        const msg = JSON.parse(e.data)
        switch (msg.type) {
          case "hello":
            gen.current = msg.gen
            setTimeline([]) // the server replays the conversation it remembers right after
            break
          case "state":
            setState(msg.state)
            setQuery(msg.query ?? "")
            break
          case "pause":
            void outCtx.current?.suspend()
            break
          case "resume":
            void outCtx.current?.resume()
            break
          case "stop":
            gen.current = msg.gen
            stopPlayback()
            break
          case "user":
            upsert({ kind: "user", id: msg.id, text: msg.text, corrected: msg.corrected })
            break
          case "assistant":
            upsert({ kind: "assistant", id: msg.id, text: msg.text, interrupted: msg.interrupted })
            break
          case "profile":
            setProfile({
              voice: msg.voice, words: msg.words, enrolling: msg.enrolling,
              upgraded: msg.upgraded ?? [], corrections: msg.corrections ?? 0,
              settings: msg.settings ?? {},
              replyLanguages: msg.reply_languages ?? { auto: "Auto (match me)" },
            })
            if (!msg.enrolling) setEnroll((e) => (e && !e.done ? null : e))
            break
          case "enroll":
            setEnroll((e) => ({
              step: msg.step, total: msg.total, done: msg.done, problem: msg.problem ?? "",
              sentences: msg.sentences ?? e?.sentences ?? [],
            }))
            break
          case "ignored":
            setIgnored(msg.reason ?? "voice")
            clearTimeout(ignoredTimer.current)
            ignoredTimer.current = setTimeout(() => setIgnored(null), 3000)
            break
          case "chats":
            setChats({ current: msg.current, items: msg.items ?? [] })
            break
          case "role":
            setRole(msg.role ?? null)
            break
          case "update":
            setUpdate({ version: msg.version, current: msg.current, page: msg.page, download: msg.download })
            break
          case "meeting":
            setMeeting(msg.active ? (msg.title || "Google Meet") : null)
            break
          case "clear":
            setTimeline([])
            break
          case "notice":
            setNotice(msg.text)
            setTimeout(() => setNotice(null), 6000)
            break
          case "retract":
            setTimeline((t) => t.filter((x) => x.id !== msg.id))
            break
          case "interrupted":
            setTimeline((t) =>
              t.map((x) => (x.kind === "assistant" && x.id === msg.id ? { ...x, interrupted: true } : x)),
            )
            break
          case "thought":
            upsert({ kind: "thought", id: msg.id, text: msg.text, done: msg.done })
            break
          case "search":
            upsert({ kind: "search", id: `${msg.id}-${msg.query}`, query: msg.query, results: msg.results })
            break
          case "code":
            upsert({ kind: "code", id: msg.id, code: msg.code, output: msg.output, ok: msg.ok })
            break
          case "mic":
            setError((e) => (msg.silent ? MIC_SILENT : e === MIC_SILENT ? null : e))
            break
          case "error":
            setError(msg.message)
            break
        }
      }
    }
    connectRef.current = connect
    connect()
    return () => {
      closed = true
      clearTimeout(retry)
      ws.current?.close()
    }
  }, [playChunk, stopPlayback, upsert])

  // Mic-level / voice-level meter for the animations.
  useEffect(() => {
    if (!started) return
    let raf = 0
    const micAnalyser = ctx.current!.createAnalyser()
    micAnalyser.fftSize = 512
    ctx.current!.createMediaStreamSource(micStream.current!).connect(micAnalyser)
    const buf = new Float32Array(512)
    const tick = () => {
      levels.current.mic = mutedRef.current ? 0 : rms(micAnalyser, buf)
      levels.current.out = rms(outNode.current!, buf)
      raf = requestAnimationFrame(tick)
    }
    tick()
    // WebKit can suspend the capture context (sleep, device change): wake it back up.
    const wake = setInterval(() => {
      if (ctx.current?.state === "suspended") void ctx.current.resume()
    }, 1000)
    const track = micStream.current!.getAudioTracks()[0]
    const lost = () => setError("Your microphone was disconnected. Press the mic button to start again.")
    track?.addEventListener("ended", lost)
    return () => {
      cancelAnimationFrame(raf)
      clearInterval(wake)
      track?.removeEventListener("ended", lost)
    }
  }, [started])

  /** Must be called from a click: browsers only allow mic + audio after a user gesture. */
  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          // Echo cancellation removes the assistant's own voice from the mic, so you can talk over it.
          echoCancellation: true,
          noiseSuppression: true,
          // Auto-gain would boost distant chatter up to your level; without it the assistant can
          // tell you (close, loud) from voices across the room (quiet).
          autoGainControl: false,
          channelCount: 1,
        },
      })
      const audio = new AudioContext()
      const url = URL.createObjectURL(new Blob([MIC_WORKLET], { type: "application/javascript" }))
      await audio.audioWorklet.addModule(url)
      const mic = new AudioWorkletNode(audio, "mic")
      mic.port.onmessage = (e) => {
        if (!mutedRef.current && ws.current?.readyState === WebSocket.OPEN) ws.current.send(e.data)
      }
      audio.createMediaStreamSource(stream).connect(mic)

      const player = new AudioContext()
      const out = player.createAnalyser()
      out.fftSize = 512
      out.connect(player.destination)

      ctx.current = audio
      outCtx.current = player
      outNode.current = out
      micStream.current = stream
      setStarted(true)
      ws.current?.send(JSON.stringify({ type: "start" }))
    } catch (e) {
      setError(`Microphone unavailable: ${(e as Error).message}`)
    }
  }, [])

  const toggleMute = useCallback(() => {
    mutedRef.current = !mutedRef.current
    micStream.current?.getAudioTracks().forEach((t) => (t.enabled = !mutedRef.current))
    setMuted(mutedRef.current)
  }, [])

  const interrupt = useCallback(() => {
    stopPlayback()
    ws.current?.send(JSON.stringify({ type: "interrupt" }))
  }, [stopPlayback])

  const sendText = useCallback((text: string) => {
    if (!text.trim()) return
    stopPlayback()
    ws.current?.send(JSON.stringify({ type: "text", text }))
  }, [stopPlayback])

  const send = useCallback((msg: object) => ws.current?.send(JSON.stringify(msg)), [])
  const startEnroll = useCallback(() => send({ type: "enroll" }), [send])
  const newChat = useCallback(() => { stopPlayback(); send({ type: "new_chat" }) }, [send, stopPlayback])
  const openChat = useCallback((id: string) => { stopPlayback(); send({ type: "open_chat", id }) }, [send, stopPlayback])
  const deleteChat = useCallback((id: string) => send({ type: "delete_chat", id }), [send])
  const deleteAllChats = useCallback(() => { stopPlayback(); send({ type: "delete_all_chats" }) }, [send, stopPlayback])
  const cancelEnroll = useCallback(() => {
    setEnroll(null)
    send({ type: "enroll_cancel" })
  }, [send])
  const stopRole = useCallback(() => send({ type: "stop_role" }), [send])
  const forgetVoice = useCallback(() => send({ type: "forget_voice" }), [send])
  const setWords = useCallback((words: string[]) => send({ type: "words", words }), [send])
  const setSettings = useCallback((values: Settings) => {
    setProfile((p) => ({ ...p, settings: { ...p.settings, ...values } })) // instant feedback
    send({ type: "settings", values })
  }, [send])

  const reclaim = useCallback(() => {
    ws.current?.close()
    connectRef.current()
  }, [])

  // Bridge for the native Mac app: it shows this page and drives it from the menu bar and
  // the global shortcut. Does nothing in a normal browser.
  useEffect(() => {
    const w = window as unknown as {
      vibebuddyNative?: object
      webkit?: { messageHandlers?: { vibebuddy?: { postMessage(m: object): void } } }
    }
    w.vibebuddyNative = {
      toggleMute: () => (started ? toggleMute() : void start()),
      interrupt, newChat, start: () => void start(),
    }
    w.webkit?.messageHandlers?.vibebuddy?.postMessage({ state, muted, connected, started })
  }, [state, muted, connected, started, toggleMute, interrupt, newChat, start])

  /** What the user named their assistant. */
  const name = String(profile.settings.assistant_name || "Buddy")

  return {
    name, state, connected, started, muted, query, timeline, error, levels, elsewhere,
    profile, enroll, ignored, notice, chats, role, stopRole, meeting, update,
    start, toggleMute, interrupt, sendText, reclaim,
    newChat, openChat, deleteChat, deleteAllChats,
    startEnroll, cancelEnroll, forgetVoice, setWords, setSettings,
  }
}
