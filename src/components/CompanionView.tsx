import {useCallback, useEffect, useRef, useState} from 'react';
import {
  Mic,
  MicOff,
  Send,
  Smartphone,
  Monitor,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  Cloud,
} from 'lucide-react';
import {AcousticOrb, type OrbState} from './AcousticOrb';
import type {ChatMessage, VibeBuddySettings} from '../types/vibebuddy';
import {LLM_PROVIDER_META} from '../types/vibebuddy';

interface CompanionViewProps {
  settings: VibeBuddySettings;
  onUpdateSettings: (patch: Partial<VibeBuddySettings>) => void;
  messages: ChatMessage[];
  onAddMessage: (msg: ChatMessage) => void;
  onClearMessages: () => void;
}

interface SpeechRecognitionResultLike {
  results: ArrayLike<{0: {transcript: string}; isFinal: boolean}>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionResultLike) => void) | null;
  onerror: ((ev: {error: string}) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

const STARTER_PROMPTS = [
  'Summarize how Meeting Mode filters participants.',
  'What model should I run for Alexa’s 5-second budget?',
  'Give me a 2-sentence morning standup opener.',
];

export function CompanionView({
  settings,
  onUpdateSettings,
  messages,
  onAddMessage,
  onClearMessages,
}: CompanionViewProps) {
  const [surface, setSurface] = useState<'desktop' | 'mobile'>('desktop');
  const [orbState, setOrbState] = useState<OrbState>('idle');
  const [amplitude, setAmplitude] = useState(0);
  const [inputText, setInputText] = useState('');
  const [speakReplies, setSpeakReplies] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [lastSentText, setLastSentText] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const isListeningRef = useRef(false);
  const handsFreeRef = useRef(settings.mobileHandsFree);
  handsFreeRef.current = settings.mobileHandsFree;

  const isDark = settings.theme === 'dark';

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({behavior: 'smooth'});
  }, [messages.length, orbState]);

  const stopAudioMeter = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAmplitude(0);
  }, []);

  const stopListening = useCallback(() => {
    isListeningRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore if already stopped
      }
      recognitionRef.current = null;
    }
    stopAudioMeter();
    setOrbState((prev) => (prev === 'listening' ? 'idle' : prev));
  }, [stopAudioMeter]);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setOrbState((prev) => (prev === 'speaking' ? 'idle' : prev));
  }, []);

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  const speakText = useCallback(
    (text: string) => {
      if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setOrbState('idle');
        return;
      }
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.02;
      utterance.onstart = () => setOrbState('speaking');
      utterance.onend = () => {
        setOrbState('idle');
        if (surface === 'mobile' && handsFreeRef.current) {
          // Keep user ready for next turn without surprising auto-mic loops in iframe
        }
      };
      utterance.onerror = () => setOrbState('idle');
      window.speechSynthesis.speak(utterance);
    },
    [speakReplies, surface]
  );

  const sendMessage = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned) return;

      // Repeat guard prevents echo/loop self-triggering
      if (settings.repeatGuard && lastSentText && cleaned.toLowerCase() === lastSentText.toLowerCase()) {
        setError('Repeat guard skipped duplicate utterance.');
        return;
      }

      setError(null);
      setInputText('');
      setLiveTranscript('');
      setLastSentText(cleaned);

      if (settings.smartBargeIn) {
        stopSpeaking();
      }

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: cleaned,
        timestamp: new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}),
        source: surface,
      };
      onAddMessage(userMsg);
      setOrbState('thinking');

      try {
        const res = await fetch('/api/companion/chat', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            message: cleaned,
            history: messages.slice(-6).map((m) => ({role: m.role, text: m.text})),
            wakeName: settings.wakeName,
            language: settings.replyLanguage,
            fastMode: surface === 'mobile' && settings.mobileConnectionMode === 'standalone',
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Request failed (${res.status})`);
        }

        const assistantMsg: ChatMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.reply,
          timestamp: new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}),
          elapsedMs: data.elapsedMs,
          source: surface,
        };
        onAddMessage(assistantMsg);
        speakText(data.reply);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to reach server.';
        setError(message);
        setOrbState('idle');
      }
    },
    [
      lastSentText,
      messages,
      onAddMessage,
      settings.mobileConnectionMode,
      settings.replyLanguage,
      settings.repeatGuard,
      settings.smartBargeIn,
      settings.wakeName,
      speakText,
      stopSpeaking,
      surface,
    ]
  );

  const startListening = useCallback(async () => {
    setError(null);
    if (settings.smartBargeIn) {
      stopSpeaking();
    }

    const RecognitionCtor = getSpeechRecognitionCtor();
    if (!RecognitionCtor) {
      setError('Live speech recognition is unavailable in this browser. Type your prompt below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {echoCancellation: true, noiseSuppression: true, sampleRate: 16000},
      });
      audioStreamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteTimeDomainData(buffer);
        let sum = 0;
        for (let i = 0; i < buffer.length; i++) {
          const v = (buffer[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buffer.length);
        setAmplitude(Math.min(1, rms * 5.2));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Allow recognition attempt even if separate analyser fails
    }

    const recognition = new RecognitionCtor();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = settings.replyLanguage === 'Spanish' ? 'es-ES' : settings.replyLanguage === 'French' ? 'fr-FR' : settings.replyLanguage === 'German' ? 'de-DE' : 'en-US';
    recognitionRef.current = recognition;
    isListeningRef.current = true;
    setOrbState('listening');
    setLiveTranscript('');

    let finalPhrase = '';
    recognition.onresult = (ev) => {
      let interim = '';
      for (let i = 0; i < ev.results.length; i++) {
        const chunk = ev.results[i][0].transcript;
        if (ev.results[i].isFinal) {
          finalPhrase += chunk + ' ';
        } else {
          interim += chunk;
        }
      }
      setLiveTranscript((finalPhrase + interim).trim());
    };

    recognition.onerror = (ev) => {
      setError(`Microphone error: ${ev.error}. You can also type below.`);
      stopListening();
    };

    recognition.onend = () => {
      stopAudioMeter();
      isListeningRef.current = false;
      recognitionRef.current = null;
      const toSend = finalPhrase.trim() || liveTranscript.trim();
      if (toSend) {
        sendMessage(toSend);
      } else {
        setOrbState('idle');
      }
    };

    try {
      recognition.start();
    } catch {
      setError('Could not start speech recognition. Try typing your message below.');
      stopListening();
    }
  }, [liveTranscript, sendMessage, settings.replyLanguage, settings.smartBargeIn, stopAudioMeter, stopListening, stopSpeaking]);

  const toggleMic = () => {
    if (orbState === 'listening') {
      stopListening();
    } else if (orbState === 'speaking') {
      stopSpeaking();
    } else {
      startListening();
    }
  };

  const stateLabel =
    orbState === 'listening'
      ? 'Listening at 16 kHz'
      : orbState === 'thinking'
        ? 'Generating reply'
        : orbState === 'speaking'
          ? 'Speaking response'
          : `Ready for "${settings.wakeName}"`;

  const providerMeta = LLM_PROVIDER_META[settings.llmProvider];

  return (
    <div className="space-y-6">
      {/* Workspace toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Voice Companion
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Wake name <span className="font-medium text-slate-900 dark:text-slate-200">{settings.wakeName}</span>
            <span className="mx-2 text-slate-300 dark:text-slate-700">·</span>
            Profile {providerMeta.name} ({settings.llmModel})
            <span className="mx-2 text-slate-300 dark:text-slate-700">·</span>
            Language {settings.replyLanguage}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80">
            <button
              type="button"
              onClick={() => setSurface('desktop')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                surface === 'desktop'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              Desktop
            </button>
            <button
              type="button"
              onClick={() => setSurface('mobile')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                surface === 'mobile'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
              Mobile Companion
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              if (speakReplies) stopSpeaking();
              setSpeakReplies((v) => !v);
            }}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            aria-label={speakReplies ? 'Mute spoken replies' : 'Enable spoken replies'}
          >
            {speakReplies ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {speakReplies ? 'Audio on' : 'Muted'}
          </button>
        </div>
      </div>

      {surface === 'desktop' ? (
        <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
          {/* Left: Voice Orb stage */}
          <section className="flex flex-col items-center justify-between rounded-xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-[#121620] lg:col-span-5">
            <div className="w-full text-center">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{stateLabel}</p>
            </div>

            <div className="my-4 flex flex-col items-center">
              <AcousticOrb state={orbState} amplitude={amplitude} size={236} dark={isDark} />
              {liveTranscript && (
                <p className="mt-3 max-w-xs text-center text-sm text-slate-700 dark:text-slate-300">
                  “{liveTranscript}”
                </p>
              )}
            </div>

            <div className="flex w-full flex-col items-center gap-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={toggleMic}
                  disabled={orbState === 'thinking'}
                  className={`flex h-11 items-center gap-2 rounded-lg px-5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 ${
                    orbState === 'listening'
                      ? 'bg-red-600 text-white hover:bg-red-700'
                      : orbState === 'speaking'
                        ? 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900'
                        : 'bg-blue-600 text-white hover:bg-blue-700'
                  }`}
                >
                  {orbState === 'listening' ? (
                    <>
                      <MicOff className="h-4 w-4" />
                      Stop listening
                    </>
                  ) : orbState === 'speaking' ? (
                    <>
                      <Square className="h-3.5 w-3.5 fill-current" />
                      Barge in
                    </>
                  ) : (
                    <>
                      <Mic className="h-4 w-4" />
                      Push to talk
                    </>
                  )}
                </button>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Smart barge-in {settings.smartBargeIn ? 'on' : 'off'}
                <span className="mx-1.5">·</span>
                Repeat guard {settings.repeatGuard ? 'on' : 'off'}
              </p>
            </div>
          </section>

          {/* Right: Conversation history & composer */}
          <section className="flex min-h-[460px] flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#121620] lg:col-span-7">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Conversation history
              </h2>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={onClearMessages}
                  className="flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear
                </button>
              )}
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
              {messages.length === 0 ? (
                <div className="flex h-full flex-col justify-center space-y-5 py-8">
                  <div className="space-y-1.5">
                    <h3 className="text-base font-medium text-slate-900 dark:text-slate-100">
                      Start a voice or text turn
                    </h3>
                    <p className="max-w-md text-sm text-slate-600 dark:text-slate-400">
                      Speak using the microphone orb or choose a prompt below. Replies are generated live by the server and respect your selected wake name and reply-language lock.
                    </p>
                  </div>
                  <div className="space-y-2">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => sendMessage(prompt)}
                        className="block w-full rounded-lg border border-slate-200 px-4 py-2.5 text-left text-sm text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/60"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-slate-900 text-white dark:bg-blue-600'
                          : 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {msg.text}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      <span>{msg.role === 'user' ? 'You' : settings.wakeName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{msg.timestamp}</span>
                      {typeof msg.elapsedMs === 'number' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{(msg.elapsedMs / 1000).toFixed(2)}s</span>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
              {orbState === 'thinking' && (
                <div className="flex items-start">
                  <div className="rounded-xl bg-slate-100 px-4 py-2.5 text-sm text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    Thinking...
                  </div>
                </div>
              )}
              <div ref={scrollEndRef} />
            </div>

            {error && (
              <div className="mx-5 mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                {error}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage(inputText);
              }}
              className="flex items-center gap-2 border-t border-slate-200 p-4 dark:border-slate-800"
            >
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={`Ask ${settings.wakeName} anything...`}
                className="h-10 flex-1 rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={!inputText.trim() || orbState === 'thinking'}
                className="flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-blue-700 disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                Send
              </button>
            </form>
          </section>
        </div>
      ) : (
        /* Mobile Companion Preview Mode (mobile/) */
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          <div className="flex justify-center lg:col-span-5">
            <div className="w-full max-w-[340px] rounded-[2.25rem] border-[6px] border-slate-900 bg-white p-5 shadow-lg dark:border-slate-700 dark:bg-[#121620]">
              <div className="mx-auto mb-4 h-1.5 w-16 rounded-full bg-slate-200 dark:bg-slate-800" />
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {settings.wakeName}
                </span>
                <span>
                  {settings.mobileConnectionMode === 'lan' ? 'LAN WebSocket' : 'Standalone BYOK'}
                </span>
              </div>

              <div className="my-6 flex flex-col items-center">
                <AcousticOrb state={orbState} amplitude={amplitude} size={184} dark={isDark} />
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{stateLabel}</p>
              </div>

              <div className="mb-4 max-h-36 space-y-2 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                {messages.length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">
                    Tap the button below to test a mobile turn synced with desktop history.
                  </p>
                ) : (
                  messages.slice(-3).map((m) => (
                    <div key={m.id}>
                      <span className="font-medium text-slate-900 dark:text-slate-200">
                        {m.role === 'user' ? 'You' : settings.wakeName}:
                      </span>{' '}
                      <span className="text-slate-600 dark:text-slate-300">{m.text}</span>
                    </div>
                  ))
                )}
              </div>

              <button
                type="button"
                onClick={toggleMic}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 text-sm font-medium text-white transition-colors hover:bg-blue-700"
              >
                <Mic className="h-4 w-4" />
                {orbState === 'listening'
                  ? 'Stop recording'
                  : settings.mobileHandsFree
                    ? 'Hands-free ready'
                    : 'Hold or tap to talk'}
              </button>

              <p className="mt-3 text-center font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                16 kHz echo-cancelled PCM
              </p>
            </div>
          </div>

          <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] lg:col-span-7">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Mobile Companion Architecture
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Designed for the cross-platform app in <code className="font-mono text-xs">mobile/</code>, sharing VibeBuddy’s voice-reactive orb, chat history, and Settings sync across two connection modes.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => onUpdateSettings({mobileConnectionMode: 'lan'})}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  settings.mobileConnectionMode === 'lan'
                    ? 'border-blue-600 bg-blue-50/50 dark:border-blue-500 dark:bg-blue-950/30'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                }`}
              >
                <Wifi className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                <p className="mt-2.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Remote / LAN Companion
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  Streams 16 kHz echo-cancelled mic audio over WebSocket straight to vibebuddy.py on your computer.
                </p>
              </button>

              <button
                type="button"
                onClick={() => onUpdateSettings({mobileConnectionMode: 'standalone'})}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  settings.mobileConnectionMode === 'standalone'
                    ? 'border-blue-600 bg-blue-50/50 dark:border-blue-500 dark:bg-blue-950/30'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                }`}
              >
                <Cloud className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                <p className="mt-2.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Standalone BYOK Mode
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  Connects directly to your configured BYOK provider when away from your desktop host.
                </p>
              </button>
            </div>

            <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  LAN WebSocket Endpoint
                </label>
                <input
                  type="text"
                  value={settings.mobileLanEndpoint}
                  onChange={(e) => onUpdateSettings({mobileLanEndpoint: e.target.value})}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-800">
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Hands-free voice mode
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Switch between push-to-talk button and continuous hands-free turn detection.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.mobileHandsFree}
                  onChange={(e) => onUpdateSettings({mobileHandsFree: e.target.checked})}
                  className="h-4 w-4 accent-blue-600"
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
