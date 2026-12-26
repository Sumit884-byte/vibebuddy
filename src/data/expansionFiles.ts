import type {ExpansionFile, VibeBuddySettings} from '../types/vibebuddy';

export function buildProfileSettingsJson(settings: VibeBuddySettings): string {
  const payload = {
    wake_name: settings.wakeName,
    reply_language: settings.replyLanguage === 'Auto-detect' ? null : settings.replyLanguage,
    smart_barge_in: settings.smartBargeIn,
    repeat_guard: settings.repeatGuard,
    meeting_mode: {
      enabled: settings.meetingModeEnabled,
      bypass_speaker_verification: settings.bypassSpeakerVerification,
      bypass_distant_voice_gate: settings.bypassDistantVoiceGate,
      summary_output_dir: 'profile/chats/',
    },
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
      path: 'extension/manifest.json',
      category: 'extension',
      language: 'json',
      description: 'Manifest V3 Chrome extension targeting Google Meet and Zoom Web tabs with offscreen audio capture.',
      content: `{
  "manifest_version": 3,
  "name": "VibeBuddy Meeting Mode",
  "version": "1.0.0",
  "description": "Captures 16 kHz tab audio from Google Meet and Zoom Web and streams it to local VibeBuddy Meeting Mode.",
  "permissions": ["tabCapture", "offscreen", "activeTab", "storage"],
  "host_permissions": [
    "https://meet.google.com/*",
    "https://*.zoom.us/wc/*",
    "ws://localhost:${settings.alexaPort}/*"
  ],
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "action": {
    "default_popup": "popup.html",
    "default_title": "VibeBuddy Meeting Mode"
  }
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
      description: 'Safety ignore rules keeping profile/, .env, alexa-skill/config.js, and build artifacts out of Git.',
      content: `# VibeBuddy local secrets & expansion artifacts
profile/
.env
.env.local
alexa-skill/config.js
extension/dist/
mobile/node_modules/
mobile/.expo/
`,
    },
    {
      path: 'PR_WORKFLOW.sh',
      category: 'docs',
      language: 'bash',
      description: 'Git & GitHub CLI commands to verify no secrets are staged and open the PR from alwaysalearner1234/vibebuddy.',
      content: `#!/usr/bin/env bash
set -euo pipefail

# Verify active GitHub user and clean staged files
gh auth status
git status

git checkout -b feat/meet-zoom-alexa-byok-mobile
git add extension/ alexa-skill/ vibebuddy_addons/ mobile/ README.md .gitignore
git commit -m "feat: add Meet/Zoom extension, Alexa bridge, BYOK, model recommender, and mobile app"
git push -u origin feat/meet-zoom-alexa-byok-mobile

gh pr create \\
  --repo Sumit884-byte/vibebuddy \\
  --head alwaysalearner1234:feat/meet-zoom-alexa-byok-mobile \\
  --base main \\
  --title "feat: Google Meet/Zoom Mode, Alexa Bridge, BYOK, Model Recommendations & Mobile Companion" \\
  --body "Adds Manifest V3 Meet/Zoom tabCapture extension, Basic-Auth Alexa POST /query fast path, optional BYOK provider routing, --recommend-models hardware advisor, and mobile companion scaffold."
`,
    },
  ];
}
