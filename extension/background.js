// VibeBuddy for Google Meet: the background worker. It holds the WebSocket to VibeBuddy on
// this computer (ws://127.0.0.1:8765/meet) for the Meet tab, which can't open it itself
// because of Meet's page security rules.

const call = {
  port: null, // the Meet tab
  ws: null,
  ready: false,
  title: "",
  status: {}, // joined / mic, resent after reconnecting
  retry: null,
}

function toTab(msg) {
  try {
    call.port?.postMessage(msg)
  } catch {}
}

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
  return bytes
}

function send(obj) {
  if (call.ws && call.ready && call.ws.readyState === WebSocket.OPEN) call.ws.send(JSON.stringify(obj))
}

async function open() {
  clearTimeout(call.retry)
  if (!call.port || (call.ws && call.ws.readyState <= WebSocket.OPEN)) return
  const { port = 8765 } = await chrome.storage.local.get("port")
  const ws = new WebSocket(`ws://127.0.0.1:${port}/meet`)
  ws.binaryType = "arraybuffer"
  call.ws = ws
  call.ready = false
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") {
      // The assistant's voice: a uint32 sample rate, then float32 samples.
      const rate = new DataView(e.data).getUint32(0, true)
      toTab({ type: "audio", rate, data: toBase64(e.data.slice(4)) })
      return
    }
    const m = JSON.parse(e.data)
    if (m.type === "ready") {
      call.ready = true
      send({ type: "hello", title: call.title })
      send({ type: "status", ...call.status })
      toTab({ type: "state", state: "live", name: m.name })
    } else if (m.type === "off") {
      toTab({ type: "state", state: "off" })
    } else {
      toTab(m) // line, stop, writing_notes, notes
    }
  }
  ws.onclose = (e) => {
    if (call.ws !== ws) return
    call.ws = null
    call.ready = false
    if (!call.port) return
    if (e.code === 4001) return toTab({ type: "state", state: "elsewhere" })
    toTab({ type: "state", state: e.code === 4003 ? "off" : "offline" })
    call.retry = setTimeout(open, e.code === 4003 ? 8000 : 4000)
  }
}

function hangUp() {
  clearTimeout(call.retry)
  const ws = call.ws
  call.ws = null
  call.ready = false
  if (ws) {
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "end" }))
      ws.close()
    } catch {}
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "meet") return
  if (call.port) {
    // A newer Meet tab takes over.
    try { call.port.postMessage({ type: "state", state: "elsewhere" }) } catch {}
    call.port.disconnect()
    hangUp()
  }
  call.port = port
  call.status = {}
  port.onMessage.addListener((m) => {
    if (m.type === "pcm") {
      const ws = call.ws
      if (!ws || !call.ready || ws.readyState !== WebSocket.OPEN) return
      const pcm = fromBase64(m.data)
      const out = new Uint8Array(pcm.length + 1)
      out[0] = m.ch
      out.set(pcm, 1)
      ws.send(out)
    } else if (m.type === "hello") {
      call.title = m.title || ""
      if (call.ready) {
        send({ type: "hello", title: call.title })
        send({ type: "status", ...call.status })
        toTab({ type: "state", state: "live" })
      } else open()
    } else if (m.type === "status") {
      for (const k of ["joined", "mic"]) if (m[k] !== undefined) call.status[k] = m[k]
      send({ type: "status", ...call.status })
    } else if (m.type === "end") {
      send({ type: "end" }) // keep the connection: the notes are on their way
    }
  })
  port.onDisconnect.addListener(() => {
    if (call.port !== port) return
    call.port = null
    hangUp()
  })
})
