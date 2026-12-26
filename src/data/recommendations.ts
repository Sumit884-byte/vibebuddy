import type {HardwareProfile, ModelRecommendation, PlatformKind} from '../types/vibebuddy';

export const PLATFORM_OPTIONS: Array<{id: PlatformKind; label: string; detail: string}> = [
  {
    id: 'apple-silicon',
    label: 'Apple Silicon Mac',
    detail: 'M1 / M2 / M3 / M4 unified memory with Metal acceleration',
  },
  {
    id: 'nvidia-gpu',
    label: 'Windows / Linux + NVIDIA',
    detail: 'Dedicated CUDA VRAM for local Ollama and faster-whisper',
  },
  {
    id: 'intel-mac',
    label: 'Intel Mac',
    detail: 'x86_64 CPU-bound inference without Metal tensor cores',
  },
  {
    id: 'windows-linux-cpu',
    label: 'Windows / Linux CPU',
    detail: 'System RAM only, no discrete CUDA GPU detected',
  },
];

export function detectBrowserHardwareHint(): HardwareProfile {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const cores =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 8;
  const rawMemory =
    typeof navigator !== 'undefined' && 'deviceMemory' in navigator
      ? Number((navigator as Navigator & {deviceMemory?: number}).deviceMemory)
      : NaN;

  let platform: PlatformKind = 'apple-silicon';
  if (/Mac OS X|Macintosh/i.test(ua)) {
    platform = 'apple-silicon';
  } else if (/Win|Linux/i.test(ua)) {
    platform = 'windows-linux-cpu';
  }

  let ramGb = Number.isFinite(rawMemory) && rawMemory > 0 ? Math.max(8, Math.round(rawMemory * 2)) : 16;
  if (platform === 'apple-silicon' && ramGb < 16) {
    ramGb = 16;
  }

  return {
    platform,
    ramGb: Math.min(ramGb, 64),
    vramGb: 0,
    cpuCores: cores,
  };
}

export function recommendModels(hw: HardwareProfile): ModelRecommendation {
  const {platform, ramGb, vramGb} = hw;

  if (platform === 'nvidia-gpu') {
    if (vramGb >= 24) {
      return {
        id: 'cuda-pro',
        tierLabel: 'High-headroom CUDA workstation',
        ollamaModel: 'qwen2.5:14b',
        whisperSize: 'large-v3',
        ttsEngine: 'chatterbox',
        alexaFastModel: 'qwen3:8b',
        alexaBudgetFit: 'comfortable',
        byokRecommended: false,
        estimatedRamGb: 18,
        rationale:
          '24 GB+ VRAM comfortably fits a 14B local model alongside Whisper large-v3 and Chatterbox TTS with room for Alexa fast-path replies.',
        notes: [
          'Keep qwen3:8b warm in VRAM for POST /query so Alexa returns well under 5s.',
          'Whisper large-v3 delivers top multi-speaker accuracy in Google Meet & Zoom.',
        ],
        cliCommand: 'uv run vibebuddy.py --llm qwen2.5:14b --whisper large-v3',
      };
    }

    if (vramGb >= 12) {
      return {
        id: 'cuda-balanced',
        tierLabel: 'Balanced CUDA desktop',
        ollamaModel: 'qwen3:8b',
        whisperSize: 'large-v3',
        ttsEngine: 'kokoro',
        alexaFastModel: 'qwen3:4b',
        alexaBudgetFit: 'comfortable',
        byokRecommended: false,
        estimatedRamGb: 10,
        rationale:
          '12–16 GB VRAM hits VibeBuddy’s default sweet spot: qwen3:8b for daily conversations and Kokoro TTS for minimal latency.',
        notes: [
          'Route Alexa /query to qwen3:4b if you run heavy multi-turn context.',
          'Swap Kokoro for Chatterbox if you want expressive voice cloning.',
        ],
        cliCommand: 'uv run vibebuddy.py --llm qwen3:8b --whisper large-v3',
      };
    }

    if (vramGb >= 8) {
      return {
        id: 'cuda-entry',
        tierLabel: 'Entry 8 GB CUDA GPU',
        ollamaModel: 'qwen3:8b',
        whisperSize: 'turbo',
        ttsEngine: 'kokoro',
        alexaFastModel: 'llama3.2:3b',
        alexaBudgetFit: 'tight',
        byokRecommended: false,
        estimatedRamGb: 7.5,
        rationale:
          '8 GB VRAM runs qwen3:8b cleanly with Whisper turbo and Kokoro. Avoid loading Chatterbox and large-v3 simultaneously.',
        notes: [
          'Use llama3.2:3b for Alexa fast-path queries to keep response latency under 5 seconds.',
          'Consider BYOK (Groq or Gemini) for long Meeting Mode summaries.',
        ],
        cliCommand: 'uv run vibebuddy.py --llm qwen3:8b --whisper turbo',
      };
    }

    return {
      id: 'cuda-low',
      tierLabel: 'Compact VRAM (≤ 6 GB)',
      ollamaModel: 'qwen3:4b',
      whisperSize: 'turbo',
      ttsEngine: 'kokoro',
      alexaFastModel: 'llama3.2:3b',
      alexaBudgetFit: 'tight',
      byokRecommended: true,
      estimatedRamGb: 5,
      rationale:
        'Low VRAM forces partial CPU offload for 8B models. A 4B local model stays responsive, with optional BYOK for Alexa or large meetings.',
      notes: [
        'Enable BYOK for POST /query if Alexa responses exceed 4.5s.',
        'Keep Whisper on turbo rather than large-v3 to avoid GPU OOM.',
      ],
      cliCommand: 'uv run vibebuddy.py --llm qwen3:4b --whisper turbo',
    };
  }

  if (platform === 'apple-silicon') {
    if (ramGb >= 36) {
      return {
        id: 'apple-max',
        tierLabel: 'Apple Silicon Pro / Max (36 GB+)',
        ollamaModel: 'qwen2.5:14b',
        whisperSize: 'large-v3',
        ttsEngine: 'chatterbox',
        alexaFastModel: 'qwen3:8b',
        alexaBudgetFit: 'comfortable',
        byokRecommended: false,
        estimatedRamGb: 16,
        rationale:
          'High-bandwidth unified memory lets you run qwen2.5:14b, Whisper large-v3, and Chatterbox TTS fully offline without swapping.',
        notes: [
          'Default VibeBuddy qwen3:8b remains an option if you want even snappier turn-taking.',
          'Meeting Mode summaries complete rapidly on unified GPU memory.',
        ],
        cliCommand: 'uv run vibebuddy.py --llm qwen2.5:14b --whisper large-v3',
      };
    }

    if (ramGb >= 16) {
      return {
        id: 'apple-default',
        tierLabel: 'Apple Silicon baseline (16–32 GB)',
        ollamaModel: 'qwen3:8b',
        whisperSize: 'turbo',
        ttsEngine: 'kokoro',
        alexaFastModel: 'qwen3:4b',
        alexaBudgetFit: 'comfortable',
        byokRecommended: false,
        estimatedRamGb: 8.5,
        rationale:
          'Matches VibeBuddy’s recommended local-first default: qwen3:8b + Whisper turbo + Kokoro TTS for calm, responsive desktop speech.',
        notes: [
          'Use qwen3:4b as your Alexa fast-path model when running browser meetings simultaneously.',
          'Upgrade Whisper to large-v3 only if transcribing heavily accented multi-party calls.',
        ],
        cliCommand: 'uv run vibebuddy.py --llm qwen3:8b --whisper turbo',
      };
    }

    return {
      id: 'apple-8gb',
      tierLabel: 'Apple Silicon 8 GB unified memory',
      ollamaModel: 'llama3.2:3b',
      whisperSize: 'small',
      ttsEngine: 'kokoro',
      alexaFastModel: 'llama3.2:3b',
      alexaBudgetFit: 'tight',
      byokRecommended: true,
      estimatedRamGb: 4.5,
      rationale:
        '8 GB unified memory swaps heavily with qwen3:8b and browser tabs open. Pair llama3.2:3b locally with optional BYOK when running Zoom/Meet.',
      notes: [
        'Close unused Chrome tabs or select a cloud BYOK LLM during full-screen meetings.',
        'Kokoro TTS keeps synthesis overhead minimal on 8 GB machines.',
      ],
      cliCommand: 'uv run vibebuddy.py --llm llama3.2:3b --whisper small',
    };
  }

  // Intel Mac or Windows/Linux CPU-only
  if (ramGb >= 32) {
    return {
      id: 'cpu-large',
      tierLabel: 'CPU-only with 32 GB+ RAM',
      ollamaModel: 'qwen3:4b',
      whisperSize: 'turbo',
      ttsEngine: 'kokoro',
      alexaFastModel: 'llama3.2:3b',
      alexaBudgetFit: 'recommend-byok',
      byokRecommended: true,
      estimatedRamGb: 6.5,
      rationale:
        'Generous RAM prevents crashes, but CPU token throughput rarely beats Alexa’s 5-second budget for 8B models. Hybrid BYOK is recommended.',
      notes: [
        'Run local llama3.2:3b for offline chat, or Groq/Gemini BYOK for Alexa & Meeting Mode.',
        'Avoid Chatterbox TTS on CPU-only rigs; Kokoro runs much faster.',
      ],
      cliCommand: 'uv run vibebuddy.py --llm qwen3:4b --whisper turbo',
    };
  }

  return {
    id: 'cpu-compact',
    tierLabel: 'CPU-only compact machine',
    ollamaModel: 'llama3.2:3b',
    whisperSize: 'small',
    ttsEngine: 'kokoro',
    alexaFastModel: 'llama3.2:3b',
    alexaBudgetFit: 'recommend-byok',
    byokRecommended: true,
    estimatedRamGb: 4,
    rationale:
      'CPU-only inference below 32 GB RAM will feel sluggish on Meeting Mode and exceed Alexa’s timeout. Use lightweight local models plus BYOK.',
    notes: [
      'Enable Groq or Gemini BYOK for sub-second Alexa responses and end-of-call summaries.',
      'Whisper small keeps live transcription close to real time on CPU.',
    ],
    cliCommand: 'uv run vibebuddy.py --llm llama3.2:3b --whisper small',
  };
}
