// VibeBuddy for Google Meet: passes audio between the Meet page (page.js) and the extension's
// background worker, which talks to VibeBuddy on this computer. Also shows a small status
// pill on the page, so it's always visible that VibeBuddy is listening.
(() => {
  const MEETING = /^\/(?:[a-z]{3,4}-[a-z]{4}-[a-z]{3}|wc\/)/ // meet.google.com/abc-defg-hij or zoom.us/wc/...
  let port = null
  let state = "idle"
  let name = "VibeBuddy"
  let stopped = false // you pressed Stop in the pill
  let pill = null
  let label = null
  let button = null

  const toPage = (msg, transfer = []) =>
    window.postMessage({ vibebuddy: "bridge", ...msg }, location.origin, transfer)

  function toBase64(buffer) {
    const bytes = new Uint8Array(buffer)
    let s = ""
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    }
    return btoa(s)
  }

  function fromBase64(text) {
    const s = atob(text)
    const bytes = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
    return bytes.buffer
  }

  function title() {
    const t = document.title.replace(/^(?:Meet|Zoom)\s*[-–:]\s*/i, "").trim()
    return t && !/^(?:google meet|zoom)$/i.test(t) ? t : location.pathname.slice(1)
  }

  function connect() {
    if (port || stopped || !MEETING.test(location.pathname)) return
    port = chrome.runtime.connect({ name: "meet" })
    port.onMessage.addListener(onWorker)
    port.onDisconnect.addListener(() => {
      port = null
      toPage({ type: "live", live: false })
      show("offline")
      setTimeout(connect, 1500) // the worker restarted
    })
    port.postMessage({ type: "hello", title: title() })
    show("connecting")
  }

  function onWorker(m) {
    if (m.type === "state") {
      if (m.name) name = m.name
      toPage({ type: "live", live: m.state === "live" })
      show(m.state)
    } else if (m.type === "audio") {
      const data = fromBase64(m.data)
      toPage({ type: "audio", rate: m.rate, data }, [data])
    } else if (m.type === "stop") {
      toPage({ type: "stop" })
    } else if (m.type === "writing_notes") {
      show("writing")
    } else if (m.type === "notes") {
      show(m.saved ? "saved" : "nothing")
    }
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.vibebuddy !== "page" || !port) return
    const m = e.data
    if (m.type === "pcm") port.postMessage({ type: "pcm", ch: m.ch, data: toBase64(m.data) })
    else if (m.type === "status") port.postMessage({ type: "status", joined: m.joined, mic: m.mic })
  })

  // ------------------------------------------------------------------ status pill

  const TEXT = {
    connecting: () => "VibeBuddy: connecting…",
    live: () => `${name} is listening and taking notes`,
    offline: () => "VibeBuddy isn't running",
    off: () => "Turn on Google Meet in VibeBuddy's settings",
    elsewhere: () => "VibeBuddy is in your other Meet tab",
    writing: () => `${name} is writing the notes…`,
    saved: () => "Notes saved in VibeBuddy → Chats",
    nothing: () => "Too little was said for notes",
    stopped: () => "VibeBuddy stopped",
  }

  function show(next) {
    state = next
    if (!document.body) return
    if (!pill) {
      pill = document.createElement("div")
      pill.style.cssText =
        "position:fixed;left:16px;bottom:88px;z-index:2147483647;display:flex;align-items:center;" +
        "gap:8px;padding:6px 6px 6px 12px;border-radius:999px;background:rgba(20,16,30,.92);" +
        "color:#ede9fe;font:500 13px/1.2 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.35);" +
        "border:1px solid rgba(196,181,253,.35)"
      const dot = document.createElement("span")
      dot.style.cssText = "width:8px;height:8px;border-radius:50%;background:#a78bfa"
      label = document.createElement("span")
      button = document.createElement("button")
      button.style.cssText =
        "border:0;border-radius:999px;padding:4px 10px;background:rgba(196,181,253,.18);" +
        "color:#ede9fe;font:inherit;cursor:pointer"
      button.addEventListener("click", toggle)
      pill.append(dot, label, button)
      pill.dot = dot
      document.body.append(pill)
    }
    label.textContent = (TEXT[state] || TEXT.connecting)()
    pill.dot.style.background = state === "live" ? "#f472b6" : "#a78bfa"
    button.textContent = stopped || state === "saved" || state === "nothing" ? "Start" : "Stop"
    button.hidden = state === "offline" || state === "off" || state === "writing"
  }

  function toggle() {
    if (stopped || !port) {
      stopped = false
      if (port) port.postMessage({ type: "hello", title: title() }) // a fresh set of notes
      else connect()
      show("connecting")
    } else {
      stopped = true
      toPage({ type: "live", live: false })
      port.postMessage({ type: "end" })
      show("stopped")
    }
  }

  // Meet is a single-page app: watch for the call page, and for leaving it.
  setInterval(() => {
    if (MEETING.test(location.pathname)) connect()
    else if (port) {
      port.disconnect()
      port = null
      toPage({ type: "live", live: false })
    }
  }, 1000)
  document.addEventListener("DOMContentLoaded", () => show(state))
})()
