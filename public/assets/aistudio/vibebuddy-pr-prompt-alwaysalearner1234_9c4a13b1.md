# VibeBuddy Feature Expansion & PR Guide (`alwaysalearner1234`)

This document contains the complete, copy-pasteable prompt and Git/GitHub PR workflow for contributing **Google Meet & Zoom Meeting Mode, Alexa Integration, BYOK (Bring Your Own API Keys), Custom Model Recommendations, and a Mobile Companion App** to [`Sumit884-byte/vibebuddy`](https://github.com/Sumit884-byte/vibebuddy) from GitHub account **`alwaysalearner1234`**.

> **Security Note:** Never paste or commit Personal Access Tokens (PATs), passwords, or API keys into source files or Git commits. Authenticate locally with `gh auth login` or your local Git credential manager, and keep all personal keys inside `profile/settings.json` (which is git-ignored) or local environment variables.

---

## Step 1: Authenticate & Fork as `alwaysalearner1234`

Run these commands in your terminal before starting your coding assistant:

```bash
# 1. Authenticate GitHub CLI as alwaysalearner1234 (follow the browser/token prompt)
gh auth login

# 2. Verify active GitHub user
gh auth status

# 3. Fork and clone Sumit884-byte/vibebuddy under alwaysalearner1234
gh repo fork Sumit884-byte/vibebuddy --clone --remote
cd vibebuddy

# 4. Set local Git commit identity
git config user.name "alwaysalearner1234"
git config user.email "<your-github-email>"

# 5. Create a feature branch
git checkout -b feat/meet-zoom-alexa-byok-mobile
```

---

## Step 2: Full Coding Assistant Prompt

Copy and paste the entire prompt below into your coding assistant (Claude Code, Cursor, Copilot, etc.) inside the `vibebuddy` repository:

```markdown
You are working in a fork of `Sumit884-byte/vibebuddy` (`alwaysalearner1234/vibebuddy`) on branch `feat/meet-zoom-alexa-byok-mobile`.

Your task is to implement the six feature additions below while preserving VibeBuddy's local-first defaults (`profile/settings.json`, local Ollama `qwen3:8b`, Whisper `turbo`/`large-v3`, and Chatterbox/Kokoro TTS) and keeping existing desktop launchers (`mac/`, `scripts/`) working cleanly.

### 1. Google Meet & Zoom Meeting Mode (`extension/` + `vibebuddy.py`)
- Create a Manifest V3 Chrome extension in `extension/` using `chrome.tabCapture` (and an offscreen document) to capture 16 kHz audio from active `meet.google.com` and `zoom.us/wc/` web meeting tabs.
- Stream the captured audio over WebSocket to `vibebuddy.py` (`aiohttp` on `localhost:8765`), matching the audio protocol used in `web/src/lib/buddy.ts`.
- Add a **Meeting Mode** in `vibebuddy.py` that bypasses `sherpa-onnx` speaker verification ("Only answer my voice") and distant-voice gating for the extension audio stream so all call participants are transcribed.
- Passively buffer the live meeting transcript; only speak a Q&A reply aloud when someone says VibeBuddy's configured name, and generate a structured meeting summary with action items saved locally in `profile/chats/` when the call ends.

### 2. Alexa Integration (`alexa-skill/` + `vibebuddy.py`)
- Add a `POST /query` HTTP endpoint to the `aiohttp` server in `vibebuddy.py`, protected by HTTP Basic Auth (configured via environment variables or `profile/settings.json`).
- Route `/query` through a **fast path** (skipping long multi-step thinking) so responses return within a **5-second budget** to stay safely under Alexa's hard **8-second response timeout**.
- Add an `alexa-skill/` directory containing a Node.js Alexa Hosted Skill (`AMAZON.SearchQuery` intent) that forwards open-ended voice queries over an `ngrok` or Cloudflare Tunnel to `POST /query`, reading `RETRIEVAL_SERVICE_URL`, `RETRIEVAL_AUTH_USER`, and `RETRIEVAL_AUTH_PASS` from environment variables or a git-ignored `config.js`.

### 3. BYOK — Bring Your Own API Keys (`vibebuddy.py` + `web/src/components/settings.tsx`)
- Add a **Provider & API Keys (BYOK)** section in `web/src/components/settings.tsx` allowing users to optionally enter their own API keys (e.g., OpenAI, Anthropic, Gemini, or Groq) for LLM, STT, or TTS instead of running everything locally.
- Keep **Local (Ollama + Whisper + Chatterbox/Kokoro)** as the default. Store BYOK keys locally in `profile/settings.json` (git-ignored) and never hardcode, log, or commit them.
- Refactor LLM, STT, and TTS calls in `vibebuddy.py` behind a clean provider interface so switching between Local and BYOK works seamlessly without breaking smart barge-in, repeat guards, or reply-language locking.

### 4. Custom Model Recommendation (`vibebuddy.py` + `web/src/components/settings.tsx`)
- Add a hardware-detection helper on startup (checking Apple Silicon vs. Intel Mac vs. Windows/Linux, system RAM, and NVIDIA GPU/VRAM availability).
- Add a `--recommend-models` CLI flag alongside `--llm` and `--whisper`, plus a **Recommended Models** card in `web/src/components/settings.tsx`.
- Suggest the best local Ollama model (e.g., lighter 3B/4B models for low-RAM machines or Alexa's 5s fast-path vs. `qwen3:8b`), Whisper size (`turbo` vs. `large-v3`), and when to fall back to BYOK, with a one-click button to apply the recommended preset.

### 5. Mobile App (`mobile/`)
- Scaffold a cross-platform mobile companion app in `mobile/` (React Native / Expo or a responsive PWA sharing the UI patterns from `web/`).
- Support two connection modes:
  1. **Remote/LAN Companion:** Stream 16 kHz echo-cancelled microphone audio over WebSocket to `vibebuddy.py` running on the user's computer.
  2. **Standalone BYOK Mode:** Use the user's own API keys directly from the phone when away from their computer.
- Include the voice-reactive orb, push-to-talk / hands-free toggle, chat history, and Settings sync.

### 6. Settings UI, Build & Documentation (`web/` + `README.md`)
- Expose toggles for Meeting Mode, Alexa Bridge, BYOK providers, and Model Recommendations in `web/src/components/settings.tsx`.
- Rebuild the frontend (`cd web && npm run build`) so `web/dist` served by `vibebuddy.py` is up to date.
- Update `README.md` with setup instructions for `extension/`, `alexa-skill/`, `mobile/`, BYOK, and Model Recommendations, plus GitHub-flavored Mermaid architecture diagrams for the Core Local Pipeline, Google Meet/Zoom Extension, and Alexa Bridge.
- Ensure `.gitignore` covers `profile/`, `.env`, `alexa-skill/config.js`, and mobile/extension build artifacts so no personal keys or data are ever committed.
```

---

## Step 3: Verify, Commit & Raise the Pull Request

Once the implementation is complete and tested locally:

```bash
# 1. Check that NO personal data, tokens, or profile/ files are staged
git status

# 2. Stage and commit your changes
git add -A
git commit -m "feat: add Meet/Zoom extension, Alexa bridge, BYOK, model recommender, and mobile app"

# 3. Push branch to your fork (alwaysalearner1234/vibebuddy)
git push -u origin feat/meet-zoom-alexa-byok-mobile

# 4. Create the Pull Request against Sumit884-byte/vibebuddy
gh pr create \
  --repo Sumit884-byte/vibebuddy \
  --head alwaysalearner1234:feat/meet-zoom-alexa-byok-mobile \
  --base main \
  --title "feat: Google Meet/Zoom Mode, Alexa Bridge, BYOK, Model Recommendations & Mobile Companion" \
  --body "## Summary
- **Google Meet & Zoom Meeting Mode (\`extension/\`, \`vibebuddy.py\`):** Manifest V3 Chrome extension capturing 16 kHz tab audio over WebSocket; Meeting Mode bypasses \`sherpa-onnx\`/distant-voice filtering, answers Q&A on wake-name, and saves end-of-call summaries to \`profile/chats/\`.
- **Alexa Integration (\`alexa-skill/\`, \`vibebuddy.py\`):** Basic-Auth-protected \`POST /query\` fast path (5s timeout budget for Alexa's 8s limit) + Node.js Alexa Hosted Skill (\`AMAZON.SearchQuery\`).
- **BYOK (\`vibebuddy.py\`, \`web/src/components/settings.tsx\`):** Optional provider abstraction for OpenAI, Anthropic, Gemini, and Groq keys stored locally in \`profile/settings.json\`, keeping local models as default.
- **Custom Model Recommendations (\`vibebuddy.py\`, \`web/src/components/settings.tsx\`):** Hardware-aware model presets via \`--recommend-models\` and Settings UI.
- **Mobile Companion (\`mobile/\`):** LAN WebSocket mode + standalone BYOK mode.
- **Docs:** Updated \`README.md\` with setup instructions and Mermaid architecture diagrams.

## Verification
- [ ] Confirmed \`profile/\`, \`.env\`, and API keys are excluded from git
- [ ] Rebuilt \`web/dist\` (\`cd web && npm run build\`)
- [ ] Tested local default pipeline (\`uv run vibebuddy.py\`) with no regressions"
```
