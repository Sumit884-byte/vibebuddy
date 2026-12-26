import { useState } from "react"
import { AudioLines, Check, Ear, Plus, Sparkles, X } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger,
} from "@/components/ui/sheet"
import { BorderBeam } from "@/components/ui/border-beam"
import type { useBuddy } from "@/lib/buddy"

type Buddy = ReturnType<typeof useBuddy>

export function VoiceSection({ r }: { r: Buddy }) {
  const e = r.enroll
  const enrolling = r.profile.enrolling && e && !e.done

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <AudioLines className="size-4" /> Your voice
        </h3>
        {r.profile.voice ? (
          <Badge className="gap-1 bg-emerald-500/15 text-emerald-300"><Check className="size-3" /> Learned</Badge>
        ) : (
          <Badge variant="outline">Not set</Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        Once {r.name} knows your voice, {r.name} only answers you, and other people, the TV or
        videos can't interrupt. It keeps getting used to your voice as you talk.
      </p>

      {enrolling ? (
        <div className="relative space-y-3 overflow-hidden rounded-xl border bg-muted/40 p-4">
          <BorderBeam size={80} duration={5} colorFrom="#a78bfa" colorTo="#38bdf8" />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Read this out loud</span>
            <span>{e.step} / {e.total}</span>
          </div>
          <Progress value={(e.step / e.total) * 100} />
          <p className="text-lg leading-snug font-medium">“{e.sentences[e.step] ?? ""}”</p>
          {e.problem && <p className="text-xs text-amber-300">{e.problem}</p>}
          {!r.started && <p className="text-xs text-amber-300">Press “Start talking” first so {r.name} can hear you.</p>}
          {r.muted && <p className="text-xs text-amber-300">Your mic is muted.</p>}
          <Button size="sm" variant="ghost" onClick={r.cancelEnroll}>Cancel</Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" onClick={r.startEnroll} disabled={!r.connected}>
            <Sparkles /> {r.profile.voice ? "Re-learn my voice" : "Teach my voice"}
          </Button>
          {r.profile.voice && (
            <Button size="sm" variant="ghost" onClick={r.forgetVoice}>Forget my voice</Button>
          )}
        </div>
      )}
      {e?.done && !enrolling && (
        <p className="text-xs text-emerald-300">Done! {r.name} now listens only to you.</p>
      )}
    </section>
  )
}

export function WordsSection({ r }: { r: Buddy }) {
  const [word, setWord] = useState("")
  const words = r.profile.words

  const add = () => {
    const parts = word.split(",").map((w) => w.trim()).filter(Boolean)
    if (parts.length) r.setWords([...words, ...parts])
    setWord("")
  }

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">Your words</h3>
      <p className="text-sm text-muted-foreground">
        Names, places and slang you use, so {r.name} hears and spells them right. You can also just
        say “{r.name}, remember the name …”.
      </p>
      <form className="flex gap-2" onSubmit={(ev) => { ev.preventDefault(); add() }}>
        <Input value={word} onChange={(ev) => setWord(ev.target.value)} placeholder="e.g. Priya, Andheri, jugaad" />
        <Button type="submit" size="icon" variant="secondary" disabled={!word.trim()}><Plus /></Button>
      </form>
      <div className="flex flex-wrap gap-1.5">
        {words.length === 0 && <p className="text-xs text-muted-foreground">No words yet.</p>}
        {words.map((w) => (
          <Badge key={w} variant="secondary" className="gap-1 pr-1">
            {w}
            <button
              aria-label={`Remove ${w}`}
              className="rounded-full p-0.5 hover:bg-background/60"
              onClick={() => r.setWords(words.filter((x) => x !== w))}
            >
              <X className="size-3" />
            </button>
          </Badge>
        ))}
      </div>
    </section>
  )
}

export function HearingSection({ r }: { r: Buddy }) {
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-medium"><Ear className="size-4" /> Hearing</h3>
      <p className="text-sm text-muted-foreground">
        If {r.name} mishears you, just repeat yourself or say “you misheard”. It re-listens with a
        more accurate model, fixes it, and saves the clip to profile/corrections. After a few
        fixes in a language it uses the accurate model for it all the time.
      </p>
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <Badge variant="outline">{r.profile.corrections} corrections</Badge>
        {r.profile.upgraded.map((l) => (
          <Badge key={l} className="bg-sky-500/15 text-sky-300">Accurate model: {l}</Badge>
        ))}
      </div>
    </section>
  )
}

export function Personalize({ r }: { r: Buddy }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5">
          <Sparkles className="size-3.5" /> Personalize
          {r.profile.voice && <span className="size-1.5 rounded-full bg-emerald-400" />}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Personalize {r.name}</SheetTitle>
          <SheetDescription>Everything stays on this computer, in the profile folder.</SheetDescription>
        </SheetHeader>
        <div className="space-y-6 px-4 pb-6">
          <VoiceSection r={r} />
          <Separator />
          <WordsSection r={r} />
          <Separator />
          <HearingSection r={r} />
        </div>
      </SheetContent>
    </Sheet>
  )
}
