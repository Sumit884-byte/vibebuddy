import type {ExpansionFile, VibeBuddySettings} from '../types/vibebuddy';

export function buildProfileSettingsJson(settings: VibeBuddySettings): string {
  // Exact keys matching Settings.DEFAULTS in Sumit884-byte/vibebuddy/vibebuddy.py
  const payload = {
    assistant_name: settings.wakeName,
    reply_language: settings.replyLanguage === 'Auto-detect' ? 'auto' : settings.replyLanguage,
    meeting_mode: settings.meetingModeEnabled,
    voice_lock: !settings.bypassSpeakerVerification,
    close_talk: !settings.bypassDistantVoiceGate,
    smart_interrupt: settings.smartBargeIn,
    deep_thinking: true,
    // New optional keys for this PR
    alexa_bridge: {
      enabled: settings.alexaBridgeEnabled,
      host: '127.0.0.1',
      port: settings.alexaPort,
      timeout_budget_ms: settings.alexaBudgetMs,
      auth_user_env: settings.alexaAuthUserEnv,
      auth_pass_env: settings.alexaAuthPassEnv,
    },
    providers: {
      llm: {
        provider: settings.llmProvider,
        model: settings.llmModel,
        api_key_env:
          settings.llmProvider === 'local'
            ? null
            : settings.llmProvider === 'openai'
              ? 'OPENAI_API_KEY'
              : settings.llmProvider === 'anthropic'
                ? 'ANTHROPIC_API_KEY'
                : settings.llmProvider === 'gemini'
                  ? 'GEMINI_API_KEY'
                  : 'GROQ_API_KEY',
      },
      stt: {
        provider: settings.sttProvider,
        whisper_size: settings.whisperSize,
      },
      tts: {
        provider: settings.ttsProvider,
      },
    },
    mobile: {
      default_mode: settings.mobileConnectionMode,
      lan_ws_url: settings.mobileLanEndpoint,
      hands_free: settings.mobileHandsFree,
    },
  };

  return JSON.stringify(payload, null, 2);
}

export function getExpansionFiles(settings: VibeBuddySettings): ExpansionFile[] {
  return [
    {
      path: 'extension/manifest.patch.json',
      category: 'extension',
      language: 'json',
      description: 'Patches upstream extension/manifest.json (which already supports Google Meet) to also match Zoom Web (zoom.us/wc/*).',
      content: `{
  "manifest_version": 3,
  "name": "VibeBuddy for Google Meet & Zoom",
  "version": "0.2.0",
  "description": "Brings your local VibeBuddy assistant into Google Meet and Zoom Web: live notes, answers when you say its name, and a summary when the call ends.",
  "icons": { "128": "icon128.png" },
  "background": { "service_worker": "background.js" },
  "host_permissions": ["http://127.0.0.1/*", "http://localhost/*"],
  "permissions": ["storage"],
  "content_scripts": [
    {
      "matches": ["https://meet.google.com/*", "https://*.zoom.us/wc/*"],
      "js": ["page.js"],
      "run_at": "document_start",
      "world": "MAIN"
    },
    {
      "matches": ["https://meet.google.com/*", "https://*.zoom.us/wc/*"],
      "js": ["bridge.js"],
      "run_at": "document_start"
    }
  ]
}
`,
    },
    {
      path: 'extension/background.js',
      category: 'extension',
      language: 'javascript',
      description: 'Service worker managing tabCapture stream IDs and forwarding lifecycle controls to the offscreen document.',
      content: `const OFFSCREEN_URL = "offscreen.html";
const DEFAULT_WS_URL = "ws://localhost:${settings.alexaPort}/ws?mode=meeting";

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existing.length > 0) return;

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA"],
    justification: "Capture 16 kHz meeting audio from Google Meet or Zoom Web tab.",
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "START_MEETING_CAPTURE") {
    (async () => {
      try {
        await ensureOffscreenDocument();
        const streamId = await chrome.tabCapture.getMediaStreamId({
          targetTabId: msg.tabId,
        });
        await chrome.runtime.sendMessage({
          type: "OFFSCREEN_START",
          streamId,
          wsUrl: msg.wsUrl || DEFAULT_WS_URL,
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === "STOP_MEETING_CAPTURE") {
    chrome.runtime.sendMessage({ type: "OFFSCREEN_STOP" });
    sendResponse({ ok: true });
  }
});
`,
    },
    {
      path: 'extension/offscreen.js',
      category: 'extension',
      language: 'javascript',
      description: 'Resamples tab audio to 16 kHz mono PCM16 and streams chunks over WebSocket matching web/src/lib/buddy.ts.',
      content: `let ws = null;
let audioCtx = null;
let mediaStream = null;
let processor = null;

function floatTo16BitPCM(float32) {
  const pcm = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm;
}

async function startCapture(streamId, wsUrl) {
  await stopCapture();
  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  audioCtx = new AudioContext({ sampleRate: 16000 });
  const source = audioCtx.createMediaStreamSource(mediaStream);
  // Keep call audio audible in speakers
  source.connect(audioCtx.destination);

  ws = new WebSocket(wsUrl);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "session_start", mode: "meeting" }));
  };

  processor = audioCtx.createScriptProcessor(4096, 1, 1);
  source.connect(processor);
  processor.connect(audioCtx.destination);
  processor.onaudioprocess = (event) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const pcm = floatTo16BitPCM(event.inputBuffer.getChannelData(0));
    ws.send(pcm.buffer);
  };
}

async function stopCapture() {
  if (processor) {
    processor.disconnect();
    processor = null;
  }
  if (ws) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "meeting_end" }));
    }
    ws.close();
    ws = null;
  }
  if (audioCtx) {
    await audioCtx.close();
    audioCtx = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "OFFSCREEN_START") {
    startCapture(msg.streamId, msg.wsUrl).catch(console.error);
  } else if (msg.type === "OFFSCREEN_STOP") {
    stopCapture().catch(console.error);
  }
});
`,
    },
    {
      path: 'extension/offscreen.html',
      category: 'extension',
      language: 'html',
      description: 'Offscreen host document required by Manifest V3 to run tabCapture audio resampling.',
      content: `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>VibeBuddy Audio Capture</title></head>
  <body><script src="offscreen.js"></script></body>
</html>
`,
    },
    {
      path: 'extension/popup.html',
      category: 'extension',
      language: 'html',
      description: 'Minimal toolbar popup to start or stop streaming the active Meet or Zoom tab to localhost.',
      content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>VibeBuddy Meeting Mode</title>
    <style>
      body { font-family: system-ui, sans-serif; width: 240px; padding: 14px; margin: 0; }
      button { width: 100%; padding: 8px 12px; border-radius: 6px; border: 1px solid #cbd5e1; cursor: pointer; font-weight: 500; }
      button.primary { background: #0f172a; color: #fff; border-color: #0f172a; }
      p { font-size: 12px; color: #475569; margin: 8px 0 12px; }
    </style>
  </head>
  <body>
    <strong>VibeBuddy Meeting Mode</strong>
    <p>Streams 16 kHz tab audio to <code>ws://127.0.0.1:${settings.alexaPort}</code>.</p>
    <button id="start" class="primary">Start capturing tab</button>
    <button id="stop" style="margin-top:8px;">Stop &amp; summarize</button>
    <script src="popup.js"></script>
  </body>
</html>
`,
    },
    {
      path: 'extension/popup.js',
      category: 'extension',
      language: 'javascript',
      description: 'Wires popup start/stop buttons to background service worker messages.',
      content: `document.getElementById("start").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  await chrome.runtime.sendMessage({
    type: "START_MEETING_CAPTURE",
    tabId: tab.id,
    wsUrl: "ws://127.0.0.1:${settings.alexaPort}/ws?mode=meeting",
  });
});

document.getElementById("stop").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "STOP_MEETING_CAPTURE" });
});
`,
    },
    {
      path: 'alexa-skill/index.js',
      category: 'alexa-skill',
      language: 'javascript',
      description: 'Node.js Alexa Hosted Skill forwarding AMAZON.SearchQuery voice prompts to VibeBuddy POST /query with Basic Auth.',
      content: `const Alexa = require("ask-sdk-core");

const RETRIEVAL_SERVICE_URL = process.env.RETRIEVAL_SERVICE_URL;
const RETRIEVAL_AUTH_USER = process.env.${settings.alexaAuthUserEnv};
const RETRIEVAL_AUTH_PASS = process.env.${settings.alexaAuthPassEnv};

async function askVibeBuddy(query) {
  if (!RETRIEVAL_SERVICE_URL) {
    throw new Error("Missing RETRIEVAL_SERVICE_URL environment variable.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ${settings.alexaBudgetMs});

  const headers = { "Content-Type": "application/json" };
  if (RETRIEVAL_AUTH_USER && RETRIEVAL_AUTH_PASS) {
    const token = Buffer.from(\`\${RETRIEVAL_AUTH_USER}:\${RETRIEVAL_AUTH_PASS}\`).toString("base64");
    headers.Authorization = \`Basic \${token}\`;
  }

  try {
    const res = await fetch(\`\${RETRIEVAL_SERVICE_URL.replace(/\\/$/, "")}/query\`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, source: "alexa" }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(\`Upstream returned \${res.status}\`);
    }
    const data = await res.json();
    return data.outputSpeech || data.answer || "I did not get a response.";
  } finally {
    clearTimeout(timeout);
  }
}

const QueryIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === "AskVibeBuddyIntent"
    );
  },
  async handle(handlerInput) {
    const query = Alexa.getSlotValue(handlerInput.requestEnvelope, "query") || "";
    try {
      const reply = await askVibeBuddy(query);
      return handlerInput.responseBuilder
        .speak(reply)
        .reprompt("Anything else you want to ask?")
        .getResponse();
    } catch (err) {
      const fallback = "Your VibeBuddy host did not reply within the 5-second fast path.";
      return handlerInput.responseBuilder.speak(fallback).getResponse();
    }
  },
};

exports.handler = Alexa.SkillBuilders.custom()
  .addRequestHandlers(QueryIntentHandler)
  .lambda();
`,
    },
    {
      path: 'alexa-skill/config.example.js',
      category: 'alexa-skill',
      language: 'javascript',
      description: 'Template for git-ignored alexa-skill/config.js when not using Alexa Hosted Skill env vars.',
      content: `// Copy to alexa-skill/config.js (git-ignored). Never commit real credentials.
module.exports = {
  RETRIEVAL_SERVICE_URL: "https://<your-ngrok-or-cloudflare-tunnel>",
  ${settings.alexaAuthUserEnv}: "<basic-auth-user>",
  ${settings.alexaAuthPassEnv}: "<basic-auth-password>",
};
`,
    },
    {
      path: 'alexa-skill/package.json',
      category: 'alexa-skill',
      language: 'json',
      description: 'Minimal Node.js dependencies for the Alexa Hosted Skill.',
      content: `{
  "name": "vibebuddy-alexa-skill",
  "version": "1.0.0",
  "private": true,
  "main": "index.js",
  "dependencies": {
    "ask-sdk-core": "^2.14.0"
  }
}
`,
    },
    {
      path: 'mobile/package.json',
      category: 'mobile',
      language: 'json',
      description: 'Expo / React Native companion scaffold manifest inside mobile/ (separate from web/).',
      content: `{
  "name": "vibebuddy-mobile",
  "version": "1.0.0",
  "private": true,
  "main": "App.tsx",
  "scripts": {
    "start": "expo start"
  },
  "dependencies": {
    "expo": "~52.0.0",
    "react": "18.3.1",
    "react-native": "0.76.5"
  }
}
`,
    },
    {
      path: 'mobile/App.tsx',
      category: 'mobile',
      language: 'tsx',
      description: 'Minimal cross-platform mobile companion supporting LAN WebSocket mode and opt-in BYOK mode.',
      content: `import React, { useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from "react-native";

export default function App() {
  const [mode, setMode] = useState<"lan" | "byok">("${settings.mobileConnectionMode === 'standalone' ? 'byok' : 'lan'}");
  const [wsUrl, setWsUrl] = useState("${settings.mobileLanEndpoint}");
  const [handsFree, setHandsFree] = useState(${settings.mobileHandsFree ? 'true' : 'false'});

  return (
    <SafeAreaView style={styles.container}>
      <Text style={styles.title}>${settings.wakeName}</Text>
      <Text style={styles.subtitle}>
        {mode === "lan" ? "LAN WebSocket -> local vibebuddy.py" : "Standalone BYOK (device env)"}
      </Text>
      <View style={styles.row}>
        <Pressable style={[styles.tab, mode === "lan" && styles.tabActive]} onPress={() => setMode("lan")}>
          <Text style={mode === "lan" ? styles.tabTextActive : styles.tabText}>LAN Mode</Text>
        </Pressable>
        <Pressable style={[styles.tab, mode === "byok" && styles.tabActive]} onPress={() => setMode("byok")}>
          <Text style={mode === "byok" ? styles.tabTextActive : styles.tabText}>BYOK Mode</Text>
        </Pressable>
      </View>
      {mode === "lan" && (
        <TextInput style={styles.input} value={wsUrl} onChangeText={setWsUrl} autoCapitalize="none" />
      )}
      <Pressable style={styles.ptt} onPress={() => setHandsFree((v) => !v)}>
        <Text style={styles.pttText}>{handsFree ? "Hands-free active" : "Push to talk"}</Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: "#F7F8FA" },
  title: { fontSize: 28, fontWeight: "700", color: "#0F172A", textAlign: "center" },
  subtitle: { fontSize: 13, color: "#475569", textAlign: "center", marginTop: 6, marginBottom: 20 },
  row: { flexDirection: "row", gap: 8, marginBottom: 16 },
  tab: { flex: 1, paddingVertical: 10, borderRadius: 8, backgroundColor: "#E2E8F0", alignItems: "center" },
  tabActive: { backgroundColor: "#0F172A" },
  tabText: { color: "#0F172A", fontWeight: "600" },
  tabTextActive: { color: "#FFFFFF", fontWeight: "600" },
  input: { borderWidth: 1, borderColor: "#CBD5E1", borderRadius: 8, padding: 12, backgroundColor: "#FFF", marginBottom: 16 },
  ptt: { paddingVertical: 14, borderRadius: 10, backgroundColor: "#2563EB", alignItems: "center" },
  pttText: { color: "#FFFFFF", fontWeight: "600" },
});
`,
    },
    {
      path: 'vibebuddy_addons/providers.py',
      category: 'python',
      language: 'python',
      description: 'Clean provider abstraction keeping local Ollama + Whisper + Kokoro/Chatterbox as default with optional BYOK env vars.',
      content: `from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Protocol


class LLMProvider(Protocol):
    async def generate(self, prompt: str, *, system: str, fast_path: bool = False) -> str: ...


@dataclass(frozen=True)
class ProviderConfig:
    llm_provider: str = "local"
    llm_model: str = "${settings.llmModel}"
    stt_provider: str = "${settings.sttProvider}"
    whisper_size: str = "${settings.whisperSize}"
    tts_provider: str = "${settings.ttsProvider}"


def resolve_secret(env_name: str | None) -> str | None:
    """Read optional BYOK credentials strictly from environment variables."""
    if not env_name:
        return None
    value = os.environ.get(env_name, "").strip()
    return value or None


def build_llm_provider(cfg: ProviderConfig) -> dict[str, object]:
    """Return runtime config without ever logging secret values."""
    env_map = {
        "openai": "OPENAI_API_KEY",
        "anthropic": "ANTHROPIC_API_KEY",
        "gemini": "GEMINI_API_KEY",
        "groq": "GROQ_API_KEY",
    }
    if cfg.llm_provider == "local":
        return {"mode": "local", "base_url": "http://localhost:11434", "model": cfg.llm_model}

    env_name = env_map.get(cfg.llm_provider)
    has_key = resolve_secret(env_name) is not None
    if not has_key:
        raise RuntimeError(
            f"Provider '{cfg.llm_provider}' requires environment variable {env_name}."
        )
    return {"mode": "byok", "provider": cfg.llm_provider, "model": cfg.llm_model}
`,
    },
    {
      path: 'vibebuddy_addons/hardware.py',
      category: 'python',
      language: 'python',
      description: 'Hardware-detection helper backing the --recommend-models CLI flag and Settings UI.',
      content: `from __future__ import annotations

import platform
import shutil
import subprocess
from dataclasses import dataclass


@dataclass(frozen=True)
class HardwareReport:
    os_name: str
    arch: str
    is_apple_silicon: bool
    ram_gb: int
    nvidia_vram_gb: int


def detect_nvidia_vram_gb() -> int:
    if not shutil.which("nvidia-smi"):
        return 0
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=2,
        )
        first = out.strip().splitlines()[0]
        return max(0, int(first) // 1024)
    except Exception:
        return 0


def recommend_preset(report: HardwareReport) -> dict[str, str | bool]:
    if report.nvidia_vram_gb >= 24:
        return {"llm": "qwen2.5:14b", "whisper": "large-v3", "tts": "chatterbox", "byok": False}
    if report.nvidia_vram_gb >= 8 or (report.is_apple_silicon and report.ram_gb >= 16):
        return {"llm": "qwen3:8b", "whisper": "turbo", "tts": "kokoro", "byok": False}
    if report.ram_gb >= 16:
        return {"llm": "qwen3:4b", "whisper": "turbo", "tts": "kokoro", "byok": True}
    return {"llm": "llama3.2:3b", "whisper": "small", "tts": "kokoro", "byok": True}


if __name__ == "__main__":
    arch = platform.machine()
    sample = HardwareReport(
        os_name=platform.system(),
        arch=arch,
        is_apple_silicon=platform.system() == "Darwin" and arch == "arm64",
        ram_gb=16,
        nvidia_vram_gb=detect_nvidia_vram_gb(),
    )
    print(recommend_preset(sample))
`,
    },
    {
      path: 'vibebuddy_addons/meeting_mode.py',
      category: 'python',
      language: 'python',
      description: 'Meeting Mode transcript buffer, wake-name detector, and profile/chats/ markdown summary writer.',
      content: `from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path


@dataclass
class MeetingSession:
    wake_name: str = "${settings.wakeName}"
    bypass_speaker_verification: bool = True
    bypass_distant_voice_gate: bool = True
    lines: list[tuple[str, str, str]] = field(default_factory=list)

    def append(self, speaker: str, text: str) -> bool:
        stamp = datetime.now().strftime("%H:%M:%S")
        self.lines.append((stamp, speaker, text))
        return self.wake_name.lower() in text.lower()

    def transcript_text(self) -> str:
        return "\\n".join(f"[{ts}] {spk}: {txt}" for ts, spk, txt in self.lines)

    def save_summary_markdown(self, summary_md: str, out_dir: str = "profile/chats") -> Path:
        target = Path(out_dir)
        target.mkdir(parents=True, exist_ok=True)
        fname = f"meeting-{datetime.now().strftime('%Y%m%d-%H%M%S')}.md"
        path = target / fname
        path.write_text(summary_md, encoding="utf-8")
        return path
`,
    },
    {
      path: 'vibebuddy_addons/alexa_endpoint.py',
      category: 'python',
      language: 'python',
      description: 'aiohttp POST /query handler enforcing HTTP Basic Auth and a strict 5-second fast-path timeout budget.',
      content: `from __future__ import annotations

import asyncio
import base64
import hmac
import os
from aiohttp import web


def _authorized(request: web.Request) -> bool:
    user = os.environ.get("${settings.alexaAuthUserEnv}", "")
    pwd = os.environ.get("${settings.alexaAuthPassEnv}", "")
    if not user or not pwd:
        return False
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Basic "):
        return False
    try:
        decoded = base64.b64decode(auth[6:]).decode("utf-8")
        req_user, req_pwd = decoded.split(":", 1)
    except Exception:
        return False
    return hmac.compare_digest(req_user, user) and hmac.compare_digest(req_pwd, pwd)


async def handle_alexa_query(request: web.Request, run_fast_llm) -> web.Response:
    if not _authorized(request):
        return web.json_response(
            {"error": "Unauthorized"},
            status=401,
            headers={"WWW-Authenticate": 'Basic realm="VibeBuddy"'},
        )
    payload = await request.json()
    query = str(payload.get("query", "")).strip()
    if not query:
        return web.json_response({"error": "Missing query"}, status=400)

    try:
        answer = await asyncio.wait_for(
            run_fast_llm(query, fast_path=True),
            timeout=${(settings.alexaBudgetMs / 1000).toFixed(1)},
        )
    except asyncio.TimeoutError:
        return web.json_response(
            {"error": "Fast-path exceeded ${settings.alexaBudgetMs}ms budget"},
            status=504,
        )

    return web.json_response({"outputSpeech": answer, "answer": answer})


def localhost_bind_args(port: int = ${settings.alexaPort}, allow_lan: bool = False) -> dict[str, object]:
    """Bind strictly to 127.0.0.1 by default; LAN exposure requires explicit opt-in."""
    return {"host": "0.0.0.0" if allow_lan else "127.0.0.1", "port": port}
`,
    },
    {
      path: 'profile/settings.example.json',
      category: 'docs',
      language: 'json',
      description: 'Generated from your current Settings & BYOK configuration (git-ignored once copied to profile/settings.json).',
      content: buildProfileSettingsJson(settings),
    },
    {
      path: '.gitignore.patch',
      category: 'docs',
      language: 'plaintext',
      description: 'APPEND ONLY — preserves VibeBuddy privacy ignores (profile/, models/, .venv/) and ignores new artifacts.',
      content: `# APPEND these lines to the existing .gitignore in Sumit884-byte/vibebuddy.
# Do NOT replace existing lines (keep profile/, models/, .venv/ ignored!).
profile/
models/
.venv/
__pycache__/
*.pyc
.env
.env.local
alexa-skill/config.js
extension/dist/
mobile/node_modules/
mobile/.expo/
`,
    },
    {
      path: 'INTEGRATION_NOTES.md',
      category: 'docs',
      language: 'markdown',
      description: 'Exact line-referenced hooks against Sumit884-byte/vibebuddy commit 84cb1b50 (meeting.py, extension/, vibebuddy.py lines 261-3305).',
      content: `# Integrating into Sumit884-byte/vibebuddy (Verified against commit 84cb1b50)

Upstream **already includes**:
- \`meeting.py\` (Google Meet transcript, wake-name replies, markdown notes)
- \`extension/\` (Manifest V3 \`page.js\` + \`bridge.js\` + \`background.js\` streaming to \`/meet\`)
- \`vibebuddy.py\` aiohttp server bound to \`127.0.0.1:8765\` (\`/ws\` and \`/meet\`, lines 3222–3305)
- \`.gitignore\` entries for \`.venv/\`, \`__pycache__/\`, \`*.pyc\`, \`models/\`, \`profile/\`, \`web/dist/\`, \`web/node_modules/\`, \`mac/.build/\`

## Exact additive edits for a mergeable PR
1. **Zoom Web support (\`extension/manifest.json\`):** Merge \`extension/manifest.patch.json\` to add \`https://*.zoom.us/wc/*\` alongside \`https://meet.google.com/*\`. Keep upstream \`page.js\` / \`bridge.js\` / \`/meet\` protocol intact.
2. **Alexa fast path (\`vibebuddy.py\` lines 3222–3225):**
   - Register \`app.router.add_post("/query", lambda req: handle_alexa_query(req, ...))\` using \`vibebuddy_addons/alexa_endpoint.py\`.
   - Keep \`web.TCPSite(runner, "127.0.0.1", args.port)\` (line 3305) as default; add an opt-in \`--host\` CLI flag only for users explicitly enabling LAN mobile mode.
3. **BYOK & Model Advisor (\`vibebuddy.py\` lines 261–3272):**
   - Add \`alexa_bridge\`, \`providers\`, and \`mobile\` defaults to \`Settings.DEFAULTS\` (preserve \`assistant_name\`, \`meeting_mode\`, \`voice_lock\`, \`close_talk\`, \`smart_interrupt\`, \`reply_language\`).
   - Add \`--recommend-models\` flag calling \`vibebuddy_addons/hardware.py\`.
   - Add optional provider toggles inside existing \`web/src/components/settings.tsx\` and rebuild \`cd web && npm run build\`.
4. **Preserve upstream \`README.md\` and \`.gitignore\`:** Append new docs at the bottom of \`README.md\` (keep logo, screenshots, download buttons, install guide) and append only \`.env\`, \`alexa-skill/config.js\`, \`mobile/node_modules/\`, and \`mobile/.expo/\` to \`.gitignore\`.
5. **Do NOT commit AI Studio files:** Never add root \`package.json\`, \`index.html\`, \`src/\`, \`server.ts\`, \`metadata.json\`, or \`public/assets/aistudio/\`.
`,
    },
    {
      path: 'PR_WORKFLOW.sh',
      category: 'docs',
      language: 'bash',
      description: 'Safe PR script verifying no AI Studio leftovers, secrets, or overwritten README/.gitignore entries are staged.',
      content: `#!/usr/bin/env bash
set -euo pipefail

# Run inside your LOCAL clone of alwaysalearner1234/vibebuddy (forked from Sumit884-byte/vibebuddy).
# NEVER push an AI Studio wrapper repo directly on top of VibeBuddy.

for forbidden in metadata.json server.ts public/assets/aistudio; do
  if [ -e "$forbidden" ]; then
    echo "ERROR: Found AI Studio leftover '$forbidden'. Remove it before committing."
    exit 1
  fi
done

for required_ignore in "profile/" "models/" ".venv/"; do
  if ! grep -qxF "$required_ignore" .gitignore; then
    echo "ERROR: .gitignore is missing '$required_ignore' — aborting to protect user data."
    exit 1
  fi
done

gh auth status
git checkout -b feat/meet-zoom-alexa-byok-mobile
git add extension/ alexa-skill/ vibebuddy_addons/ mobile/ vibebuddy.py web/ README.md .gitignore
git status

echo "Review git status above (confirm NO profile/, models/, .venv/, .env, or AI Studio files), then commit and open your PR."
`,
    },
  ];
}

