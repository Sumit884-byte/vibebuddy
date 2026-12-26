# VibeBuddy

<p align="center">
  <img src="scripts/icon.png" width="120" alt="VibeBuddy logo: a glowing orb">
</p>

<p align="center">
  <a href="https://github.com/Sumit884-byte/vibebuddy/releases/latest/download/VibeBuddy-macOS.dmg"><img alt="Download for macOS" src="https://img.shields.io/badge/macOS-Download-8b5cf6?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/Sumit884-byte/vibebuddy/releases/latest/download/VibeBuddy-Windows.zip"><img alt="Download for Windows" src="https://img.shields.io/badge/Windows-Download-0078D4?style=for-the-badge&logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxwYXRoIGQ9Ik0wIDMuNCA5LjggMnY5LjVIMHpNMTEgMS44IDI0IDB2MTEuNEgxMXpNMCAxMi42aDkuOFYyMkwwIDIwLjZ6TTExIDEyLjZoMTNWMjRsLTEzLTEuOHoiLz48L3N2Zz4="></a>
  <a href="https://github.com/Sumit884-byte/vibebuddy/releases/latest/download/VibeBuddy-Linux.tar.gz"><img alt="Download for Linux" src="https://img.shields.io/badge/Linux-Download-f59e0b?style=for-the-badge&logo=linux&logoColor=white"></a>
  <a href="https://github.com/Sumit884-byte/vibebuddy/archive/refs/heads/main.zip"><img alt="Download the source as a zip" src="https://img.shields.io/badge/Source-.zip-334155?style=for-the-badge&logo=github&logoColor=white"></a>
</p>

A voice assistant that runs on your own computer: macOS, Windows or Linux. You name it whatever you like. It's always listening, so you just talk, and you can talk over it at any time. It speaks Hindi, Hinglish, English and other languages, learns your voice and your words, and can search the web. It comes as a desktop app with a shadcn/ui + Magic UI interface.

![VibeBuddy: the voice orb, with a chat showing a live weather lookup and a thought-through answer](docs/screenshots/chat.png)

![VibeBuddy architecture: mic, speech detection, speaker ID, Whisper, Qwen3 8B with tools, voice, speakers; only web search, weather and the update check go online](docs/architecture.png)

Everything runs on your computer except web search (Yahoo, Bing, Google and others through `ddgs`), weather (Open-Meteo, no key needed) and, in downloaded copies, a once-a-day check for a new version (one request to GitHub, which you can switch off).

## Screenshots

| Settings | Chats |
|---|---|
| ![Settings → Features, with a switch for every feature](docs/screenshots/settings.png) | ![Chats: every conversation saved, ready to reopen](docs/screenshots/chats.png) |

For hard questions it reasons first. You can open the reasoning to see how it got there:

<img src="docs/screenshots/thinking.png" alt="The Thought it through card, opened, showing the assistant working out a savings question step by step" width="520">

## Download

Get the app for your computer from the [latest release](https://github.com/Sumit884-byte/vibebuddy/releases/latest). Every version needs [Ollama](https://ollama.com) installed and running. The first start downloads the speech and language models (a few GB), so give it a few minutes.

| | Download | How to install |
|---|---|---|
| **macOS** (Apple Silicon, macOS 14+) | [VibeBuddy-macOS.dmg](https://github.com/Sumit884-byte/vibebuddy/releases/latest/download/VibeBuddy-macOS.dmg) | Drag VibeBuddy into Applications. It isn't notarized by Apple yet, so the first time, right-click it and choose **Open**. On first launch it sets itself up in `~/Library/Application Support/VibeBuddy`. |
| **Windows** 10/11 | [VibeBuddy-Windows.zip](https://github.com/Sumit884-byte/vibebuddy/releases/latest/download/VibeBuddy-Windows.zip) | Unzip, then double-click **Install VibeBuddy.cmd**. It installs to `%LOCALAPPDATA%\Programs\VibeBuddy` and adds Start Menu and Desktop shortcuts. |
| **Linux** | [VibeBuddy-Linux.tar.gz](https://github.com/Sumit884-byte/vibebuddy/releases/latest/download/VibeBuddy-Linux.tar.gz) | `tar -xzf VibeBuddy-Linux.tar.gz && ./VibeBuddy/install.sh`. It installs to `~/.local/share/vibebuddy/app` and adds VibeBuddy to your app menu. |

The Windows and Linux installers fetch [uv](https://docs.astral.sh/uv/) if it's missing and pull the `qwen3:8b` model when Ollama is installed. Afterwards you can delete the download.

## Run from source

You need [uv](https://docs.astral.sh/uv/), [Node.js](https://nodejs.org) 20+ and [Ollama](https://ollama.com) with the model pulled (`ollama pull qwen3:8b`). The speech models download on first start.

### Windows

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install_windows.ps1   # add -Desktop for a desktop shortcut too
```

It installs everything and adds **VibeBuddy** to the Start Menu. It opens in its own Edge window (Chrome works too). Allow the microphone the first time. An NVIDIA GPU makes hearing faster, but the CPU works. Logs go to `%LOCALAPPDATA%\VibeBuddy\Logs`.

### Linux

```sh
./scripts/install_linux.sh
```

It installs everything and adds **VibeBuddy** to your app menu. It opens in its own Chrome, Chromium, Edge or Brave window, or in your default browser if none of these is installed. Logs go to `~/.local/state/vibebuddy`.

On both, closing the window stops VibeBuddy. You can also run it with `uv run app.py`.

### macOS

The native Mac app is recommended:

```sh
./scripts/make_native_app.sh --install   # builds the SwiftUI app in mac/ and installs it to /Applications
```

`./scripts/make_native_app.sh --release 1.0.0` builds the shareable `dist/VibeBuddy-macOS.dmg` instead. That app carries its own engine and doesn't need this folder. Pushing a `v*` tag builds all three downloads with GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)), installs the Windows and Linux ones on real machines as a test, and attaches them to the release.

A native Swift app that shows the same interface as the browser version, so it looks identical. It adds a menu-bar icon (it keeps listening when you close the window), a global mute shortcut (⌃⌥Space), and Start at Login. It starts the Python engine (`vibebuddy.py`) itself, so features, settings and chats are shared with the web UI. It needs only the Xcode Command Line Tools to build. Ollama must be running; allow microphone access when macOS asks.

#### Web-view Mac app

```sh
./scripts/make_mac_app.sh --install      # the older window around the web UI
```

Both apps run this folder in place, so Python changes apply the next time you open them. Rebuild the native app after changing `mac/`, or if you move the folder. Logs go to `~/Library/Logs/VibeBuddy/server.log`.

### In a browser

```sh
uv run vibebuddy.py        # opens http://localhost:8765
```

## Features

Every feature has a switch under **Settings → Features**:

| Switch | What it does |
|---|---|
| Web search | Asks several search engines at once and uses whichever answer first with relevant results. Engines that keep failing are rested for a while. Questions about news, current office holders, prices, scores and releases are looked up *before* it answers, so it doesn't answer from out-of-date memory |
| Read the top pages | Opens the best results and keeps the paragraphs that match your question, instead of relying on snippets |
| Live weather | Current weather and a 3-day forecast from Open-Meteo. Set a home city under Settings → You for "what's the weather?" |
| Expressive voice | Laughs, chuckles, sighs and gasps, and moods (happy, angry, sarcastic, surprised, whispering, sad) in the voice you picked. The assistant decides when: it laughs at jokes, sighs at being asked again, and gets angry if you're rude, then calms down. English uses Chatterbox Turbo's tags, and Hindi and other languages use Chatterbox multilingual's emotion intensity. Apple Silicon Macs only; the first start downloads about 2 GB, and Kokoro speaks until it's ready. Elsewhere, or with the switch off, Kokoro speaks as before |
| Think deeply | For hard questions (why and how, comparisons, “should I…”, maths and word problems, plans) or when you say “think carefully” or “soch ke batao”, qwen3 reasons step by step before it answers. The reasoning shows live in a folding **Thinking…** card. After 40 seconds it stops and answers with what it has worked out. Simple questions skip this and stay fast |
| Math with code | For sums, percentages, tips and bill splits, interest, unit conversions, dates and ages, or statistics, it writes a few lines of Python, runs them and tells you the answer, so the numbers are exact. A card in the chat shows the code and its result. The code only gets maths modules (math, statistics, fractions, decimal, datetime…), is checked before it runs, and runs in a separate Python process with a time limit and no file access (see `mathcode.py`) |
| AI cleanup of what it heard | Before answering, the AI reads Whisper's transcript alongside the conversation and fixes sound-alike mistakes ("trending depots" → "trending repos", "whether" → "weather"), ums, stutters and punctuation. It keeps your wording, slang and language, Hinglish included, and falls back to the raw transcript if the fix looks like a different message. It adds about half a second; switch it off in Settings → Your voice & hearing |
| Role-play | Say “act like a Japanese girl”, “be a grumpy pirate” or anything else, and it becomes that character: it invents a name and life story, picks a matching voice (Japanese, British, American, Indian, Spanish, French and more), stays in character, and its mood and habits change a little every turn so it doesn't feel scripted. A badge shows who it's playing; say “be yourself again” or press × to stop. Each chat remembers its character. Characters are always adults and it stays non-sexual |
| “Let me look that up” | Says something while searching, and “Hmm, let me think” while thinking |
| Google Meet | Turn it on in Settings and install the browser extension in [`extension/`](extension/README.md), and it sits in your Google Meet calls: it says hello so everyone knows an AI is listening, keeps a live transcript, answers out loud when someone says its name (“Buddy, what did we decide about the launch?”), and when the call ends saves notes with a summary, decisions and action items as a chat you can open and ask about. Off by default |
| Personality | Warm and playful, with opinions and favourites, and consistent about what it said earlier. Off: a neutral assistant |
| Greeting | Says hi when you press Start |
| Your assistant's name | Call it anything (**Settings → Features**, top). It answers to that name, introduces itself with it, and saying the name while it talks stops it. New installs start as “Buddy” |
| Learn words by voice | “Buddy, remember the name …” (use your assistant's name) saves the word |
| Interrupt by talking | Talk while it's speaking to cut it off |
| Smart interruptions | Pauses first, then carries on if it was just “mm-hmm”, “haan”, a cough or noise. Borrowed from LiveKit's false-interruption handling and Pipecat's minimum-words rule |
| Dynamic listening | No fixed pause before it answers. As soon as you pause, Whisper transcribes what you said so far in the background. If it reads as finished, the turn ends at once; if you trail off ("…and", "because", "matlab"), it waits up to 1.6 s; otherwise it uses a pause learned from how you talk. The early transcript is reused, so it isn't transcribed twice. In tests, the text was ready for the AI 350–470 ms after you stopped talking (900 ms for Hindi), against 1.0–1.1 s with a fixed 700 ms pause, and a 0.7–1 s mid-sentence pause no longer cut you off |
| Update notices | Downloaded copies check GitHub once a day for a new release. If there is one, a banner says so, with a Download button for your computer's file and a link to what's new. It never downloads or installs anything by itself: install the new file over the old one and your models, chats and settings stay. Switch it off in Settings → Features (“Tell me about updates”) |
| Bengali | A native Bengali voice: [tiny-swara](https://huggingface.co/Xeven7/tiny-swara) (Apache-2.0, 8 MB, downloaded the first time it's needed) reads Bengali sentences, English words included, in a female or male voice to match yours. Before, Kokoro read Bengali with a Hindi voice. qwen3:8b also writes Bengali poorly, so for Bengali, Tamil, Telugu, Marathi, Gujarati, Punjabi, Kannada, Malayalam and Odia it switches every model call to `gpt-oss:20b` if you've installed it (`ollama pull gpt-oss:20b`, 13 GB); otherwise it stays on qwen3:8b. The switch is in Settings → Features → Language |
| Indian pronunciation | Hindi words and Indian names are written in Devanagari, so the voice says them with an Indian accent |
| Only answer my voice | Once it has learned your voice, it ignores other people, the TV and videos |
| Keep learning my voice | Updates your voice print slightly each time it clearly hears you |
| Ignore background noise | Silero VAD (the speech detector LiveKit and Pipecat use) must agree with webrtcvad before a sound counts as speech, so fans, traffic, keyboards and bangs never start a turn |
| Remember our conversations | Every chat is saved in full as a file in `profile/chats/`. **Chats** (top right) lists them to reopen or delete, and **New chat** starts fresh. VibeBuddy gives the model the last 10 exchanges of the open chat. Off: new chats aren't saved |
| Understands follow-ups | Before a live lookup, a follow-up is rewritten into a complete question using the conversation (as Perplexica does), which also fixes misheard words ("depot" after talking about GitHub becomes "repo"). Whisper also gets the last thing said as a hint |
| GitHub trending | "Which repos are trending?" reads github.com/trending directly, so the assistant names real repos instead of "best repos" list articles |
| Ignore distant voices | You talk close to the mic, so you are louder than the room. VibeBuddy learns your level and the room's (chatter, TV) and skips voices much quieter than you or barely above the room. The browser's auto-gain is off so this difference survives |
| Ignore yawns and noises | Drops sighs, coughs, laughs and the made-up sentences Whisper produces from them, using Whisper's own confidence and a check for languages you never speak (short words are retried in your usual language first), and transcripts that loop ("13, 13, 13"). Also applied when you talk over the assistant |
| Re-check when misheard | Repeat yourself or say “you misheard” / “galat suna”, and it re-listens with Whisper large-v3 |
| Upgrade hearing automatically | After 3 corrections in one language, it uses large-v3 for that language from then on |

Other settings and behaviour:
- **Reply length** is decided by the assistant: a word or two for “thanks”, a sentence for a quick fact, several for an explanation, story or advice, and more when you ask for detail. Say “in one line” or “tell me more” to steer it. When it thinks first, it plans the length as part of its reasoning.
- **Reply language** (picker in the header): *Auto* matches whatever you speak. *Always English*, *Always Hindi*, *Always Hinglish* and others are hard rules, checked sentence by sentence, and a reply in the wrong language is regenerated.
- **Settings → Sound**: voice and accent (Indian, American, British, Japanese, Chinese, Spanish, French, Italian or Brazilian, male or female; British voices use British pronunciation), speaking speed, and dynamic listening (or a fixed pause before it answers, if you switch that off).
- **Settings → You**: teach your voice (read 3 sentences), your word list, and re-check stats.

### Planned / optional integrations

These aren't built yet. They're how VibeBuddy could reach beyond the app window without moving the AI off your computer.

**Alexa.** An Alexa Hosted Skill would catch everything you say after its invocation name with an `AMAZON.SearchQuery` slot, and forward it through an ngrok or Cloudflare Tunnel (protected with Basic Auth) to a `POST /query` endpoint on the local aiohttp server. Alexa drops a skill that doesn't answer within 8 seconds, so VibeBuddy gets a 5-second budget. That leaves time for the tunnel and for Alexa to speak. If the answer isn't ready by then, the skill says so instead of going silent.

```mermaid
flowchart LR
    you["🗣️ “Alexa, ask Buddy …”"] --> echo["Echo device"]
    echo --> skill["Alexa Hosted Skill<br/>AMAZON.SearchQuery slot"]
    skill -- "HTTPS + Basic Auth" --> tunnel["ngrok / Cloudflare Tunnel"]
    tunnel --> query["Local aiohttp endpoint<br/>POST /query"]
    query --> brain["VibeBuddy: a text turn<br/>qwen3:8b + tools"]
    brain -- "answer within a 5 s budget<br/>(Alexa's limit is 8 s)" --> skill
    skill --> echo
    brain -. "local-only device actions" .-> matter["Matter bridge<br/>(lights, plugs on your network)"]
```

**Smart-home devices.** For actions like “turn off the lights”, a Matter bridge on your home network would let VibeBuddy control devices directly, so those commands never go through a cloud service.

## Your data

Everything personal is kept in `profile/`, which git ignores:
- `voice.npy`: your voice print.
- `words.json`: your names and words.
- `settings.json`: your switches.
- `meetings/`: notes and the full transcript of each Google Meet call, as Markdown.
- `corrections/`: each misheard clip as a `.wav`, plus `log.jsonl` with the fast and accurate transcripts. You can use these later to fine-tune Whisper on your voice.

## Developing the UI

```sh
cd web && npm run dev      # http://localhost:5173, with vibebuddy.py running
npm run build              # updates web/dist, which the app and vibebuddy.py serve
```

Main files:
- `web/src/App.tsx`: layout.
- `web/src/components/settings.tsx`: the Settings panel.
- `web/src/lib/buddy.ts`: mic, playback and the WebSocket connection.

## Command-line flags

`--llm`, `--whisper`, `--better-whisper`, `--voice`, `--speed`, `--silence-ms`, `--barge-in-ms`, `--barge-in-db`, `--voice-threshold`, `--port`, `--no-browser`. Run `uv run vibebuddy.py --help` for details. The Settings panel overrides `--voice`, `--speed` and `--silence-ms` once you change them there.

## Extended Integrations (Zoom Web, Alexa Bridge, BYOK, Model Advisor & Mobile)

Everything remains **local-first** and bound to `127.0.0.1:8765` by default.

### Google Meet & Zoom Web (`extension/`)
The existing Manifest V3 extension in `extension/` now matches both `https://meet.google.com/*` and `https://*.zoom.us/wc/*`, streaming audio to the existing `/meet` endpoint in `vibebuddy.py`.

### Alexa Bridge (`alexa-skill/` + `POST /query`)
1. Enable **Alexa bridge** in Settings (or set `"alexa_enabled": true` in `profile/settings.json`).
2. Set `RETRIEVAL_AUTH_USER` and `RETRIEVAL_AUTH_PASS` in your environment.
3. Expose port `8765` via HTTPS (`ngrok http 8765` or `cloudflared tunnel --url http://localhost:8765`).
4. Deploy `alexa-skill/` and set `RETRIEVAL_SERVICE_URL`, `RETRIEVAL_AUTH_USER`, and `RETRIEVAL_AUTH_PASS` (or copy `alexa-skill/config.example.js` to git-ignored `alexa-skill/config.js`).

### Hardware-Aware Model Recommendations (`--recommend-models`)
```sh
uv run vibebuddy.py --recommend-models
```
Checks OS/architecture (Apple Silicon vs. Intel vs. Windows/Linux), RAM, and NVIDIA VRAM (`nvidia-smi`) and prints the recommended Ollama, Whisper, TTS, and Alexa fast-path models. Also available via `GET /api/recommend-models` and the Settings panel.

### Optional BYOK Providers (`providers.py`)
Local Ollama + Whisper + Kokoro/Chatterbox remains the default. Optional cloud providers (`openai`, `anthropic`, `gemini`, `groq`) read keys strictly from environment variables (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`) or git-ignored `profile/settings.json`.

### Mobile Companion (`mobile/`)
Cross-platform React Native / Expo scaffold supporting:
- **LAN Companion Mode:** run `uv run vibebuddy.py --host 0.0.0.0` explicitly on a trusted LAN.
- **Standalone BYOK Mode:** connect directly from the device when away from your computer.

### Architecture Diagrams

```mermaid
flowchart LR
  Mic[16 kHz Mic / WS] --> Whisper[Whisper STT]
  Whisper --> LLM[Ollama Local / Optional BYOK]
  LLM --> TTS[Kokoro / Chatterbox TTS]
```

```mermaid
flowchart LR
  Tab[Google Meet / Zoom Web Tab] --> Ext[extension/ page.js + bridge.js]
  Ext --> MeetWS[vibebuddy.py /meet]
  MeetWS --> Notes[profile/meetings/*.md]
```

```mermaid
flowchart LR
  Echo[Echo Device] --> Skill[alexa-skill/ AMAZON.SearchQuery]
  Skill --> Tunnel[ngrok / Cloudflare Tunnel]
  Tunnel --> Query[POST /query Basic Auth, 5s Budget]
```
