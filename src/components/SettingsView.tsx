import {useState} from 'react';
import {Check, Copy, RotateCcw, Shield} from 'lucide-react';
import {buildProfileSettingsJson} from '../data/expansionFiles';
import {
  DEFAULT_SETTINGS,
  LLM_PROVIDER_META,
  REPLY_LANGUAGES,
  type ProviderId,
  type SttProviderId,
  type TtsProviderId,
  type VibeBuddySettings,
} from '../types/vibebuddy';

interface SettingsViewProps {
  settings: VibeBuddySettings;
  onUpdateSettings: (patch: Partial<VibeBuddySettings>) => void;
}

export function SettingsView({settings, onUpdateSettings}: SettingsViewProps) {
  const [copiedJson, setCopiedJson] = useState(false);

  const settingsJson = buildProfileSettingsJson(settings);
  const activeLlmMeta = LLM_PROVIDER_META[settings.llmProvider];

  const copyJson = async () => {
    await navigator.clipboard.writeText(settingsJson);
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1600);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Settings & BYOK
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure VibeBuddy’s local-first defaults and optional cloud provider references. Secrets stay strictly in environment variables or git-ignored <code className="font-mono text-xs">profile/settings.json</code>.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onUpdateSettings(DEFAULT_SETTINGS)}
          className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset defaults
        </button>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          {/* Core voice pipeline */}
          <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620]">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Voice behavior
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Wake name
                </label>
                <input
                  type="text"
                  value={settings.wakeName}
                  onChange={(e) => onUpdateSettings({wakeName: e.target.value || 'Buddy'})}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Reply-language lock
                </label>
                <select
                  value={settings.replyLanguage}
                  onChange={(e) => onUpdateSettings({replyLanguage: e.target.value})}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {REPLY_LANGUAGES.map((lang) => (
                    <option key={lang} value={lang}>
                      {lang}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm dark:border-slate-800">
                <span className="text-slate-800 dark:text-slate-200">Smart barge-in</span>
                <input
                  type="checkbox"
                  checked={settings.smartBargeIn}
                  onChange={(e) => onUpdateSettings({smartBargeIn: e.target.checked})}
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm dark:border-slate-800">
                <span className="text-slate-800 dark:text-slate-200">Repeat guard</span>
                <input
                  type="checkbox"
                  checked={settings.repeatGuard}
                  onChange={(e) => onUpdateSettings({repeatGuard: e.target.checked})}
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm dark:border-slate-800">
                <span className="text-slate-800 dark:text-slate-200">Meeting Mode</span>
                <input
                  type="checkbox"
                  checked={settings.meetingModeEnabled}
                  onChange={(e) => onUpdateSettings({meetingModeEnabled: e.target.checked})}
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm dark:border-slate-800">
                <span className="text-slate-800 dark:text-slate-200">Alexa Bridge</span>
                <input
                  type="checkbox"
                  checked={settings.alexaBridgeEnabled}
                  onChange={(e) => onUpdateSettings({alexaBridgeEnabled: e.target.checked})}
                  className="h-4 w-4 accent-blue-600"
                />
              </label>
            </div>
          </section>

          {/* Provider routing & BYOK env reference */}
          <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620]">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Provider routing (Local default / BYOK)
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Local Ollama + Whisper + Kokoro/Chatterbox remains the default. Optionally select a BYOK provider below to emit its environment variable reference in <code className="font-mono">profile/settings.json</code>.
              </p>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                LLM provider
              </span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {(Object.keys(LLM_PROVIDER_META) as ProviderId[]).map((pid) => {
                  const meta = LLM_PROVIDER_META[pid];
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          llmProvider: pid,
                          llmModel: meta.defaultModel,
                        })
                      }
                      className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        settings.llmProvider === pid
                          ? 'border-blue-600 bg-blue-50/50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/30 dark:text-blue-300'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      {meta.name}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{activeLlmMeta.summary}</p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  LLM model
                </label>
                <select
                  value={settings.llmModel}
                  onChange={(e) => onUpdateSettings({llmModel: e.target.value})}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {activeLlmMeta.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Local env var reference
                </label>
                <div className="mt-1.5 flex h-10 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  {activeLlmMeta.envVar ?? 'None required (localhost:11434)'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 border-t border-slate-200 pt-4 sm:grid-cols-3 dark:border-slate-800">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  STT provider
                </label>
                <select
                  value={settings.sttProvider}
                  onChange={(e) => onUpdateSettings({sttProvider: e.target.value as SttProviderId})}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="local-whisper">Local Whisper</option>
                  <option value="openai-whisper">OpenAI Whisper</option>
                  <option value="gemini-transcribe">Gemini Transcribe</option>
                  <option value="groq-whisper">Groq Whisper</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Whisper size
                </label>
                <select
                  value={settings.whisperSize}
                  onChange={(e) =>
                    onUpdateSettings({whisperSize: e.target.value as 'small' | 'turbo' | 'large-v3'})
                  }
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="small">small</option>
                  <option value="turbo">turbo</option>
                  <option value="large-v3">large-v3</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  TTS engine
                </label>
                <select
                  value={settings.ttsProvider}
                  onChange={(e) => onUpdateSettings({ttsProvider: e.target.value as TtsProviderId})}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="kokoro">Kokoro (local)</option>
                  <option value="chatterbox">Chatterbox (local)</option>
                  <option value="openai-tts">OpenAI TTS</option>
                  <option value="gemini-tts">Gemini TTS</option>
                </select>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-lg bg-slate-50 px-3.5 py-3 text-xs text-slate-600 dark:bg-slate-900/70 dark:text-slate-400">
              <Shield className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
              <p>
                No secret keys are entered or stored in this web UI. Set optional BYOK values locally in your shell or git-ignored <code className="font-mono">.env</code> file before launching <code className="font-mono">uv run vibebuddy.py</code>.
              </p>
            </div>
          </section>
        </div>

        {/* Right: Generated profile/settings.json preview */}
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                profile/settings.json preview
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Synced live from your toggles above.
              </p>
            </div>
            <button
              type="button"
              onClick={copyJson}
              className="flex h-8 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {copiedJson ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedJson ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="max-h-[520px] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#0B0E14] dark:text-slate-300">
            {settingsJson}
          </pre>
        </section>
      </div>
    </div>
  );
}
