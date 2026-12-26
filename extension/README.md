# VibeBuddy for Google Meet & Zoom

This browser extension brings your VibeBuddy assistant into Google Meet and Zoom Web (zoom.us/wc) calls:

- **Live notes:** it keeps a transcript of the call, with your lines marked "You" and everyone else's "Someone".
- **Ask it anything:** say its name in the call ("Buddy, what did we decide about the launch date?") and it answers out loud, so everyone hears it. It uses what was said in the meeting, or general knowledge. Say just "Buddy?" and it replies "Yes?", then takes your next sentence as the question. "Buddy, stop" cuts it off.
- **Notes when the call ends:** a summary, decisions, action items with owners and dates, and open questions. They show up in VibeBuddy's **Chats**, so you can open them and ask follow-up questions. The full transcript is saved in `profile/meetings/`.

Everything happens on your computer. The extension only talks to VibeBuddy at `127.0.0.1:8765`, and the audio never goes anywhere else.

## Set it up

1. In VibeBuddy, open **Settings → Features** and turn on **Google Meet & Zoom**.
2. In Chrome, Edge or Brave, open `chrome://extensions` (`edge://extensions` in Edge), turn on **Developer mode**, click **Load unpacked** and choose this `extension` folder.
3. Join a Google Meet call. A small pill in the bottom-left corner shows "Buddy is listening and taking notes".

If Meet was already open when you installed the extension, reload the tab.

## Things to know

- **It introduces itself.** When you join and your mic is on, it says "Hi everyone, I'm Buddy, an AI assistant. I'm listening and taking notes…" so nobody is recorded without knowing. Recording people without telling them is illegal in many places.
- **It talks through your mic.** Others only hear it while your mic is on in Meet. You hear it too.
- **While you're muted,** it doesn't hear your mic either. It still hears the other people.
- **Press Stop** in the pill to end early and write the notes. Press Start for a fresh set of notes. Leaving the call also writes the notes.
- **One call at a time.** If you open a second Meet tab, that tab takes over.
- **A different port?** If you run VibeBuddy with `--port`, open the extension's service worker console from `chrome://extensions` and run `chrome.storage.local.set({port: 8799})` with your port.

## How it works

- `page.js` runs inside the Meet page. It catches the call's audio tracks (by wrapping `RTCPeerConnection`) and your microphone (by wrapping `getUserMedia`). It turns both into 16 kHz audio, and mixes VibeBuddy's voice into the microphone track that Meet sends.
- `bridge.js` passes audio between the page and the background worker, and draws the status pill.
- `background.js` holds the WebSocket to VibeBuddy (`ws://127.0.0.1:8765/meet`). Meet's page security rules block the page from opening that connection itself.
- In VibeBuddy, `meeting.py` cuts the audio into sentences, transcribes them with Whisper, answers with Qwen 3 when someone says its name, speaks with Kokoro, and writes the notes.
