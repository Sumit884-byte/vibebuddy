import {useState} from 'react';
import {Check, Copy, Send, ShieldCheck} from 'lucide-react';
import type {AlexaQueryLog, VibeBuddySettings} from '../types/vibebuddy';

interface AlexaBridgeViewProps {
  settings: VibeBuddySettings;
  onUpdateSettings: (patch: Partial<VibeBuddySettings>) => void;
  logs: AlexaQueryLog[];
  onAddLog: (entry: AlexaQueryLog) => void;
}

const SAMPLE_ALEXA_QUERIES = [
  'What is the difference between Kokoro and Chatterbox TTS?',
  'Explain why HTTP Basic Auth is enabled on POST /query in one sentence.',
  'How do I start a Cloudflare Tunnel for port 8765?',
];

export function AlexaBridgeView({
  settings,
  onUpdateSettings,
  logs,
  onAddLog,
}: AlexaBridgeViewProps) {
  const [queryText, setQueryText] = useState(SAMPLE_ALEXA_QUERIES[0]);
  const [simulateAuthHeader, setSimulateAuthHeader] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<AlexaQueryLog | null>(logs[0] ?? null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const runTest = async (textOverride?: string) => {
    const q = (textOverride ?? queryText).trim();
    if (!q) return;
    setError(null);
    setLoading(true);
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      if (simulateAuthHeader) {
        headers.Authorization = 'Basic ' + btoa('demo-user:env-configured');
      }
      const res = await fetch('/api/alexa/query', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: q,
          wakeName: settings.wakeName,
          requireAuthHeader: true,
          budgetMs: settings.alexaBudgetMs,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request returned ${res.status}`);
      }
      const entry: AlexaQueryLog = {
        id: `alexa-${Date.now()}`,
        query: q,
        outputSpeech: data.outputSpeech,
        ssml: data.ssml,
        elapsedMs: data.elapsedMs,
        budgetMs: data.budgetMs,
        budgetStatus: data.budgetStatus,
        timestamp: new Date().toLocaleTimeString([], {hour12: false}),
        alexaResponse: data.alexaResponse,
      };
      setLatest(entry);
      onAddLog(entry);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach POST /query endpoint.');
    } finally {
      setLoading(false);
    }
  };

  const copyCommand = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedCmd(id);
    setTimeout(() => setCopiedCmd(null), 1600);
  };

  const elapsedPct = latest ? Math.min(100, (latest.elapsedMs / 8000) * 100) : 0;
  const budgetPct = Math.min(100, (settings.alexaBudgetMs / 8000) * 100);

  const ngrokCmd = `ngrok http ${settings.alexaPort}`;
  const cfCmd = `cloudflared tunnel --url http://localhost:${settings.alexaPort}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Alexa Bridge
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Tests VibeBuddy’s Basic-Auth-protected <code className="font-mono text-xs">POST /query</code> fast path against a {(settings.alexaBudgetMs / 1000).toFixed(1)}s budget inside Alexa’s 8.0s hard timeout.
          </p>
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={settings.alexaBridgeEnabled}
            onChange={(e) => onUpdateSettings({alexaBridgeEnabled: e.target.checked})}
            className="h-4 w-4 accent-blue-600"
          />
          Bridge enabled
        </label>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left: Interactive fast-path tester */}
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] lg:col-span-7">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              AMAZON.SearchQuery tester
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Dispatches a fast-path request with minimal reasoning so replies remain under 5 seconds for Echo playback.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {SAMPLE_ALEXA_QUERIES.map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => {
                  setQueryText(sample);
                  runTest(sample);
                }}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-left text-xs text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/50"
              >
                {sample}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runTest();
            }}
            className="flex flex-col gap-3 sm:flex-row"
          >
            <input
              type="text"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Alexa, ask VibeBuddy..."
              className="h-10 flex-1 rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={loading || !queryText.trim()}
              className="flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 hover:bg-blue-700 disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
              {loading ? 'Querying...' : 'Send POST /query'}
            </button>
          </form>

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-2.5 text-xs dark:border-slate-800">
            <span className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              <ShieldCheck className="h-4 w-4 text-slate-500" />
              Include HTTP Basic Auth header (uncheck to verify 401 guard)
            </span>
            <input
              type="checkbox"
              checked={simulateAuthHeader}
              onChange={(e) => setSimulateAuthHeader(e.target.checked)}
              className="h-4 w-4 accent-blue-600"
            />
          </label>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          )}

          {/* Timeout budget bar */}
          <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-slate-900 dark:text-slate-100">
                Timeout budget gauge
              </span>
              <span className="font-mono text-slate-600 tabular-nums dark:text-slate-400">
                {latest ? `${latest.elapsedMs} ms` : '— ms'} / 8,000 ms limit
              </span>
            </div>

            <div className="relative h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                className={`h-full transition-all duration-300 ${
                  !latest
                    ? 'w-0'
                    : latest.budgetStatus === 'within_budget'
                      ? 'bg-emerald-600'
                      : latest.budgetStatus === 'near_limit'
                        ? 'bg-amber-500'
                        : 'bg-red-600'
                }`}
                style={{width: `${elapsedPct}%`}}
              />
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-slate-900 dark:bg-slate-100"
                style={{left: `${budgetPct}%`}}
                title={`Target budget: ${settings.alexaBudgetMs}ms`}
              />
            </div>

            <div className="flex items-center justify-between font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
              <span>0s</span>
              <span>{(settings.alexaBudgetMs / 1000).toFixed(1)}s fast-path target</span>
              <span>8.0s Echo cutoff</span>
            </div>
          </div>

          {latest && (
            <div className="space-y-3 rounded-lg bg-slate-50 p-4 dark:bg-slate-900/70">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Spoken outputSpeech
                </span>
                <span
                  className={`font-medium ${
                    latest.budgetStatus === 'within_budget'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : latest.budgetStatus === 'near_limit'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {latest.budgetStatus === 'within_budget'
                    ? 'Within 5s budget'
                    : latest.budgetStatus === 'near_limit'
                      ? 'Near 8s limit'
                      : 'Timeout risk'}
                </span>
              </div>
              <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                {latest.outputSpeech}
              </p>
              <pre className="overflow-x-auto rounded-md border border-slate-200 bg-white p-3 font-mono text-[11px] text-slate-700 dark:border-slate-800 dark:bg-[#0B0E14] dark:text-slate-300">
                {JSON.stringify(latest.alexaResponse, null, 2)}
              </pre>
            </div>
          )}
        </section>

        {/* Right: Tunnel & env var setup */}
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] lg:col-span-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Tunnel & Basic Auth setup
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Expose your local aiohttp server safely to Amazon’s Alexa Hosted Skill over HTTPS. Credentials stay strictly in environment variables or git-ignored <code className="font-mono">alexa-skill/config.js</code>.
            </p>
          </div>

          <div className="space-y-3">
            {[
              {id: 'ngrok', label: 'ngrok tunnel', cmd: ngrokCmd},
              {id: 'cf', label: 'Cloudflare Quick Tunnel', cmd: cfCmd},
            ].map((item) => (
              <div key={item.id} className="space-y-1.5">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {item.label}
                </span>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                  <code className="truncate font-mono text-xs text-slate-800 dark:text-slate-200">
                    {item.cmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyCommand(item.id, item.cmd)}
                    className="shrink-0 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    aria-label={`Copy ${item.label} command`}
                  >
                    {copiedCmd === item.id ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Required Alexa Skill env vars
            </h3>
            <div className="mt-2.5 divide-y divide-slate-100 font-mono text-xs dark:divide-slate-800">
              {[
                {key: 'RETRIEVAL_SERVICE_URL', desc: 'HTTPS tunnel URL'},
                {key: settings.alexaAuthUserEnv, desc: 'Basic Auth username'},
                {key: settings.alexaAuthPassEnv, desc: 'Basic Auth password'},
              ].map((row) => (
                <div key={row.key} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate text-slate-900 dark:text-slate-200">{row.key}</span>
                  <span className="shrink-0 font-sans text-slate-500 dark:text-slate-400">
                    {row.desc}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Fast-path budget ({(settings.alexaBudgetMs / 1000).toFixed(1)}s)
            </label>
            <input
              type="range"
              min={2500}
              max={7000}
              step={500}
              value={settings.alexaBudgetMs}
              onChange={(e) => onUpdateSettings({alexaBudgetMs: Number(e.target.value)})}
              className="mt-2 w-full accent-blue-600"
            />
          </div>
        </section>
      </div>

      {/* Recent query log table */}
      {logs.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#121620]">
          <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent fast-path checks
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Time</th>
                  <th className="px-5 py-2.5 font-medium">Voice query</th>
                  <th className="px-5 py-2.5 font-medium text-right">Latency</th>
                  <th className="px-5 py-2.5 font-medium text-right">Budget status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {logs.slice(0, 6).map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setLatest(row)}
                    className="cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <td className="px-5 py-2.5 font-mono text-slate-500 tabular-nums dark:text-slate-400">
                      {row.timestamp}
                    </td>
                    <td className="max-w-md truncate px-5 py-2.5 text-slate-900 dark:text-slate-100">
                      {row.query}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono text-slate-700 tabular-nums dark:text-slate-300">
                      {row.elapsedMs} ms
                    </td>
                    <td className="px-5 py-2.5 text-right font-medium text-slate-700 dark:text-slate-300">
                      {row.budgetStatus === 'within_budget'
                        ? 'Pass'
                        : row.budgetStatus === 'near_limit'
                          ? 'Tight'
                          : 'Over limit'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
