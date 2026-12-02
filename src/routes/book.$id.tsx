import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowLeft, CheckCircle2, Download, FileText, Languages, Loader2, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { bookTitle, deleteBook, getBook, getChapter, getChapterTranslationStatus, getTranslateSettings, importBook, isCached, saveBook, translateChapters, type Book, type Chapter } from "@/lib/novel";
import { AutoTranslateSwitch, TranslateSettings, useTranslateSettings } from "@/components/TranslateSettings";
import { translationEngineLabel } from "@/lib/translation-utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { buildEpub, buildTxt, downloadBlob } from "@/lib/export";
import { DOWNLOAD_CONCURRENCY, runPool } from "@/lib/download-pool";
import { requireSiteAccess } from "@/lib/gate-loader";
import { LockSite } from "@/components/LockSite";
import { getTranslationJobSnapshot, startTranslationJob, subscribeTranslationJob } from "@/lib/translation-jobs";

export const Route = createFileRoute("/book/$id")({
  beforeLoad: requireSiteAccess,
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { title: "Book details — Inkleaf" },
      { name: "description", content: "Summary, table of contents, offline download and export." },
      { property: "og:title", content: "Book details — Inkleaf" },
      { property: "og:description", content: "Summary, table of contents, offline download and export." },
    ],
  }),
  component: BookPage,
});

function BookPage() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const [book, setBook] = useState<Book | null>(null);
  const [cached, setCached] = useState<boolean[]>([]);
  const [translated, setTranslated] = useState<Array<{ translated: boolean; engine?: "google" | "gemini" }>>([]);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [english, setEnglish] = useState(false);
  const [settings] = useTranslateSettings();
  const [confirmTranslation, setConfirmTranslation] = useState(false);
  const [ready, setReady] = useState<{ blob: Blob; name: string } | null>(null);
  const job = useSyncExternalStore(subscribeTranslationJob, getTranslationJobSnapshot, getTranslationJobSnapshot);

  const refreshCache = async (b: Book) => {
    const [saved, translatedStatus] = await Promise.all([
      Promise.all(b.chapters.map((_, i) => isCached(b, i))),
      Promise.all(b.chapters.map((_, i) => getChapterTranslationStatus(b, i))),
    ]);
    setCached(saved);
    setTranslated(translatedStatus);
  };
  useEffect(() => { getBook(id).then((b) => { if (b) { setBook(b); refreshCache(b); } }); }, [id]);
  useEffect(() => {
    if (!book || job?.bookId !== book.id || job.translatedIndexes.length === 0) return;
    const indexes = job.translatedIndexes;
    void Promise.all(indexes.map(async (idx) => [idx, await getChapterTranslationStatus(book, idx)] as const))
      .then((items) => setTranslated((current) => {
        const next = [...current];
        items.forEach(([idx, status]) => { next[idx] = status; });
        return next;
      }));
  }, [book, job?.bookId, job?.translatedIndexes]);
  if (!book) return <main className="p-8 text-muted-foreground">Loading… <Link to="/" className="underline">Back</Link></main>;

  const fetchAll = async (translate: boolean, selected = getTranslateSettings()) => {
    const total = book.chapters.length;
    try {
      // Raw pages download several at a time; translation stays one at a time to respect Google/Gemini limits.
      setProgress({ label: `Downloading · ${DOWNLOAD_CONCURRENCY} at a time`, done: 0, total });
      const { results, failed } = await runPool(total, (i) => getChapter(book, i), {
        onProgress: (done) => setProgress({ label: `Downloading · ${DOWNLOAD_CONCURRENCY} at a time`, done, total }),
      });
      if (failed.length) {
        const list = failed.slice(0, 5).map((i) => i + 1).join(", ") + (failed.length > 5 ? "…" : "");
        throw new Error(`${failed.length} chapter${failed.length > 1 ? "s" : ""} could not be downloaded (ch. ${list}). The other ${total - failed.length} are saved — tap again to retry the rest.`);
      }
      const chs = results as Chapter[];
      if (translate) {
        const label = `Translating · ${translationEngineLabel(selected)}`;
        setProgress({ label, done: 0, total });
        const out = await translateChapters(book, chs.map((ch, idx) => ({ idx, ch })), selected, (done) => setProgress({ label, done, total }));
        out.forEach((c, idx) => { chs[idx] = c; });
      }
      return chs;
    } finally { setProgress(null); refreshCache(book); }
  };

  const run = async (fn: () => Promise<void>) => { try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); } };
  const exportAs = (kind: "epub" | "txt") => run(async () => {
    const chs = await fetchAll(english);
    setReady(kind === "epub" ? await buildEpub(book, chs, english) : buildTxt(book, chs, english));
  });
  const cachedCount = cached.filter(Boolean).length;

  return (
    <main className="mx-auto max-w-2xl px-4 py-6">
      <div className="flex items-center justify-between"><Link to="/" className="inline-flex items-center gap-1 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Library</Link><LockSite /></div>
      <div className="mt-4 flex gap-4">
        {book.cover && <img src={book.cover} alt="" className="h-36 w-24 rounded object-cover shadow" />}
        <div>
          <h1 className="font-display text-2xl font-bold">{bookTitle(book)}</h1>
          {bookTitle(book) !== book.title && <p className="text-sm text-muted-foreground">{book.title}</p>}
          {book.author && <p className="text-sm text-muted-foreground">{book.author}</p>}
          <p className="mt-1 text-xs text-muted-foreground">{book.chapters.length} chapters · {cachedCount} saved offline</p>
          <Button className="mt-3" onClick={() => nav({ to: "/read/$id/$idx", params: { id, idx: String(book.lastRead ?? 0) } })}>
            {book.lastRead !== undefined ? `Continue ch. ${book.lastRead + 1}` : "Start reading"}
          </Button>
          <AutoTranslateSwitch className="mt-3" />
        </div>
      </div>
      <p className="font-reading mt-4 whitespace-pre-line text-sm leading-relaxed">{book.summary}</p>

      <section className="mt-6 space-y-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" disabled={!!progress} onClick={() => run(async () => { await fetchAll(false); toast.success("All chapters saved for offline reading"); })}><Download /> Save all offline</Button>
          <Button variant="secondary" size="sm" disabled={!!progress || !settings || (!!job && ["downloading", "translating", "cancelling"].includes(job.stage))} onClick={() => setConfirmTranslation(true)}><Languages /> Translate all · {settings ? translationEngineLabel(settings) : "…"}</Button>
          <TranslateSettings />
          <Button variant="secondary" size="sm" disabled={!!progress} onClick={() => run(async () => { const b = await importBook(book.url); b.lastRead = book.lastRead; b.customTitle = book.customTitle; await saveBook(b); setBook(b); refreshCache(b); toast.success("Contents refreshed"); })}><RefreshCw /> Refresh</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!!progress} onClick={() => exportAs("epub")}><FileText /> Export EPUB</Button>
          <Button size="sm" disabled={!!progress} onClick={() => exportAs("txt")}><FileText /> Export TXT</Button>
          <label className="ml-2 flex items-center gap-2 text-sm"><Switch checked={english} onCheckedChange={setEnglish} /> English translation</label>
        </div>
        {progress && (<div><div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />{progress.label} {progress.done}/{progress.total}</div><Progress value={(progress.done / progress.total) * 100} /></div>)}
        {ready && <Button variant="outline" onClick={() => { downloadBlob(ready.blob, ready.name); setReady(null); }}><Download /> Download {ready.name}</Button>}
      </section>

      <Dialog open={confirmTranslation} onOpenChange={setConfirmTranslation}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Translate all chapters</DialogTitle>
            <DialogDescription>{settings ? translationEngineLabel(settings) : ""} · {book.chapters.length} chapters. Already translated chapters are kept. Completed work is saved if translation is interrupted.{settings?.engine === "gemini" ? (settings.apiKey ? " Uses your Google API quota; several short pages share one request." : " Uses built-in AI credits; several short pages share one request.") : " Free; Google may temporarily limit requests."}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmTranslation(false)}>Cancel</Button>
            <Button disabled={!settings} onClick={() => { if (!settings) return; startTranslationJob(book, { ...settings }); setConfirmTranslation(false); toast.success("Translation started — you can read completed chapters while it continues."); }}>Start translation</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">Contents</h2>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> Gemini translated</span>
      </div>
      <ol className="mt-2 divide-y rounded-lg border bg-card">
        {book.chapters.map((c, i) => (
          <li key={c.url}>
            <Link to="/read/$id/$idx" params={{ id, idx: String(i) }} className="flex items-center justify-between px-3 py-2 text-sm hover:bg-accent">
              <span className={`min-w-0 truncate ${book.lastRead === i ? "font-semibold text-primary" : ""}`}>{c.title}</span>
              <span className="flex shrink-0 items-center gap-2">
                {translated[i]?.translated && <span className="text-primary" title={translated[i]?.engine === "gemini" ? "Translated by Gemini" : translated[i]?.engine === "google" ? "Translated by Google Translate" : "Translated"} aria-label={translated[i]?.engine === "gemini" ? "Translated by Gemini" : translated[i]?.engine === "google" ? "Translated by Google Translate" : "Translated"}>{translated[i]?.engine === "gemini" ? <Sparkles className="h-4 w-4" /> : <Languages className="h-4 w-4" />}</span>}
                {cached[i] && <CheckCircle2 className="h-4 w-4 text-primary" aria-label="Saved offline" />}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <Button variant="ghost" className="mt-6 text-destructive" onClick={async () => { if (confirm("Remove this book and its saved chapters?")) { await deleteBook(book); nav({ to: "/" }); } }}><Trash2 /> Remove book</Button>
    </main>
  );
}
