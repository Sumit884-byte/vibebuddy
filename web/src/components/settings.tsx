import { useEffect, useState, type ReactNode } from "react"
import { Settings2 } from "lucide-react"

import { HearingSection, VoiceSection, WordsSection } from "@/components/personalize"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger,
} from "@/components/ui/sheet"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { useBuddy } from "@/lib/buddy"

type Buddy = ReturnType<typeof useBuddy>

/** Look-and-feel switches that only live in this browser. */
export type UiPrefs = { animations: boolean; searchCards: boolean }

type Toggle = { key: string; label: string; hint: string; needs?: string }

const GROUPS: { title: string; toggles: Toggle[] }[] = [
  {
    title: "Conversation",
    toggles: [
      { key: "personality", label: "Personality", hint: "Warm, playful, has favourites and opinions. Off: neutral assistant." },
      { key: "greeting", label: "Greeting", hint: "Say hi when you press Start." },
      { key: "remember_chat", label: "Remember our conversations", hint: "Save every chat on this computer so you can reopen it from Chats. Off: new chats aren't saved." },
      { key: "expressive_voice", label: "Expressive voice", hint: "Laughs, sighs and moods (happy, angry, whispering…), in English and Hindi, in your chosen voice. Apple Silicon Macs; the first start downloads about 2 GB. Speaking speed applies to the standard voice only." },
      { key: "role_play", label: "Role-play", hint: "Say “act like a Japanese girl” or “be a pirate” and it becomes that character, with a made-up name and life story, a voice to match, and a mood that changes a little each time. Say “be yourself again” to stop. The character stays with that chat." },
      { key: "math_code", label: "Math with code", hint: "For sums, percentages, bill splits, interest, dates and conversions it writes a few lines of Python and runs them, so the numbers come out exact. The code runs in a locked-down sandbox and shows up in the chat." },
      { key: "deep_thinking", label: "Think deeply", hint: "Reason step by step before answering hard questions (why, how, compare, maths, plans) or when you say “think carefully” / “soch ke batao”. Takes a few seconds longer." },
      { key: "learn_words", label: "Learn words by voice", hint: "“{name}, remember the name …” saves it." },
      { key: "meeting_mode", label: "Google Meet & Zoom", hint: "Join your Google Meet and Zoom Web calls through the VibeBuddy browser extension (see extension/README.md). It says hello so everyone knows it's listening, answers out loud when someone says “{name}”, and saves notes with action items in Chats when the call ends. It can only talk while your mic is on in the call." },
      { key: "alexa_enabled", label: "Alexa bridge (POST /query)", hint: "Enable the Basic-Auth-protected 5-second fast-path endpoint for alexa-skill/. Configure RETRIEVAL_AUTH_USER and RETRIEVAL_AUTH_PASS in your environment." },
      { key: "update_check", label: "Tell me about updates", hint: "Once a day, check GitHub for a new version and show a notice. It never installs anything by itself." },
    ],
  },
  {
    title: "Search",
    toggles: [
      { key: "web_search", label: "Web search", hint: "Look things up for news, scores, prices and facts, across several search engines." },
      { key: "read_pages", label: "Read the top pages", hint: "Open the best results for details instead of only snippets. Adds about a second.", needs: "web_search" },
      { key: "weather", label: "Live weather", hint: "Current weather and a 3-day forecast from Open-Meteo." },
      { key: "search_filler", label: "“Let me look that up”", hint: "Say something while searching or thinking." },
    ],
  },
  {
    title: "Talking over {name}",
    toggles: [
      { key: "talk_over", label: "Interrupt by talking", hint: "Talk while {name} speaks to cut in." },
      { key: "smart_interrupt", label: "Smart interruptions", hint: "Pause first; keep going if it was just “mm-hmm”, a cough or noise.", needs: "talk_over" },
    ],
  },
  {
    title: "Language",
    toggles: [
      { key: "regional_model", label: "Stronger model for Indian languages", hint: "For Bengali, Tamil, Telugu, Marathi and others, use gpt-oss:20b if it’s installed (ollama pull gpt-oss:20b, 13 GB). qwen3:8b writes them poorly." },
      { key: "indian_pronunciation", label: "Indian pronunciation", hint: "Say Hindi words and Indian names with an Indian accent." },
    ],
  },
  {
    title: "Your voice & hearing",
    toggles: [
      { key: "voice_lock", label: "Only answer my voice", hint: "Once learned, ignore other people, the TV and videos." },
      { key: "adapt_voice", label: "Keep learning my voice", hint: "Get a little more used to you every time you talk.", needs: "voice_lock" },
      { key: "clean_hearing", label: "Ignore background noise", hint: "A neural speech detector (Silero VAD) so fans, traffic and TV hiss don't start a turn." },
      { key: "close_talk", label: "Ignore distant voices", hint: "Skip chatter, the TV and people across the room: only voices close to the mic count." },
      { key: "ignore_noise", label: "Ignore yawns and noises", hint: "Skip sighs, coughs, laughs and sounds Whisper turns into made-up sentences." },
      { key: "ai_cleanup", label: "AI cleanup of what it heard", hint: "The AI fixes sound-alike words, ums and punctuation in Whisper’s transcript, using the conversation." },
      { key: "recheck_misheard", label: "Re-check when misheard", hint: "Repeat yourself or say “you misheard” to re-listen with the accurate model." },
      { key: "auto_upgrade", label: "Upgrade hearing automatically", hint: "Use the accurate model for a language after 3 mistakes in it.", needs: "recheck_misheard" },
    ],
  },
]

// Kokoro's voices, by accent. They all speak English (British ones with British
// pronunciation); each also speaks its own language natively.
const VOICE_GROUPS: [string, [string, string][]][] = [
  ["Indian", [["hf_alpha", "Alpha · female"], ["hf_beta", "Beta · female"], ["hm_omega", "Omega · male"], ["hm_psi", "Psi · male"]]],
  ["American", [["af_heart", "Heart · female"], ["af_bella", "Bella · female"], ["af_nicole", "Nicole · female, soft"], ["af_sky", "Sky · female"], ["am_adam", "Adam · male"], ["am_michael", "Michael · male"], ["am_puck", "Puck · male, playful"]]],
  ["British", [["bf_emma", "Emma · female"], ["bf_lily", "Lily · female"], ["bf_isabella", "Isabella · female"], ["bm_george", "George · male"], ["bm_fable", "Fable · male, storyteller"], ["bm_lewis", "Lewis · male"]]],
  ["Japanese", [["jf_alpha", "Alpha · female"], ["jf_tebukuro", "Tebukuro · female, bright"], ["jf_nezumi", "Nezumi · female"], ["jm_kumo", "Kumo · male"]]],
  ["Chinese", [["zf_xiaoxiao", "Xiaoxiao · female"], ["zf_xiaobei", "Xiaobei · female"], ["zm_yunxi", "Yunxi · male"], ["zm_yunjian", "Yunjian · male"]]],
  ["Spanish", [["ef_dora", "Dora · female"], ["em_alex", "Alex · male"]]],
  ["French", [["ff_siwis", "Siwis · female"]]],
  ["Italian", [["if_sara", "Sara · female"], ["im_nicola", "Nicola · male"]]],
  ["Brazilian", [["pf_dora", "Dora · female"], ["pm_alex", "Alex · male"]]],
]

/** The user picks what their assistant is called; it answers to that name. */
function AssistantName({ r }: { r: Buddy }) {
  const saved = r.name
  const [name, setName] = useState(saved)
  useEffect(() => setName(saved), [saved])
  const save = () => {
    const clean = name.trim().slice(0, 30)
    if (!clean) return setName(saved)
    if (clean !== saved) r.setSettings({ assistant_name: clean })
  }
  return (
    <section className="space-y-2">
      <Label className="text-sm">Your assistant's name</Label>
      <p className="text-xs text-muted-foreground">Call it anything. It answers to this name and introduces itself with it.</p>
      <Input
        value={name}
        placeholder="e.g. Buddy"
        maxLength={30}
        disabled={!r.connected}
        onChange={(e) => setName(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget.blur())}
      />
    </section>
  )
}

function HomeCity({ r }: { r: Buddy }) {
  const saved = String(r.profile.settings.home_city ?? "")
  const [city, setCity] = useState(saved)
  useEffect(() => setCity(saved), [saved])
  const save = () => city.trim() !== saved && r.setSettings({ home_city: city.trim() })
  return (
    <section className="space-y-2">
      <Label className="text-sm">Home city</Label>
      <p className="text-xs text-muted-foreground">Used when you ask about the weather without naming a place.</p>
      <Input
        value={city}
        placeholder="e.g. Bengaluru"
        disabled={!r.connected}
        onChange={(e) => setCity(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget.blur())}
      />
    </section>
  )
}

function RecommendedModelsCard({ connected }: { connected: boolean }) {
  const [info, setInfo] = useState<{ hardware: { os_name: string; ram_gb: number; nvidia_vram_gb: number }; preset: { tier: string; llm: string; whisper: string; tts: string; alexa_fast_llm: string; byok_recommended: boolean } } | null>(null)
  useEffect(() => {
    if (!connected) return
    fetch("/api/recommend-models")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => data && setInfo(data))
      .catch(() => {})
  }, [connected])
  if (!info) {
    return <p className="text-xs text-muted-foreground">Run <code className="font-mono">uv run vibebuddy.py --recommend-models</code> to inspect your hardware preset.</p>
  }
  return (
    <div className="space-y-1 rounded-md border p-3 text-xs">
      <div className="font-medium">{info.preset.tier}</div>
      <div className="text-muted-foreground">
        {info.hardware.os_name} · {info.hardware.ram_gb} GB RAM{info.hardware.nvidia_vram_gb ? ` · ${info.hardware.nvidia_vram_gb} GB VRAM` : ""}
      </div>
      <div className="pt-1 font-mono text-[11px]">
        LLM: {info.preset.llm} · Whisper: {info.preset.whisper} · TTS: {info.preset.tts}
      </div>
      <div className="text-muted-foreground">
        Alexa 5s fast path: {info.preset.alexa_fast_llm} · BYOK {info.preset.byok_recommended ? "recommended" : "optional"}
      </div>
    </div>
  )
}

function Row({ label, hint, children, disabled }: { label: string; hint: string; children: ReactNode; disabled?: boolean }) {
  return (
    <div className={`flex items-start justify-between gap-4 py-2 ${disabled ? "opacity-50" : ""}`}>
      <div className="space-y-0.5">
        <Label className="text-sm">{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {children}
    </div>
  )
}

export function SettingsPanel({ r, prefs, setPrefs }: {
  r: Buddy
  prefs: UiPrefs
  setPrefs: (p: UiPrefs) => void
}) {
  const s = r.profile.settings
  const on = (key: string) => s[key] !== false

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5">
          <Settings2 className="size-3.5" /> Settings
          {r.profile.voice && <span className="size-1.5 rounded-full bg-emerald-400" />}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Settings</SheetTitle>
          <SheetDescription>Changes apply instantly and stay on this computer.</SheetDescription>
        </SheetHeader>
        <Tabs defaultValue="features" className="px-4 pb-6">
          <TabsList className="w-full">
            <TabsTrigger value="features">Features</TabsTrigger>
            <TabsTrigger value="sound">Sound</TabsTrigger>
            <TabsTrigger value="you">You</TabsTrigger>
          </TabsList>

          <TabsContent value="features" className="space-y-5 pt-3">
            <AssistantName r={r} />
            {GROUPS.map((g) => (
              <section key={g.title}>
                <h3 className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.title.replace("{name}", r.name)}</h3>
                {g.toggles.map((t) => {
                  const disabled = !r.connected || (t.needs !== undefined && !on(t.needs))
                  return (
                    <Row key={t.key} label={t.label} hint={t.hint.replace("{name}", r.name)} disabled={disabled}>
                      <Switch
                        checked={on(t.key)}
                        disabled={disabled}
                        onCheckedChange={(v) => r.setSettings({ [t.key]: v })}
                      />
                    </Row>
                  )
                })}
              </section>
            ))}
            <section className="space-y-3">
              <h3 className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Recommended models</h3>
              <RecommendedModelsCard connected={r.connected} />
            </section>
            <section className="space-y-3">
              <h3 className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Providers &amp; BYOK</h3>
              <p className="text-xs text-muted-foreground">
                Local (Ollama + Whisper + Kokoro) is the default. Optional cloud providers read keys strictly from environment variables or git-ignored profile/settings.json.
              </p>
              {(["llm_provider", "stt_provider", "tts_provider"] as const).map((key) => (
                <Row
                  key={key}
                  label={key === "llm_provider" ? "LLM provider" : key === "stt_provider" ? "STT provider" : "TTS provider"}
                  hint={key === "llm_provider" ? "Default: local Ollama." : key === "stt_provider" ? "Default: local Whisper." : "Default: local Kokoro / Chatterbox."}
                  disabled={!r.connected}
                >
                  <Select
                    value={String(s[key] ?? "local")}
                    onValueChange={(v) => r.setSettings({ [key]: v })}
                    disabled={!r.connected}
                  >
                    <SelectTrigger size="sm" className="w-36"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="local">Local (default)</SelectItem>
                      <SelectItem value="openai">OpenAI (BYOK)</SelectItem>
                      <SelectItem value="anthropic">Anthropic (BYOK)</SelectItem>
                      <SelectItem value="gemini">Gemini (BYOK)</SelectItem>
                      <SelectItem value="groq">Groq (BYOK)</SelectItem>
                    </SelectContent>
                  </Select>
                </Row>
              ))}
            </section>
            <section>
              <h3 className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Display</h3>
              <Row label="Animations" hint="Particles, ripples and the glowing orb.">
                <Switch checked={prefs.animations} onCheckedChange={(v) => setPrefs({ ...prefs, animations: v })} />
              </Row>
              <Row label="Search result cards" hint={`Show what ${r.name} found in the conversation.`}>
                <Switch checked={prefs.searchCards} onCheckedChange={(v) => setPrefs({ ...prefs, searchCards: v })} />
              </Row>
            </section>
          </TabsContent>

          <TabsContent value="sound" className="space-y-5 pt-3">
            <Row label="Voice & accent" hint="Pick an accent: Indian, American, British, Japanese, Chinese, Spanish, French, Italian or Brazilian. Indian voices sound most natural for Hindi and Hinglish.">
              <Select value={String(s.voice ?? "hf_alpha")} onValueChange={(v) => r.setSettings({ voice: v })}>
                <SelectTrigger size="sm" className="w-56"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-80">
                  {VOICE_GROUPS.map(([accent, voices]) => (
                    <SelectGroup key={accent}>
                      <SelectLabel>{accent}</SelectLabel>
                      {voices.map(([id, name]) => (
                        <SelectItem key={id} value={id}>{accent} · {name}</SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </Row>
            <Separator />
            <div className="space-y-3">
              <div className="flex justify-between text-sm">
                <Label>Speaking speed</Label>
                <span className="text-muted-foreground">{Number(s.speed ?? 1.1).toFixed(2)}×</span>
              </div>
              <Slider
                min={0.7} max={1.5} step={0.05} value={[Number(s.speed ?? 1.1)]}
                onValueChange={([v]) => r.setSettings({ speed: v })}
              />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Dynamic listening</Label>
                <p className="text-xs text-muted-foreground">Answers as soon as you sound finished, and waits when you trail off (“…and”, “because”). Learns how long you pause.</p>
              </div>
              <Switch checked={s.dynamic_turns !== false} onCheckedChange={(v) => r.setSettings({ dynamic_turns: v })} />
            </div>
            {s.dynamic_turns === false && <div className="space-y-3">
              <div className="flex justify-between text-sm">
                <Label>Pause before {r.name} answers</Label>
                <span className="text-muted-foreground">{Number(s.silence_ms ?? 700)} ms</span>
              </div>
              <Slider
                min={400} max={1500} step={50} value={[Number(s.silence_ms ?? 700)]}
                onValueChange={([v]) => r.setSettings({ silence_ms: v })}
              />
              <p className="text-xs text-muted-foreground">Raise it if {r.name} cuts you off while you're thinking.</p>
            </div>}
          </TabsContent>

          <TabsContent value="you" className="space-y-6 pt-3">
            <HomeCity r={r} />
            <Separator />
            <VoiceSection r={r} />
            <Separator />
            <WordsSection r={r} />
            <Separator />
            <HearingSection r={r} />
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}
