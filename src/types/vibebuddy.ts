export type AppView =
  | 'companion'
  | 'meeting'
  | 'alexa'
  | 'models'
  | 'settings'
  | 'files';

export type ProviderId = 'local' | 'openai' | 'anthropic' | 'gemini' | 'groq';
export type SttProviderId = 'local-whisper' | 'openai-whisper' | 'gemini-transcribe' | 'groq-whisper';
export type TtsProviderId = 'kokoro' | 'chatterbox' | 'openai-tts' | 'gemini-tts';

export type PlatformKind = 'apple-silicon' | 'intel-mac' | 'windows-linux-cpu' | 'nvidia-gpu';

export interface HardwareProfile {
  platform: PlatformKind;
  ramGb: number;
  vramGb: number;
  cpuCores: number;
}

export interface ModelRecommendation {
  id: string;
  tierLabel: string;
  ollamaModel: string;
  whisperSize: 'small' | 'turbo' | 'large-v3';
  ttsEngine: 'kokoro' | 'chatterbox';
  alexaFastModel: string;
  alexaBudgetFit: 'comfortable' | 'tight' | 'recommend-byok';
  byokRecommended: boolean;
  estimatedRamGb: number;
  rationale: string;
  notes: string[];
  cliCommand: string;
}

export interface VibeBuddySettings {
  wakeName: string;
  replyLanguage: string;
  meetingModeEnabled: boolean;
  bypassSpeakerVerification: boolean;
  bypassDistantVoiceGate: boolean;
  smartBargeIn: boolean;
  repeatGuard: boolean;
  alexaBridgeEnabled: boolean;
  alexaPort: number;
  alexaBudgetMs: number;
  alexaAuthUserEnv: string;
  alexaAuthPassEnv: string;
  llmProvider: ProviderId;
  llmModel: string;
  sttProvider: SttProviderId;
  whisperSize: 'small' | 'turbo' | 'large-v3';
  ttsProvider: TtsProviderId;
  mobileConnectionMode: 'lan' | 'standalone';
  mobileLanEndpoint: string;
  mobileHandsFree: boolean;
  theme: 'light' | 'dark';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  elapsedMs?: number;
  source?: 'desktop' | 'mobile' | 'meeting';
}

export interface TranscriptEntry {
  id: string;
  speaker: string;
  text: string;
  timestamp: string;
  isWakeTrigger?: boolean;
}

export interface ActionItem {
  owner: string;
  task: string;
  due: string;
}

export interface MeetingSummary {
  id: string;
  createdAt: string;
  sourcePlatform: 'Google Meet' | 'Zoom Web' | 'Local Demo';
  title: string;
  executiveSummary: string;
  participants: string[];
  keyDecisions: string[];
  actionItems: ActionItem[];
  openQuestions: string[];
}

export interface AlexaQueryLog {
  id: string;
  query: string;
  outputSpeech: string;
  ssml: string;
  elapsedMs: number;
  budgetMs: number;
  budgetStatus: 'within_budget' | 'near_limit' | 'timeout_risk';
  timestamp: string;
  alexaResponse: unknown;
}

export interface ExpansionFile {
  path: string;
  category: 'extension' | 'alexa-skill' | 'python' | 'mobile' | 'docs';
  language: string;
  description: string;
  content: string;
}

export const DEFAULT_SETTINGS: VibeBuddySettings = {
  wakeName: 'Buddy',
  replyLanguage: 'Auto-detect',
  meetingModeEnabled: true,
  bypassSpeakerVerification: true,
  bypassDistantVoiceGate: true,
  smartBargeIn: true,
  repeatGuard: true,
  alexaBridgeEnabled: true,
  alexaPort: 8765,
  alexaBudgetMs: 5000,
  alexaAuthUserEnv: 'RETRIEVAL_AUTH_USER',
  alexaAuthPassEnv: 'RETRIEVAL_AUTH_PASS',
  llmProvider: 'local',
  llmModel: 'qwen3:8b',
  sttProvider: 'local-whisper',
  whisperSize: 'turbo',
  ttsProvider: 'kokoro',
  mobileConnectionMode: 'lan',
  mobileLanEndpoint: 'ws://192.168.1.42:8765/ws',
  mobileHandsFree: false,
  theme: 'light',
};

export const REPLY_LANGUAGES = [
  'Auto-detect',
  'English',
  'Spanish',
  'French',
  'German',
  'Hindi',
  'Japanese',
  'Mandarin',
  'Portuguese',
];

export const LLM_PROVIDER_META: Record<
  ProviderId,
  {name: string; envVar: string | null; defaultModel: string; models: string[]; summary: string}
> = {
  local: {
    name: 'Local (Ollama)',
    envVar: null,
    defaultModel: 'qwen3:8b',
    models: ['qwen3:8b', 'qwen3:4b', 'llama3.2:3b', 'qwen2.5:14b', 'qwen2.5:32b'],
    summary: 'Default private on-device inference via Ollama on localhost:11434.',
  },
  openai: {
    name: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4.1-mini',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini'],
    summary: 'Optional cloud fallback configured via environment variable or profile/settings.json.',
  },
  anthropic: {
    name: 'Anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-3-7-sonnet-latest',
    models: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    summary: 'Optional cloud reasoning provider read strictly from your local profile.',
  },
  gemini: {
    name: 'Gemini',
    envVar: 'GEMINI_API_KEY',
    defaultModel: 'gemini-helium',
    models: ['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-neon'],
    summary: 'Fast multimodal provider suited for long meeting summaries and low-latency Alexa queries.',
  },
  groq: {
    name: 'Groq',
    envVar: 'GROQ_API_KEY',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    summary: 'Sub-second hosted inference ideal for meeting Alexa’s strict 5-second fast path.',
  },
};
