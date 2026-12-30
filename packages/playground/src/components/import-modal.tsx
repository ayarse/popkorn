import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { loadChunk } from "@/lib/stale";
import { cn } from "@/lib/utils";

/** `onFile` and `onText` resolve to whether the import worked; `error` says why it didn't. */
export function ImportModal({
  onFile,
  onText,
  onClose,
  error,
}: {
  onFile: (file: File) => Promise<boolean>;
  onText: (text: string) => Promise<boolean>;
  onClose: () => void;
  error: string | null;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [text, setText] = useState("");
  // The scene can have an error of its own, so only a failed import shows one here.
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = state === "busy";

  async function run(importing: Promise<boolean>) {
    setState("busy");
    const ok = await importing.catch(() => false);
    if (!ok) setState("failed");
  }

  const openSample = () =>
    loadChunk(
      import("../../../../examples/lottie/Free Magic eye Animation.json?raw"),
    ).then((m) => onText(m.default));

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent
        className="max-w-lg"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files?.[0];
          if (file && !busy) void run(onFile(file));
        }}
      >
        <DialogHeader>
          <DialogTitle>Import a Lottie or SVG</DialogTitle>
          <DialogDescription>
            Opens in the workspace, ready to edit. Nothing is uploaded.
          </DialogDescription>
        </DialogHeader>

        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className={cn(
            "flex w-full cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed px-6 py-10 text-center text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
            dragOver
              ? "border-foreground bg-muted/50"
              : "border-foreground/25 hover:border-foreground/50 hover:bg-muted/30",
          )}
        >
          <Upload className="mb-2 size-5 text-muted-foreground" />
          <span className="font-medium text-foreground">
            {busy
              ? "Opening your file"
              : dragOver
                ? "Drop to open"
                : "Drop a file here, or click to choose"}
          </span>
          <span className="text-muted-foreground">Lottie .json or .svg</span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json,.svg,image/svg+xml"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void run(onFile(file));
            e.target.value = "";
          }}
        />

        {state === "failed" && (
          <p role="alert" className="break-words text-sm text-destructive">
            {error ?? "That file couldn't be opened."}
          </p>
        )}

        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(onText(text));
          }}
        >
          <Label htmlFor="import-source">Or paste the code</Label>
          <Textarea
            id="import-source"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder='{ "v": "5.7.0", "layers": [ ... ] }  or  <svg ...>'
            spellCheck={false}
            className="h-24"
          />
          <div className="flex items-center justify-between gap-4 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void run(openSample())}
              className="-ml-3 text-muted-foreground"
            >
              Try a sample Lottie
            </Button>
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>
              Import
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
