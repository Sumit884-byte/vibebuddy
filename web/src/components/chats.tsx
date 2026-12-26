import { useState } from "react"
import { MessagesSquare, Plus, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger,
} from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import type { useBuddy } from "@/lib/buddy"

type Buddy = ReturnType<typeof useBuddy>

/** "Just now", "5 min ago", "Yesterday, 9:14 PM", "12 Dec, 9:14 PM". */
function when(seconds: number) {
  const d = new Date(seconds * 1000)
  const mins = (Date.now() - d.getTime()) / 60000
  if (mins < 1) return "Just now"
  if (mins < 60) return `${Math.floor(mins)} min ago`
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const today = new Date()
  const yesterday = new Date(today.getTime() - 86400000)
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`
}

export function ChatsPanel({ r }: { r: Buddy }) {
  const [confirmAll, setConfirmAll] = useState(false)
  const { current, items } = r.chats

  return (
    <Sheet onOpenChange={() => setConfirmAll(false)}>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5">
          <MessagesSquare className="size-3.5" /> Chats
        </Button>
      </SheetTrigger>
      <SheetContent className="flex w-full flex-col sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Chats</SheetTitle>
          <SheetDescription>
            {r.profile.settings.remember_chat === false
              ? "“Remember our conversations” is off: new chats aren't saved."
              : "Every conversation is saved on this computer. Open one to pick up where you left off."}
          </SheetDescription>
        </SheetHeader>

        <div className="px-4">
          <SheetClose asChild>
            <Button className="w-full gap-1.5" onClick={r.newChat}>
              <Plus className="size-4" /> New chat
            </Button>
          </SheetClose>
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-4">
          {items.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">No saved chats yet.</p>
          )}
          {items.map((c) => (
            <div
              key={c.id}
              className={cn(
                "group flex items-center gap-2 rounded-lg border border-transparent px-3 py-2 hover:bg-accent",
                c.id === current && "border-border bg-accent/60",
              )}
            >
              <SheetClose asChild>
                <button className="min-w-0 flex-1 text-left" onClick={() => r.openChat(c.id)}>
                  <p className="truncate text-sm font-medium">{c.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {when(c.updated)} · {Math.ceil(c.count / 2)} {c.count > 2 ? "exchanges" : "exchange"}
                    {c.id === current && " · open now"}
                  </p>
                </button>
              </SheetClose>
              <Button
                variant="ghost"
                size="icon"
                className="size-8 shrink-0 opacity-60 hover:opacity-100"
                aria-label={`Delete chat “${c.title}”`}
                onClick={() => r.deleteChat(c.id)}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
        </div>

        {items.length > 0 && (
          <div className="border-t border-border p-4">
            {confirmAll ? (
              <div className="flex items-center gap-2">
                <p className="flex-1 text-xs text-muted-foreground">Delete all {items.length} chats? This can't be undone.</p>
                <Button size="sm" variant="ghost" onClick={() => setConfirmAll(false)}>Cancel</Button>
                <Button size="sm" variant="destructive" onClick={() => { r.deleteAllChats(); setConfirmAll(false) }}>
                  Delete all
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="w-full text-muted-foreground" onClick={() => setConfirmAll(true)}>
                Delete all chats
              </Button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
