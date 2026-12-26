import {useCallback, useEffect, useState} from 'react';
import JSZip from 'jszip';
import {
  Cpu,
  FolderArchive,
  FolderCode,
  Menu,
  Mic,
  Moon,
  Radio,
  SlidersHorizontal,
  Sun,
  Users,
  X,
} from 'lucide-react';
import {CompanionView} from './components/CompanionView';
import {MeetingModeView} from './components/MeetingModeView';
import {AlexaBridgeView} from './components/AlexaBridgeView';
import {ModelAdvisorView} from './components/ModelAdvisorView';
import {SettingsView} from './components/SettingsView';
import {ExpansionFilesView} from './components/ExpansionFilesView';
import {getExpansionFiles} from './data/expansionFiles';
import {
  DEFAULT_SETTINGS,
  type AlexaQueryLog,
  type AppView,
  type ChatMessage,
  type MeetingSummary,
  type VibeBuddySettings,
} from './types/vibebuddy';

const STORAGE_KEYS = {
  settings: 'vibebuddy.settings.v1',
  messages: 'vibebuddy.messages.v1',
  summaries: 'vibebuddy.summaries.v1',
  alexaLogs: 'vibebuddy.alexaLogs.v1',
};

function readStorage<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const NAV_ITEMS: Array<{
  id: AppView;
  label: string;
  breadcrumb: string;
  icon: typeof Mic;
}> = [
  {id: 'companion', label: 'Companion', breadcrumb: 'Voice Companion', icon: Mic},
  {id: 'meeting', label: 'Meeting Mode', breadcrumb: 'Meeting Mode', icon: Users},
  {id: 'alexa', label: 'Alexa Bridge', breadcrumb: 'Alexa Bridge', icon: Radio},
  {id: 'models', label: 'Model Advisor', breadcrumb: 'Model Advisor', icon: Cpu},
  {id: 'settings', label: 'Settings', breadcrumb: 'Settings & BYOK', icon: SlidersHorizontal},
  {id: 'files', label: 'Expansion Files', breadcrumb: 'Expansion Files & PR', icon: FolderCode},
];

export default function App() {
  const [view, setView] = useState<AppView>('companion');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const [settings, setSettings] = useState<VibeBuddySettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...readStorage<Partial<VibeBuddySettings>>(STORAGE_KEYS.settings, {}),
  }));
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    readStorage<ChatMessage[]>(STORAGE_KEYS.messages, [])
  );
  const [summaries, setSummaries] = useState<MeetingSummary[]>(() =>
    readStorage<MeetingSummary[]>(STORAGE_KEYS.summaries, [])
  );
  const [alexaLogs, setAlexaLogs] = useState<AlexaQueryLog[]>(() =>
    readStorage<AlexaQueryLog[]>(STORAGE_KEYS.alexaLogs, [])
  );

  // Sync Tailwind v4 dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  // Persist user data locally in browser
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.messages, JSON.stringify(messages.slice(-60)));
  }, [messages]);
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.summaries, JSON.stringify(summaries.slice(0, 30)));
  }, [summaries]);
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEYS.alexaLogs, JSON.stringify(alexaLogs.slice(0, 25)));
  }, [alexaLogs]);

  const updateSettings = useCallback((patch: Partial<VibeBuddySettings>) => {
    setSettings((prev) => ({...prev, ...patch}));
  }, []);

  const addMessage = useCallback((msg: ChatMessage) => {
    setMessages((prev) => [...prev, msg]);
  }, []);

  const clearMessages = useCallback(() => {
    setMessages([]);
  }, []);

  const saveSummary = useCallback((summary: MeetingSummary) => {
    setSummaries((prev) => [summary, ...prev]);
  }, []);

  const deleteSummary = useCallback((id: string) => {
    setSummaries((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const addAlexaLog = useCallback((entry: AlexaQueryLog) => {
    setAlexaLogs((prev) => [entry, ...prev]);
  }, []);

  const downloadBundleZip = useCallback(async () => {
    setDownloadingZip(true);
    try {
      const zip = new JSZip();
      const files = getExpansionFiles(settings);
      files.forEach((f) => {
        zip.file(f.path, f.content);
      });
      const blob = await zip.generateAsync({type: 'blob'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'vibebuddy-expansion-bundle.zip';
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloadingZip(false);
    }
  }, [settings]);

  const activeNav = NAV_ITEMS.find((n) => n.id === view) ?? NAV_ITEMS[0];

  const handleSelectView = (next: AppView) => {
    setView(next);
    setMobileMenuOpen(false);
  };

  return (
    <div className="flex min-h-screen bg-[#F7F8FA] text-[#0F172A] dark:bg-[#0B0E14] dark:text-[#F1F5F9]">
      {/* Mobile drawer overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar (248px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[248px] flex-col border-r border-slate-200 bg-white transition-transform duration-200 dark:border-slate-800 dark:bg-[#0E121A] lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
          <button
            type="button"
            onClick={() => handleSelectView('companion')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-slate-100"
          >
            VibeBuddy
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-md p-1 text-slate-500 lg:hidden dark:text-slate-400"
            aria-label="Close navigation menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Workspace navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.id === view;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectView(item.id)}
                className={`flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-blue-600'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 px-5 py-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <p className="font-medium text-slate-700 dark:text-slate-300">
            alwaysalearner1234/vibebuddy
          </p>
          <p className="mt-0.5 truncate font-mono text-[11px]">
            feat/meet-zoom-alexa-byok-mobile
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-5 backdrop-blur-sm dark:border-slate-800 dark:bg-[#0E121A]/95 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm whitespace-nowrap">
              <span className="hidden text-slate-500 sm:inline dark:text-slate-400">VibeBuddy</span>
              <span className="hidden text-slate-300 sm:inline dark:text-slate-700">/</span>
              <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                {activeNav.breadcrumb}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                updateSettings({theme: settings.theme === 'dark' ? 'light' : 'dark'})
              }
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Toggle color theme"
            >
              {settings.theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={downloadBundleZip}
              disabled={downloadingZip}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-700"
            >
              <FolderArchive className="h-3.5 w-3.5" />
              {downloadingZip ? 'Packaging...' : 'Export Bundle'}
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1200px] flex-1 px-5 py-7 lg:px-8 lg:py-8">
          {view === 'companion' && (
            <CompanionView
              settings={settings}
              onUpdateSettings={updateSettings}
              messages={messages}
              onAddMessage={addMessage}
              onClearMessages={clearMessages}
            />
          )}
          {view === 'meeting' && (
            <MeetingModeView
              settings={settings}
              onUpdateSettings={updateSettings}
              summaries={summaries}
              onSaveSummary={saveSummary}
              onDeleteSummary={deleteSummary}
            />
          )}
          {view === 'alexa' && (
            <AlexaBridgeView
              settings={settings}
              onUpdateSettings={updateSettings}
              logs={alexaLogs}
              onAddLog={addAlexaLog}
            />
          )}
          {view === 'models' && (
            <ModelAdvisorView settings={settings} onApplyPreset={updateSettings} />
          )}
          {view === 'settings' && (
            <SettingsView settings={settings} onUpdateSettings={updateSettings} />
          )}
          {view === 'files' && (
            <ExpansionFilesView
              settings={settings}
              onDownloadZip={downloadBundleZip}
              downloadingZip={downloadingZip}
            />
          )}
        </main>
      </div>
    </div>
  );
}
