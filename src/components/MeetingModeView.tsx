import {useState} from 'react';
import {Download, FileText, MessageSquarePlus, Play, Trash2, Volume2} from 'lucide-react';
import type {MeetingSummary, TranscriptEntry, VibeBuddySettings} from '../types/vibebuddy';

interface MeetingModeViewProps {
  settings: VibeBuddySettings;
  onUpdateSettings: (patch: Partial<VibeBuddySettings>) => void;
  summaries: MeetingSummary[];
  onSaveSummary: (summary: MeetingSummary) => void;
  onDeleteSummary: (id: string) => void;
}

const SAMPLE_MEETING_TITLE = 'VibeBuddy v2 Extension & Alexa Sync';

function createSampleTranscript(wakeName: string): TranscriptEntry[] {
  return [
    {
      id: 't-1',
      speaker: 'Maya',
      text: 'Let’s lock down the Manifest V3 Chrome extension scope for Google Meet and Zoom Web first.',
      timestamp: '10:02:14',
    },
    {
      id: 't-2',
      speaker: 'Arjun',
      text: 'The offscreen document resamples tab audio to 16 kHz PCM16 and keeps the call audible in speakers.',
      timestamp: '10:03:02',
    },
    {
      id: 't-3',
      speaker: 'Elena',
      text: 'For Alexa, we must keep POST /query under a 5-second budget so we never trip Amazon’s 8-second cutoff.',
      timestamp: '10:04:19',
    },
    {
      id: 't-4',
      speaker: 'Maya',
      text: `${wakeName}, what should we test first before opening the pull request on GitHub?`,
      timestamp: '10:05:08',
      isWakeTrigger: true,
    },
    {
      id: 't-5',
      speaker: 'Arjun',
      text: 'I will verify .gitignore excludes profile/ and alexa-skill/config.js by Friday afternoon. Elena will document the ngrok tunnel setup in README.md.',
      timestamp: '10:06:31',
    },
  ];
}

function summaryToMarkdown(summary: MeetingSummary): string {
  const decisions = summary.keyDecisions.map((d) => `- ${d}`).join('\n');
  const actions = summary.actionItems
    .map((a) => `- [ ] **${a.owner}**: ${a.task} *(Due: ${a.due})*`)
    .join('\n');
  const questions = summary.openQuestions.map((q) => `- ${q}`).join('\n');

  return `# ${summary.title}

- **Platform:** ${summary.sourcePlatform}
- **Saved:** ${summary.createdAt}
- **Participants:** ${summary.participants.join(', ') || 'Not listed'}

## Summary
${summary.executiveSummary}

## Key Decisions
${decisions || '- None recorded'}

## Action Items
${actions || '- None recorded'}

## Open Questions
${questions || '- None recorded'}
`;
}

export function MeetingModeView({
  settings,
  onUpdateSettings,
  summaries,
  onSaveSummary,
  onDeleteSummary,
}: MeetingModeViewProps) {
  const [meetingTitle, setMeetingTitle] = useState(SAMPLE_MEETING_TITLE);
  const [platform, setPlatform] = useState<'Google Meet' | 'Zoom Web'>('Google Meet');
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [speakerInput, setSpeakerInput] = useState('Maya');
  const [lineInput, setLineInput] = useState('');
  const [wakeAnswer, setWakeAnswer] = useState<{question: string; answer: string; elapsedMs: number} | null>(null);
  const [queryingWake, setQueryingWake] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeSummaryId, setActiveSummaryId] = useState<string | null>(summaries[0]?.id ?? null);

  const activeSummary = summaries.find((s) => s.id === activeSummaryId) ?? summaries[0] ?? null;

  const formattedTranscript = transcript
    .map((entry) => `[${entry.timestamp}] ${entry.speaker}: ${entry.text}`)
    .join('\n');

  const askWakeQuestion = async (questionText: string, linesForContext?: TranscriptEntry[]) => {
    setError(null);
    setQueryingWake(true);
    try {
      const ctx = (linesForContext ?? transcript)
        .map((e) => `[${e.timestamp}] ${e.speaker}: ${e.text}`)
        .join('\n');
      const res = await fetch('/api/meeting/query', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          transcript: ctx,
          question: questionText,
          wakeName: settings.wakeName,
          language: settings.replyLanguage,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setWakeAnswer({question: questionText, answer: data.answer, elapsedMs: data.elapsedMs});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to answer wake-name query.');
    } finally {
      setQueryingWake(false);
    }
  };

  const addLine = () => {
    const text = lineInput.trim();
    if (!text) return;
    const isWakeTrigger = text.toLowerCase().includes(settings.wakeName.toLowerCase());
    const entry: TranscriptEntry = {
      id: `line-${Date.now()}`,
      speaker: speakerInput.trim() || 'Participant',
      text,
      timestamp: new Date().toLocaleTimeString([], {hour12: false}),
      isWakeTrigger,
    };
    const next = [...transcript, entry];
    setTranscript(next);
    setLineInput('');
    if (isWakeTrigger) {
      askWakeQuestion(text, next);
    }
  };

  const generateSummary = async () => {
    if (transcript.length === 0) {
      setError('Add transcript lines or load the sample call before ending the meeting.');
      return;
    }
    setError(null);
    setSummarizing(true);
    try {
      const res = await fetch('/api/meeting/summarize', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          transcript: formattedTranscript,
          meetingTitle: meetingTitle.trim() || 'Meeting Notes',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      const saved: MeetingSummary = {
        id: `sum-${Date.now()}`,
        createdAt: new Date().toLocaleString(),
        sourcePlatform: platform,
        title: data.summary.title || meetingTitle,
        executiveSummary: data.summary.executiveSummary,
        participants: data.summary.participants || [],
        keyDecisions: data.summary.keyDecisions || [],
        actionItems: data.summary.actionItems || [],
        openQuestions: data.summary.openQuestions || [],
      };
      onSaveSummary(saved);
      setActiveSummaryId(saved.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate meeting summary.');
    } finally {
      setSummarizing(false);
    }
  };

  const downloadMarkdown = (summary: MeetingSummary) => {
    const blob = new Blob([summaryToMarkdown(summary)], {type: 'text/markdown;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${summary.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const speakWakeReply = () => {
    if (!wakeAnswer || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(wakeAnswer.answer));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Meeting Mode
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Passive transcript buffering for Google Meet and Zoom Web. Speaks only when someone says “{settings.wakeName}” and saves summaries locally to <code className="font-mono text-xs">profile/chats/</code>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80">
            {(['Google Meet', 'Zoom Web'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setPlatform(tab)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  platform === tab
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setTranscript(createSampleTranscript(settings.wakeName));
              setError(null);
            }}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Play className="h-3.5 w-3.5" />
            Load sample call
          </button>
        </div>
      </div>

      {/* Audio gate bypass controls matching extension/ -> vibebuddy.py spec */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 md:grid-cols-3 dark:border-slate-800 dark:bg-[#121620]">
        <label className="flex cursor-pointer items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Meeting Mode active</p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Accepts 16 kHz PCM stream from Chrome extension.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.meetingModeEnabled}
            onChange={(e) => onUpdateSettings({meetingModeEnabled: e.target.checked})}
            className="mt-1 h-4 w-4 accent-blue-600"
          />
        </label>

        <label className="flex cursor-pointer items-start justify-between gap-3 md:border-l md:border-slate-200 md:pl-4 dark:md:border-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Bypass sherpa-onnx check</p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Transcribes all call participants, not only your voice.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.bypassSpeakerVerification}
            onChange={(e) => onUpdateSettings({bypassSpeakerVerification: e.target.checked})}
            className="mt-1 h-4 w-4 accent-blue-600"
          />
        </label>

        <label className="flex cursor-pointer items-start justify-between gap-3 md:border-l md:border-slate-200 md:pl-4 dark:md:border-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Bypass distant-voice gate</p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Prevents quieter remote speakers from being dropped.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.bypassDistantVoiceGate}
            onChange={(e) => onUpdateSettings({bypassDistantVoiceGate: e.target.checked})}
            className="mt-1 h-4 w-4 accent-blue-600"
          />
        </label>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Transcript buffer */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#121620] lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <input
              type="text"
              value={meetingTitle}
              onChange={(e) => setMeetingTitle(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-slate-900 focus:outline-none dark:text-slate-100"
              aria-label="Meeting title"
            />
            <button
              type="button"
              onClick={generateSummary}
              disabled={summarizing || transcript.length === 0}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-blue-700 disabled:opacity-40"
            >
              <FileText className="h-3.5 w-3.5" />
              {summarizing ? 'Summarizing...' : 'End call & summarize'}
            </button>
          </div>

          <div className="max-h-[340px] min-h-[240px] space-y-2.5 overflow-y-auto px-5 py-4">
            {transcript.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center">
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Transcript buffer is empty
                </p>
                <p className="mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400">
                  Load the sample call above or append speaker lines below. Include “{settings.wakeName}” to trigger a live spoken Q&A answer.
                </p>
              </div>
            ) : (
              transcript.map((line) => (
                <div
                  key={line.id}
                  className={`rounded-lg px-3.5 py-2.5 text-sm ${
                    line.isWakeTrigger
                      ? 'bg-blue-50 text-slate-900 dark:bg-blue-950/35 dark:text-slate-100'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-slate-900 dark:text-slate-200">
                      {line.speaker}
                      {line.isWakeTrigger && (
                        <span className="ml-2 font-normal text-blue-600 dark:text-blue-400">
                          Wake trigger
                        </span>
                      )}
                    </span>
                    <span className="font-mono tabular-nums">{line.timestamp}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-700 dark:text-slate-300">{line.text}</p>
                  {line.isWakeTrigger && (
                    <button
                      type="button"
                      onClick={() => askWakeQuestion(line.text)}
                      disabled={queryingWake}
                      className="mt-2 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      {queryingWake ? 'Answering...' : `Ask ${settings.wakeName} to reply`}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {wakeAnswer && (
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {settings.wakeName} spoken reply
                  <span className="ml-2 font-mono font-normal text-slate-500 tabular-nums">
                    {(wakeAnswer.elapsedMs / 1000).toFixed(2)}s
                  </span>
                </span>
                <button
                  type="button"
                  onClick={speakWakeReply}
                  className="flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  Play aloud
                </button>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {wakeAnswer.answer}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 p-4 dark:border-slate-800">
            <input
              type="text"
              value={speakerInput}
              onChange={(e) => setSpeakerInput(e.target.value)}
              placeholder="Speaker"
              className="h-9 w-28 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              value={lineInput}
              onChange={(e) => setLineInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addLine();
              }}
              placeholder={`Add line (mention "${settings.wakeName}" for live Q&A)...`}
              className="h-9 min-w-[180px] flex-1 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={addLine}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-900 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Append
            </button>
          </div>
        </section>

        {/* Saved meeting summaries */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620] lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Saved summaries
            </h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {summaries.length} in profile/chats/
            </span>
          </div>

          {summaries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 px-4 py-8 text-center dark:border-slate-800">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No summaries yet
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Click “End call & summarize” to generate structured notes, decisions, and action items.
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                {summaries.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setActiveSummaryId(s.id)}
                    className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                      activeSummary?.id === s.id
                        ? 'bg-slate-900 text-white dark:bg-blue-600'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="truncate font-medium">{s.title}</span>
                    <span className="ml-2 shrink-0 opacity-75">{s.sourcePlatform}</span>
                  </button>
                ))}
              </div>

              {activeSummary && (
                <div className="space-y-4 border-t border-slate-200 pt-4 text-sm dark:border-slate-800">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeSummary.title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {activeSummary.sourcePlatform} · {activeSummary.createdAt}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => downloadMarkdown(activeSummary)}
                        className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800"
                        aria-label="Download markdown summary"
                      >
                        <Download className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSummary(activeSummary.id)}
                        className="rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600 dark:text-slate-400 dark:hover:bg-red-950/40"
                        aria-label="Delete summary"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <p className="leading-relaxed text-slate-700 dark:text-slate-300">
                    {activeSummary.executiveSummary}
                  </p>

                  {activeSummary.actionItems.length > 0 && (
                    <div>
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Action items
                      </h4>
                      <ul className="mt-1.5 space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                        {activeSummary.actionItems.map((item, idx) => (
                          <li key={idx} className="flex items-baseline justify-between gap-2">
                            <span>
                              <span className="font-medium text-slate-900 dark:text-slate-100">
                                {item.owner}:
                              </span>{' '}
                              {item.task}
                            </span>
                            <span className="shrink-0 font-mono text-slate-500 tabular-nums">
                              {item.due}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeSummary.keyDecisions.length > 0 && (
                    <div>
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Key decisions
                      </h4>
                      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-700 dark:text-slate-300">
                        {activeSummary.keyDecisions.map((d, i) => (
                          <li key={i}>{d}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
