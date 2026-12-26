import { useEffect, useRef, useState, type RefObject } from "react"
import { Brain, Calculator, ChevronRight, Download, Drama, Globe, Languages, Lock, Mic, MicOff, Plus, SendHorizontal, Square, Video, X } from "lucide-react"

import { AnimatedList } from "@/components/ui/animated-list"
import { AnimatedShinyText } from "@/components/ui/animated-shiny-text"
import { AuroraText } from "@/components/ui/aurora-text"
import { Badge } from "@/components/ui/badge"
import { BorderBeam } from "@/components/ui/border-beam"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Particles } from "@/components/ui/particles"
import { Ripple } from "@/components/ui/ripple"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ShimmerButton } from "@/components/ui/shimmer-button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { SettingsPanel, type UiPrefs } from "@/components/settings"
import { ChatsPanel } from "@/components/chats"
import { ErrorBoundary } from "@/components/error-boundary"
import { cn } from "@/lib/utils"
import { useBuddy, type BuddyState, type TimelineItem } from "@/lib/buddy"

const AURORA = ["#a78bfa", "#f472b6", "#38bdf8", "#c084fc"]

function stateLabel(state: BuddyState, query: string) {
  switch (state) {
    case "offline": return "Waiting for the VibeBuddy server…"
    case "idle": return "Listening. Just start talking"
    case "listening": return "Hearing you…"
    case "transcribing": return "Got it…"
    case "thinking": return "Thinking…"
    case "searching": return query ? `Searching “${query}”…` : "Searching the web…"
    case "calculating": return "Working it out…"
    case "speaking": return "Speaking. Talk any time to interrupt"
  }
}

/** The glowing orb: swells with your voice and with the assistant's. */
function Orb({ levels, state, animated }: {
  levels: RefObject<{ mic: number; out: number }>
  state: BuddyState
  animated: boolean
}) {
  const core = useRef<HTMLDivElement>(null)
  const glow = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let raf = 0
    let smooth = 0
    const tick = () => {
      const { mic, out } = levels.current
      const target = Math.min(1, Math.max(mic, out) * 6)
      smooth += (target - smooth) * 0.25
      if (core.current) core.current.style.transform = `scale(${1 + smooth * 0.35})`
      if (glow.current) glow.current.style.opacity = String(0.35 + smooth * 0.65)
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [levels])

  const busy = state === "thinking" || state === "searching" || state === "calculating" || state === "transcribing"
  return (
    <div className="relative flex size-80 items-center justify-center">
      {animated && <Ripple mainCircleSize={150} numCircles={6} mainCircleOpacity={0.18} className="-inset-48 opacity-70 mask-[radial-gradient(circle,white_25%,transparent_70%)]" />}
      <div
        ref={glow}
        className="absolute size-56 rounded-full bg-gradient-to-br from-violet-500 via-fuchsia-500 to-sky-400 blur-3xl"
      />
      <div
        ref={core}
        className={cn(
          "relative size-36 rounded-full bg-gradient-to-br from-violet-400 via-fuchsia-400 to-sky-300 shadow-2xl shadow-fuchsia-500/40 transition-[filter] duration-500",
          busy && "animate-pulse",
          state === "offline" && "opacity-70 saturate-50",
        )}
      >
        <div className="absolute inset-3 rounded-full bg-gradient-to-tr from-white/0 via-white/10 to-white/40" />
      </div>
    </div>
  )
}

/** The site's name for a result link; never throws on odd links. */
function hostname(href: string) {
  try {
    return new URL(href).hostname.replace(/^www\./, "")
  } catch {
    return ""
  }
}

/** The assistant's reasoning: live while it thinks, then folded away. */
function Thought({ text, done }: { text: string; done: boolean }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!done && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text, done])
  const show = open || !done
  return (
    <div className="rounded-xl border border-violet-500/20 bg-violet-500/5 p-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 text-left text-xs font-medium text-violet-300"
      >
        <Brain className={cn("size-3.5", !done && "animate-pulse")} />
        {done ? "Thought it through" : "Thinking…"}
        {done && <ChevronRight className={cn("ml-auto size-3.5 transition-transform", open && "rotate-90")} />}
      </button>
      {show && (
        <div
          ref={box}
          className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
        >
          {text}
        </div>
      )}
    </div>
  )
}

/** **bold** inside a line. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
        part.startsWith("**") && part.endsWith("**") && part.length > 4
          ? <strong key={i} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>
          : part.replace(/\*\*/g, ""),
      )}
    </>
  )
}

/** An assistant reply: paragraphs, "- " bullet lists and **bold**. */
function Formatted({ text }: { text: string }) {
  const blocks: ({ kind: "p"; lines: string[] } | { kind: "ul"; items: string[] })[] = []
  // The model sometimes runs bullets together: "one at a time. - **Be consistent**…".
  const fixed = text.replace(/([.!?:])[ \t]+[-•][ \t]+(?=\*\*|[A-Z])/g, "$1\n- ")
  for (const para of fixed.split(/\n{2,}/)) {
    let paragraph: { kind: "p"; lines: string[] } | null = null
    for (const line of para.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const bullet = line.match(/^[-*•]\s+(.*)/)
      const last = blocks[blocks.length - 1]
      if (bullet) {
        paragraph = null
        if (last?.kind === "ul") last.items.push(bullet[1])
        else blocks.push({ kind: "ul", items: [bullet[1]] })
      } else if (paragraph) {
        paragraph.lines.push(line)
      } else {
        paragraph = { kind: "p", lines: [line] }
        blocks.push(paragraph)
      }
    }
  }
  return (
    <div className="space-y-2">
      {blocks.map((b, i) =>
        b.kind === "ul" ? (
          <ul key={i} className="ml-4 list-disc space-y-1 marker:text-violet-300/70">
            {b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}
          </ul>
        ) : (
          <p key={i}><Inline text={b.lines.join(" ")} /></p>
        ),
      )}
    </div>
  )
}

/** "VibeBuddy 1.0.2 is out": a notice with a link to the download, never an automatic install. */
function UpdateBanner({ r }: { r: ReturnType<typeof useBuddy> }) {
  const u = r.update
  const [hidden, setHidden] = useState(() => localStorage.getItem("vb-update-later") ?? "")
  if (!u || r.profile.settings?.update_check === false || hidden === u.version) return null
  const later = () => {
    localStorage.setItem("vb-update-later", u.version)
    setHidden(u.version)
  }
  return (
    <div className="relative z-20 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b border-violet-500/30 bg-violet-500/10 px-6 py-2 text-sm">
      <span className="flex items-center gap-2 text-violet-100">
        <Download className="size-4 text-violet-300" />
        VibeBuddy {u.version} is out. You have {u.current}.
      </span>
      <span className="flex items-center gap-3">
        <a href={u.download} target="_blank" rel="noreferrer"
           className="rounded-md bg-violet-500 px-3 py-1 font-medium text-white hover:bg-violet-400">Download</a>
        <a href={u.page} target="_blank" rel="noreferrer" className="text-violet-200 underline-offset-4 hover:underline">What’s new</a>
        <button type="button" onClick={later} className="text-muted-foreground hover:text-foreground">Later</button>
      </span>
    </div>
  )
}

function Message({ item }: { item: TimelineItem }) {
  if (item.kind === "thought") return <Thought text={item.text} done={item.done} />
  if (item.kind === "code") {
    return (
      <div className={cn("rounded-xl border p-3", item.ok ? "border-emerald-500/20 bg-emerald-500/5" : "border-amber-500/25 bg-amber-500/5")}>
        <div className={cn("mb-2 flex items-center gap-2 text-xs font-medium", item.ok ? "text-emerald-300" : "text-amber-300")}>
          <Calculator className="size-3.5" /> {item.ok ? "Worked it out with code" : "The code didn’t run"}
        </div>
        <pre className="max-h-48 overflow-auto rounded-lg border border-border/60 bg-background/60 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground whitespace-pre-wrap">{item.code}</pre>
        <p className="mt-2 font-mono text-xs whitespace-pre-wrap">
          <span className="text-muted-foreground">{item.ok ? "= " : ""}</span>{item.output}
        </p>
      </div>
    )
  }
  if (item.kind === "search") {
    return (
      <div className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-3">
        <div className="mb-2 flex items-center gap-2 text-xs font-medium text-sky-300">
          <Globe className="size-3.5" /> Searched “{item.query}”
        </div>
        {item.results.length === 0 ? (
          <p className="text-xs text-muted-foreground">No results.</p>
        ) : (
          <AnimatedList delay={250} className="items-stretch gap-2">
            {item.results.slice(0, 4).map((r, i) => (
              <a
                key={`${i}-${r.href}`}
                href={r.href}
                target="_blank"
                rel="noreferrer"
                className="block rounded-lg border border-border/60 bg-background/60 p-2 transition-colors hover:bg-accent"
              >
                <p className="line-clamp-1 text-xs font-medium">{r.title}</p>
                <p className="line-clamp-2 text-xs text-muted-foreground">{r.body}</p>
                <p className="mt-0.5 truncate text-[10px] text-sky-400/80">{hostname(r.href)}</p>
              </a>
            ))}
          </AnimatedList>
        )}
      </div>
    )
  }
  const mine = item.kind === "user"
  return (
    <div className={cn("flex", mine ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed",
          mine ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm bg-muted",
        )}
      >
        {item.kind === "assistant" ? <Formatted text={item.text} /> : item.text}
        {item.kind === "user" && item.corrected && (
          <span className="ml-1.5 rounded-full bg-primary-foreground/15 px-1.5 py-0.5 text-[10px] font-medium">
            re-checked
          </span>
        )}
        {item.kind === "assistant" && item.interrupted && (
          <span className="ml-1 text-xs italic text-muted-foreground">(interrupted)</span>
        )}
      </div>
    </div>
  )
}

export default function App() {
  const r = useBuddy()
  const [prefs, setPrefs] = useState<UiPrefs>(() => ({
    animations: true, searchCards: true,
    ...JSON.parse(localStorage.getItem("vibebuddy-ui") ?? "{}"),
  }))
  const savePrefs = (p: UiPrefs) => {
    setPrefs(p)
    localStorage.setItem("vibebuddy-ui", JSON.stringify(p))
  }
  const [text, setText] = useState("")
  const bottom = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" })
  }, [r.timeline])

  return (
    <TooltipProvider>
      <div className="relative flex h-svh flex-col overflow-hidden bg-background text-foreground">
        {prefs.animations && (
          <Particles className="absolute inset-0" quantity={90} ease={80} color="#c4b5fd" refresh />
        )}

        <UpdateBanner r={r} />
        <header className="relative z-10 flex items-center justify-between px-6 py-4">
          <h1 className="text-2xl font-semibold tracking-tight">
            <AuroraText colors={AURORA}>VibeBuddy</AuroraText>
          </h1>
          <div className="flex items-center gap-2">
          {r.meeting && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="gap-1.5 border-sky-400/40 bg-sky-500/10 py-1 text-sky-200">
                  <Video className="size-3.5" />
                  In a meeting
                </Badge>
              </TooltipTrigger>
              <TooltipContent>
                {r.name} is listening to “{r.meeting}” and taking notes. Say “{r.name}” in the call to ask it
                something. The notes show up in Chats when the call ends.
              </TooltipContent>
            </Tooltip>
          )}
          {r.role && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="gap-1.5 border-pink-400/40 bg-pink-500/10 py-1 pr-1 text-pink-200">
                  <Drama className="size-3.5" />
                  Playing {r.role.name}
                  <button
                    type="button"
                    onClick={r.stopRole}
                    aria-label={`Stop playing ${r.role.name}`}
                    className="rounded-full p-0.5 hover:bg-pink-400/20"
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              </TooltipTrigger>
              <TooltipContent>{r.role.character}. Say “be yourself again” or press × to stop.</TooltipContent>
            </Tooltip>
          )}
          <Select
            value={String(r.profile.settings.reply_language ?? "auto")}
            onValueChange={(v) => r.setSettings({ reply_language: v })}
            disabled={!r.connected}
          >
            <SelectTrigger size="sm" className="gap-1.5" aria-label="Reply language">
              {(r.profile.settings.reply_language ?? "auto") === "auto"
                ? <Languages className="size-3.5" />
                : <Lock className="size-3.5 text-amber-300" />}
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {Object.entries(r.profile.replyLanguages).map(([code, name]) => (
                <SelectItem key={code} value={code}>
                  {code === "auto" ? name : `Always ${name}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ChatsPanel r={r} />
          <SettingsPanel r={r} prefs={prefs} setPrefs={savePrefs} />
          <Badge variant="outline" className="gap-1.5">
            <span className={cn("size-2 rounded-full", r.connected ? "bg-emerald-400" : "bg-red-400")} />
            {r.connected ? "Connected" : r.elsewhere ? "In another tab" : "Offline"}
          </Badge>
          </div>
        </header>

        <main className="relative z-10 grid min-h-0 flex-1 grid-cols-1 gap-6 px-6 pb-6 lg:grid-cols-[1fr_440px]">
          {/* Voice */}
          <section className="flex flex-col items-center justify-center gap-6">
            <Orb levels={r.levels} state={r.started ? r.state : "offline"} animated={prefs.animations} />

            {r.started ? (
              <>
                <AnimatedShinyText className="text-base">
                  {r.muted
                    ? "Mic muted"
                    : r.profile.enrolling
                      ? "Learning your voice. Read the sentence in Personalize"
                      : r.notice
                        ? r.notice
                        : r.ignored
                        ? r.ignored === "voice"
                          ? "That wasn't your voice, ignoring it"
                          : `Didn't catch that: ${r.ignored}`
                        : stateLabel(r.state, r.query)}
                </AnimatedShinyText>
                <div className="flex gap-3">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon-lg"
                        variant={r.muted ? "destructive" : "secondary"}
                        className="size-12 rounded-full"
                        onClick={r.toggleMute}
                      >
                        {r.muted ? <MicOff /> : <Mic />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{r.muted ? "Unmute" : "Mute"}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon-lg"
                        variant="secondary"
                        className="size-12 rounded-full"
                        onClick={r.interrupt}
                        disabled={r.state !== "speaking" && r.state !== "thinking" && r.state !== "searching" && r.state !== "calculating"}
                      >
                        <Square className="fill-current" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Stop {r.name}</TooltipContent>
                  </Tooltip>
                </div>
              </>
            ) : (
              <ShimmerButton
                onClick={r.start}
                disabled={!r.connected}
                shimmerColor="#e9d5ff"
                background="rgba(76, 29, 149, 0.9)"
                className="px-8 py-3 text-base font-medium disabled:opacity-50"
              >
                {r.connected ? "Start talking" : "Waiting for server…"}
              </ShimmerButton>
            )}
            {r.elsewhere && (
              <div className="flex items-center gap-3 rounded-full border border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-sm text-amber-200">
                VibeBuddy is open in another tab
                <Button size="sm" variant="secondary" className="rounded-full" onClick={r.reclaim}>
                  Use here
                </Button>
              </div>
            )}
            {r.error && <p className="max-w-md text-center text-sm text-red-400">{r.error}</p>}
          </section>

          {/* Conversation */}
          <Card className="relative flex min-h-0 flex-col overflow-hidden bg-card/70 backdrop-blur-xl">
            {r.state === "speaking" && (
              <BorderBeam size={120} duration={6} colorFrom="#f472b6" colorTo="#a78bfa" />
            )}
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle className="min-w-0 truncate text-sm text-muted-foreground">
                {r.chats.items.find((c) => c.id === r.chats.current)?.title ?? "New chat"}
              </CardTitle>
              <Button
                variant="ghost"
                size="sm"
                className="-my-1 h-7 shrink-0 gap-1 text-xs text-muted-foreground"
                onClick={r.newChat}
                disabled={r.timeline.length === 0}
              >
                <Plus className="size-3.5" /> New chat
              </Button>
            </CardHeader>
            <CardContent className="min-h-0 flex-1 px-0">
              <ScrollArea className="h-full px-4">
                <div className="flex flex-col gap-3 pb-2">
                  {r.timeline.length === 0 && (
                    <p className="py-10 text-center text-sm text-muted-foreground">
                      Ask anything, like “What's the weather in Delhi?”
                    </p>
                  )}
                  {r.timeline
                    .filter((item) => item.kind !== "assistant" || item.text)
                    .filter((item) => item.kind !== "search" || prefs.searchCards)
                    .map((item) => (
                      <ErrorBoundary key={item.id}>
                        <Message item={item} />
                      </ErrorBoundary>
                    ))}
                  <div ref={bottom} />
                </div>
              </ScrollArea>
            </CardContent>
            <CardFooter>
              <form
                className="flex w-full gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  r.sendText(text)
                  setText("")
                }}
              >
                <Input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Or type a message…"
                  disabled={!r.connected}
                />
                <Button type="submit" size="icon" disabled={!r.connected || !text.trim()}>
                  <SendHorizontal />
                </Button>
              </form>
            </CardFooter>
          </Card>
        </main>
      </div>
    </TooltipProvider>
  )
}
