// VibeBuddy for Google Meet, inside the Meet page itself.
//
// It hears the call (everyone else, and your mic) and mixes VibeBuddy's voice into the mic
// that Meet sends, so everyone hears it. Audio goes to bridge.js with window.postMessage and
// from there to VibeBuddy on this computer. Nothing is sent anywhere else.
(() => {
  if (window.__vibebuddyMeet) return
  window.__vibebuddyMeet = true

  const RATE = 16000
  const OTHERS = 0
  const ME = 1
  let ctx = null
  let othersBus = null // every remote participant, mixed
  let botBus = null // VibeBuddy's voice
  let live = false // VibeBuddy is connected and meeting mode is on
  let micTrack = null // the track handed to Meet (Meet disables it to mute you)
  let joined = false
  let micOn = null
  let playAt = 0
  const voices = new Set()
  const local = new WeakSet() // your own mic and camera tracks: never "the call"
  // For troubleshooting from the console: window.__vibebuddyStats
  const stats = (window.__vibebuddyStats = { remote: 0, via: {}, sent: [0, 0], level: [-100, -100], tracks: [] })

  // Copies of your mic (Meet clones it and runs it through its own noise filter) are still
  // your mic, not the call.
  const clone = MediaStreamTrack.prototype.clone
  MediaStreamTrack.prototype.clone = function () {
    const copy = clone.call(this)
    if (local.has(this)) local.add(copy)
    return copy
  }

  const post = (msg, transfer = []) =>
    window.postMessage({ vibebuddy: "page", ...msg }, location.origin, transfer)

  function audio() {
    if (!ctx) {
      ctx = new AudioContext()
      othersBus = ctx.createGain()
      tap(othersBus, OTHERS, () => true)
      botBus = ctx.createGain()
      botBus.connect(ctx.destination) // you hear it too
      const resume = () => ctx.state === "suspended" && ctx.resume().catch(() => {})
      addEventListener("pointerdown", resume, true)
      addEventListener("keydown", resume, true)
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {})
    return ctx
  }

  // Send a node's sound to VibeBuddy as 16 kHz 16-bit PCM, while open() says so.
  function tap(node, channel, open) {
    const proc = ctx.createScriptProcessor(4096, 1, 1)
    const silent = ctx.createGain()
    silent.gain.value = 0
    node.connect(proc)
    proc.connect(silent)
    silent.connect(ctx.destination) // a processor only runs when it's connected to the output
    const ratio = ctx.sampleRate / RATE
    proc.onaudioprocess = (e) => {
      if (!live || !open()) return
      const input = e.inputBuffer.getChannelData(0)
      const n = Math.floor(input.length / ratio)
      const out = new Int16Array(n)
      for (let i = 0; i < n; i++) {
        // Average the samples that fold into this one: a cheap low-pass before decimating.
        const a = Math.floor(i * ratio)
        const b = Math.min(input.length, Math.floor((i + 1) * ratio))
        let sum = 0
        for (let j = a; j < b; j++) sum += input[j]
        const v = sum / Math.max(1, b - a)
        out[i] = Math.max(-1, Math.min(1, v)) * 0x7fff
      }
      let sq = 0
      for (let i = 0; i < input.length; i++) sq += input[i] * input[i]
      stats.level[channel] = Math.round(10 * Math.log10(sq / input.length + 1e-10))
      stats.sent[channel] += 1
      post({ type: "pcm", ch: channel, data: out.buffer }, [out.buffer])
    }
    return proc
  }

  // ---------------------------------------------------------------- the call's audio

  const heard = new WeakSet()
  function addRemote(track, via) {
    if (!track || track.kind !== "audio" || local.has(track) || heard.has(track)) return
    // A mix made inside the page (Meet builds these with the node's constructor).
    if (track.label === "MediaStreamAudioDestinationNode") return
    heard.add(track)
    stats.tracks.push(`${via}: ${track.label || "(no label)"}`)
    stats.remote += 1
    stats.via[via] = (stats.via[via] || 0) + 1
    audio()
    // Chrome only lets a remote WebRTC track into Web Audio once it plays somewhere.
    const el = new Audio()
    el.muted = true
    el.srcObject = new MediaStream([track])
    el.play().catch(() => {})
    const src = ctx.createMediaStreamSource(new MediaStream([track]))
    src.connect(othersBus)
    track.addEventListener("ended", () => src.disconnect())
    if (!joined) {
      joined = true
      post({ type: "status", joined: true })
    }
  }

  const NativePC = window.RTCPeerConnection
  if (NativePC) {
    class PC extends NativePC {
      constructor(...args) {
        super(...args)
        this.addEventListener("track", (e) => {
          addRemote(e.track, "peer")
        })
      }
    }
    window.RTCPeerConnection = PC
    if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = PC
  }

  if (window.MediaStreamTrackGenerator) {
    const Gen = window.MediaStreamTrackGenerator
    window.MediaStreamTrackGenerator = function (...args) {
      const g = new Gen(...args)
      local.add(g)
      return g
    }
    window.MediaStreamTrackGenerator.prototype = Gen.prototype
  }

  // Meet may build its connection where the wrapper above can't see it (a hidden frame), but
  // it still has to play the call somewhere: catch the audio there too.
  const fromStream = (stream, via) => {
    if (!stream || typeof stream.getAudioTracks !== "function") return
    stream.getAudioTracks().forEach((t) => addRemote(t, via))
    stream.addEventListener?.("addtrack", (e) => addRemote(e.track, via))
  }
  const srcObject = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject")
  if (srcObject && srcObject.set) {
    Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
      ...srcObject,
      set(value) {
        srcObject.set.call(this, value)
        try { fromStream(value, "element") } catch {}
      },
    })
  }
  for (const Ctx of [window.AudioContext, window.webkitAudioContext]) {
    if (!Ctx) continue
    const make = Ctx.prototype.createMediaStreamSource
    if (make) {
      Ctx.prototype.createMediaStreamSource = function (stream) {
        try { fromStream(stream, "webaudio") } catch {}
        return make.call(this, stream)
      }
    }
    // Sound made inside the page (Meet's processed mic, our own mix) is never the call.
    const makeDest = Ctx.prototype.createMediaStreamDestination
    if (makeDest) {
      Ctx.prototype.createMediaStreamDestination = function () {
        const dest = makeDest.call(this)
        dest.stream.getTracks().forEach((t) => local.add(t))
        return dest
      }
    }
    const makeTrack = Ctx.prototype.createMediaStreamTrackSource
    if (makeTrack) {
      Ctx.prototype.createMediaStreamTrackSource = function (track) {
        try { addRemote(track, "webaudio") } catch {}
        return makeTrack.call(this, track)
      }
    }
  }

  // ------------------------------------------------------------- your mic + its voice

  function meetShowsMuted() {
    return !!document.querySelector('[data-is-muted="true"][aria-label*="microphone" i]')
  }

  function wrap(stream) {
    const real = stream.getAudioTracks()[0]
    audio()
    const src = ctx.createMediaStreamSource(new MediaStream([real]))
    const dest = ctx.createMediaStreamDestination()
    src.connect(dest)
    botBus.connect(dest)
    const track = dest.stream.getAudioTracks()[0]
    local.add(track)
    // Look like the real microphone to Meet: its device menu and settings read these.
    Object.defineProperty(track, "label", { get: () => real.label })
    track.getSettings = () => real.getSettings()
    track.getCapabilities = () => (real.getCapabilities ? real.getCapabilities() : {})
    track.getConstraints = () => real.getConstraints()
    track.applyConstraints = (c) => real.applyConstraints(c)
    const stop = track.stop.bind(track)
    track.stop = () => {
      stop()
      real.stop()
      src.disconnect()
      try { botBus.disconnect(dest) } catch {}
      if (micTrack === track) micTrack = null
    }
    // While you're muted in Meet, VibeBuddy doesn't hear your mic either.
    const open = () => micTrack === track && track.enabled && track.readyState === "live" && !meetShowsMuted()
    tap(src, ME, open)
    micTrack = track
    return new MediaStream([track, ...stream.getVideoTracks()])
  }

  const md = navigator.mediaDevices
  if (md && md.getUserMedia) {
    const native = md.getUserMedia.bind(md)
    md.getUserMedia = async function (constraints) {
      const stream = await native(constraints)
      stream.getTracks().forEach((t) => local.add(t))
      if (!constraints || !constraints.audio || !stream.getAudioTracks().length) return stream
      try {
        return wrap(stream)
      } catch (e) {
        console.warn("VibeBuddy: couldn't add its voice to your mic", e)
        return stream
      }
    }
  }

  setInterval(() => {
    const on = !!micTrack && micTrack.enabled && micTrack.readyState === "live" && !meetShowsMuted()
    if (on !== micOn) {
      micOn = on
      post({ type: "status", mic: on })
    }
  }, 700)

  // ------------------------------------------------------------------ its voice out

  function play(rate, samples) {
    audio()
    const buf = ctx.createBuffer(1, samples.length, rate)
    buf.copyToChannel(samples, 0)
    const node = ctx.createBufferSource()
    node.buffer = buf
    node.connect(botBus)
    const start = Math.max(ctx.currentTime + 0.05, playAt)
    node.start(start)
    playAt = start + buf.duration
    voices.add(node)
    node.onended = () => voices.delete(node)
  }

  function hush() {
    for (const v of voices) {
      try { v.stop() } catch {}
    }
    voices.clear()
    playAt = 0
  }

  addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.vibebuddy !== "bridge") return
    const m = e.data
    if (m.type === "live") {
      live = !!m.live
      if (live) post({ type: "status", joined, mic: !!micOn })
      else hush()
    } else if (m.type === "audio") {
      play(m.rate, new Float32Array(m.data))
    } else if (m.type === "stop") {
      hush()
    }
  })
})()
