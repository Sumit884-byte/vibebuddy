import {useState} from 'react';
import {Check, Copy, Cpu, Sparkles} from 'lucide-react';
import {
  detectBrowserHardwareHint,
  PLATFORM_OPTIONS,
  recommendModels,
} from '../data/recommendations';
import type {HardwareProfile, PlatformKind, VibeBuddySettings} from '../types/vibebuddy';

interface ModelAdvisorViewProps {
  settings: VibeBuddySettings;
  onApplyPreset: (patch: Partial<VibeBuddySettings>) => void;
}

const RAM_CHOICES = [8, 16, 24, 32, 36, 64, 128];
const VRAM_CHOICES = [0, 6, 8, 12, 16, 24, 48];

export function ModelAdvisorView({settings, onApplyPreset}: ModelAdvisorViewProps) {
  const [hw, setHw] = useState<HardwareProfile>(() => detectBrowserHardwareHint());
  const [applied, setApplied] = useState(false);
  const [copied, setCopied] = useState(false);

  const rec = recommendModels(hw);

  const handleApply = () => {
    onApplyPreset({
      llmProvider: 'local',
      llmModel: rec.ollamaModel,
      sttProvider: 'local-whisper',
      whisperSize: rec.whisperSize,
      ttsProvider: rec.ttsEngine,
    });
    setApplied(true);
    setTimeout(() => setApplied(false), 2000);
  };

  const handleCopyCli = async () => {
    await navigator.clipboard.writeText(rec.cliCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDetect = () => {
    setHw(detectBrowserHardwareHint());
  };

  const matchesCurrent =
    settings.llmProvider === 'local' &&
    settings.llmModel === rec.ollamaModel &&
    settings.whisperSize === rec.whisperSize &&
    settings.ttsProvider === rec.ttsEngine;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Model Advisor
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Mirrors <code className="font-mono text-xs">uv run vibebuddy.py --recommend-models</code> to match local Ollama, Whisper, and TTS choices to your hardware.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDetect}
          className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <Cpu className="h-3.5 w-3.5" />
          Detect browser hints
        </button>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left: Hardware selectors */}
        <section className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] lg:col-span-6">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Platform & accelerator
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {PLATFORM_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setHw((prev) => ({
                      ...prev,
                      platform: opt.id as PlatformKind,
                      vramGb: opt.id === 'nvidia-gpu' ? Math.max(8, prev.vramGb) : 0,
                    }))
                  }
                  className={`rounded-lg border p-3.5 text-left transition-colors ${
                    hw.platform === opt.id
                      ? 'border-blue-600 bg-blue-50/50 dark:border-blue-500 dark:bg-blue-950/30'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {opt.label}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{opt.detail}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                System memory (RAM)
              </h2>
              <span className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                {hw.ramGb} GB
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {RAM_CHOICES.map((gb) => (
                <button
                  key={gb}
                  type="button"
                  onClick={() => setHw((prev) => ({...prev, ramGb: gb}))}
                  className={`rounded-lg border px-3 py-1.5 font-mono text-xs tabular-nums transition-colors ${
                    hw.ramGb === gb
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-blue-500 dark:bg-blue-600'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/50'
                  }`}
                >
                  {gb} GB
                </button>
              ))}
            </div>
          </div>

          {hw.platform === 'nvidia-gpu' && (
            <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  NVIDIA GPU VRAM
                </h2>
                <span className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                  {hw.vramGb} GB
                </span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {VRAM_CHOICES.filter((v) => v > 0).map((gb) => (
                  <button
                    key={gb}
                    type="button"
                    onClick={() => setHw((prev) => ({...prev, vramGb: gb}))}
                    className={`rounded-lg border px-3 py-1.5 font-mono text-xs tabular-nums transition-colors ${
                      hw.vramGb === gb
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-blue-500 dark:bg-blue-600'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    {gb} GB
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="border-t border-slate-200 pt-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Browser reports {hw.cpuCores} logical CPU cores. Exact RAM and CUDA VRAM are detected directly via <code className="font-mono">vibebuddy_addons/hardware.py</code> on startup.
          </p>
        </section>

        {/* Right: Recommended preset card */}
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] lg:col-span-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Recommended preset
              </p>
              <h2 className="mt-1 text-xl font-semibold text-slate-900 dark:text-slate-100">
                {rec.tierLabel}
              </h2>
            </div>
            <button
              type="button"
              onClick={handleApply}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-blue-700"
            >
              {applied || matchesCurrent ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  {matchesCurrent ? 'Applied' : 'Updated'}
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Apply preset
                </>
              )}
            </button>
          </div>

          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            {rec.rationale}
          </p>

          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-slate-200 py-5 dark:border-slate-800">
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Primary LLM (Ollama)</dt>
              <dd className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100">
                {rec.ollamaModel}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Whisper STT size</dt>
              <dd className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100">
                {rec.whisperSize}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">TTS engine</dt>
              <dd className="mt-1 font-mono text-sm font-medium capitalize text-slate-900 dark:text-slate-100">
                {rec.ttsEngine}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Alexa fast-path model</dt>
              <dd className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100">
                {rec.alexaFastModel}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Est. memory footprint</dt>
              <dd className="mt-1 font-mono text-sm font-medium text-slate-900 tabular-nums dark:text-slate-100">
                ~{rec.estimatedRamGb.toFixed(1)} GB
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">BYOK recommendation</dt>
              <dd className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                {rec.byokRecommended ? 'Recommended for Alexa' : 'Optional (local works)'}
              </dd>
            </div>
          </dl>

          <ul className="space-y-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {rec.notes.map((note, i) => (
              <li key={i}>• {note}</li>
            ))}
          </ul>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Launch command
            </span>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900">
              <code className="truncate font-mono text-xs text-slate-800 dark:text-slate-200">
                {rec.cliCommand}
              </code>
              <button
                type="button"
                onClick={handleCopyCli}
                className="shrink-0 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                aria-label="Copy launch command"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
