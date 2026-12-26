import {useState} from 'react';
import {Check, Copy, Download, FileCode2, FolderArchive} from 'lucide-react';
import {getExpansionFiles} from '../data/expansionFiles';
import type {ExpansionFile, VibeBuddySettings} from '../types/vibebuddy';

interface ExpansionFilesViewProps {
  settings: VibeBuddySettings;
  onDownloadZip: () => void;
  downloadingZip: boolean;
}

const CATEGORIES: Array<{id: 'all' | ExpansionFile['category']; label: string}> = [
  {id: 'all', label: 'All files'},
  {id: 'extension', label: 'Extension'},
  {id: 'alexa-skill', label: 'Alexa'},
  {id: 'mobile', label: 'Mobile'},
  {id: 'python', label: 'Python'},
  {id: 'docs', label: 'PR & Docs'},
];

const PR_CHECKLIST = [
  'Preserved existing .gitignore entries (profile/, models/, .venv/) and appended only new ignores',
  'Preserved original README.md (logo, download buttons, screenshots, install guide intact)',
  'No AI Studio leftovers pushed (no metadata.json, server.ts, root package.json, or public/assets/aistudio/)',
  'Default runtime stays local-first (Ollama qwen3:8b + Whisper + Kokoro) bound to 127.0.0.1',
  'Rebuilt web frontend inside web/ (cd web && npm run build) and tested Meet/Zoom + Alexa /query',
];

function ArchitectureDiagrams() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {/* Core Local Pipeline */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          Core Local Pipeline
        </h3>
        <svg viewBox="0 0 280 120" className="mt-3 w-full" aria-label="Core local voice pipeline diagram">
          <g fill="none" stroke="currentColor" strokeWidth="1.2" className="text-slate-300 dark:text-slate-700">
            <rect x="6" y="40" width="58" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="78" y="40" width="58" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="150" y="40" width="56" height="38" rx="6" className="fill-blue-50 stroke-blue-500 dark:fill-blue-950/40" />
            <rect x="220" y="40" width="54" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <path d="M64 59h14M136 59h14M206 59h14" />
          </g>
          <g className="fill-slate-800 text-[9px] font-medium dark:fill-slate-200" textAnchor="middle">
            <text x="35" y="56">16 kHz</text>
            <text x="35" y="68">Mic / WS</text>
            <text x="107" y="56">Whisper</text>
            <text x="107" y="68">STT</text>
            <text x="178" y="56">Ollama</text>
            <text x="178" y="68">/ BYOK</text>
            <text x="247" y="56">Kokoro</text>
            <text x="247" y="68">TTS</text>
          </g>
          <text x="140" y="102" textAnchor="middle" className="fill-slate-500 text-[8.5px] dark:fill-slate-400">
            Smart barge-in · repeat guard · language lock
          </text>
        </svg>
      </div>

      {/* Meet / Zoom Extension */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          Google Meet / Zoom Extension
        </h3>
        <svg viewBox="0 0 280 120" className="mt-3 w-full" aria-label="Chrome extension Meeting Mode diagram">
          <g fill="none" stroke="currentColor" strokeWidth="1.2" className="text-slate-300 dark:text-slate-700">
            <rect x="6" y="40" width="60" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="80" y="40" width="62" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="156" y="40" width="54" height="38" rx="6" className="fill-blue-50 stroke-blue-500 dark:fill-blue-950/40" />
            <rect x="224" y="40" width="50" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <path d="M66 59h14M142 59h14M210 59h14" />
          </g>
          <g className="fill-slate-800 text-[9px] font-medium dark:fill-slate-200" textAnchor="middle">
            <text x="36" y="56">Meet /</text>
            <text x="36" y="68">Zoom Tab</text>
            <text x="111" y="56">Offscreen</text>
            <text x="111" y="68">PCM16</text>
            <text x="183" y="56">Meeting</text>
            <text x="183" y="68">Mode</text>
            <text x="249" y="56">profile/</text>
            <text x="249" y="68">chats/</text>
          </g>
          <text x="140" y="102" textAnchor="middle" className="fill-slate-500 text-[8.5px] dark:fill-slate-400">
            Bypasses sherpa-onnx · wake-name Q&A · summary
          </text>
        </svg>
      </div>

      {/* Alexa Bridge */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          Alexa Bridge Fast Path
        </h3>
        <svg viewBox="0 0 280 120" className="mt-3 w-full" aria-label="Alexa Hosted Skill bridge diagram">
          <g fill="none" stroke="currentColor" strokeWidth="1.2" className="text-slate-300 dark:text-slate-700">
            <rect x="6" y="40" width="56" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="76" y="40" width="60" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="150" y="40" width="56" height="38" rx="6" className="fill-slate-50 dark:fill-slate-900" />
            <rect x="220" y="40" width="54" height="38" rx="6" className="fill-blue-50 stroke-blue-500 dark:fill-blue-950/40" />
            <path d="M62 59h14M136 59h14M206 59h14" />
          </g>
          <g className="fill-slate-800 text-[9px] font-medium dark:fill-slate-200" textAnchor="middle">
            <text x="34" y="56">Echo</text>
            <text x="34" y="68">Device</text>
            <text x="106" y="56">Alexa</text>
            <text x="106" y="68">Skill</text>
            <text x="178" y="56">ngrok /</text>
            <text x="178" y="68">Tunnel</text>
            <text x="247" y="56">POST</text>
            <text x="247" y="68">/query</text>
          </g>
          <text x="140" y="102" textAnchor="middle" className="fill-slate-500 text-[8.5px] dark:fill-slate-400">
            HTTP Basic Auth · 5.0s budget inside 8.0s limit
          </text>
        </svg>
      </div>
    </div>
  );
}

export function ExpansionFilesView({
  settings,
  onDownloadZip,
  downloadingZip,
}: ExpansionFilesViewProps) {
  const files = getExpansionFiles(settings);
  const [category, setCategory] = useState<'all' | ExpansionFile['category']>('all');
  const [selectedPath, setSelectedPath] = useState<string>(files[0].path);
  const [copied, setCopied] = useState(false);
  const [checked, setChecked] = useState<Record<number, boolean>>({});

  const visibleFiles = category === 'all' ? files : files.filter((f) => f.category === category);
  const activeFile =
    visibleFiles.find((f) => f.path === selectedPath) ?? visibleFiles[0] ?? files[0];

  const copyFile = async () => {
    await navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const downloadSingle = () => {
    const blob = new Blob([activeFile.content], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.path.split('/').pop() || 'file.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Expansion Files & PR Guide
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Ready-to-commit files for <code className="font-mono text-xs">alwaysalearner1234/vibebuddy</code> on branch <code className="font-mono text-xs">feat/meet-zoom-alexa-byok-mobile</code>.
          </p>
        </div>

        <button
          type="button"
          onClick={onDownloadZip}
          disabled={downloadingZip}
          className="flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-blue-700 disabled:opacity-50"
        >
          <FolderArchive className="h-3.5 w-3.5" />
          {downloadingZip ? 'Packaging...' : 'Download bundle (.zip)'}
        </button>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
        <strong>Merge-safe export:</strong> Do not push this AI Studio workspace directly into{' '}
        <code className="font-mono">Sumit884-byte/vibebuddy</code>. Download the bundle above and copy only{' '}
        <code className="font-mono">extension/</code>, <code className="font-mono">alexa-skill/</code>,{' '}
        <code className="font-mono">mobile/</code>, and <code className="font-mono">vibebuddy_addons/</code>{' '}
        into your local clone, keeping the original <code className="font-mono">README.md</code>,{' '}
        <code className="font-mono">.gitignore</code> (<code className="font-mono">profile/</code>,{' '}
        <code className="font-mono">models/</code>, <code className="font-mono">.venv/</code>), and{' '}
        <code className="font-mono">web/</code> build intact.
      </div>

      <ArchitectureDiagrams />

      {/* File browser + code viewer */}
      <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-12">
        <aside className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620] lg:col-span-4">
          <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(c.id)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  category === c.id
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className="mt-3 space-y-1">
            {visibleFiles.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-mono text-xs transition-colors ${
                  activeFile.path === file.path
                    ? 'bg-slate-900 text-white dark:bg-blue-600'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/60'
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate">{file.path}</span>
              </button>
            ))}
          </div>
        </aside>

        <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#121620] lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <div className="min-w-0">
              <p className="truncate font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                {activeFile.path}
              </p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {activeFile.description}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={copyFile}
                className="flex h-8 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={downloadSingle}
                className="flex h-8 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                Save
              </button>
            </div>
          </div>

          <pre className="max-h-[420px] flex-1 overflow-auto bg-slate-50 p-5 font-mono text-xs leading-relaxed text-slate-800 dark:bg-[#0B0E14] dark:text-slate-300">
            {activeFile.content}
          </pre>
        </section>
      </div>

      {/* PR verification checklist */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620]">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Pre-PR verification checklist
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {PR_CHECKLIST.map((item, idx) => (
            <label
              key={item}
              className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-100 px-3.5 py-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800/40"
            >
              <input
                type="checkbox"
                checked={Boolean(checked[idx])}
                onChange={(e) => setChecked((prev) => ({...prev, [idx]: e.target.checked}))}
                className="mt-0.5 h-3.5 w-3.5 accent-blue-600"
              />
              <span className={checked[idx] ? 'line-through opacity-60' : ''}>{item}</span>
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}
