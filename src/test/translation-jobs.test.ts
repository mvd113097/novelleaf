import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ getChapter: vi.fn(), translateChapters: vi.fn() }));

vi.mock("@/lib/novel", () => ({
  bookTitle: (book: { title: string }) => book.title,
  getChapter: state.getChapter,
  translateChapters: state.translateChapters,
  TranslationCancelledError: class TranslationCancelledError extends Error {},
}));

import { getTranslationJobSnapshot, isTranslationJobRunning, startTranslationJob } from "@/lib/translation-jobs";

const book = { id: "job-book", title: "A Novel", url: "https://example.com/book", summary: "", addedAt: 1, chapters: [{ title: "Page 1", url: "https://example.com/1" }] };
const settings = { engine: "gemini" as const, model: "google/gemini-3.1-flash-lite", apiKey: "", auto: true, prefetch: 0 as const };

describe("background translation jobs", () => {
  beforeEach(() => {
    state.getChapter.mockReset().mockResolvedValue({ title: "Page 1", paragraphs: ["原文"] });
    state.translateChapters.mockReset();
  });

  it("keeps running outside the page that started it and publishes completed chapter indexes", async () => {
    let finishTranslation: (() => void) | undefined;
    state.translateChapters.mockImplementation(async (_book, _items, _settings, onDone) => {
      onDone(1, 0);
      await new Promise<void>((resolve) => { finishTranslation = resolve; });
      return new Map();
    });

    startTranslationJob(book, settings);
    await vi.waitFor(() => expect(getTranslationJobSnapshot()?.stage).toBe("translating"));
    expect(isTranslationJobRunning()).toBe(true);
    expect(getTranslationJobSnapshot()?.translatedIndexes).toEqual([0]);

    // The job manager is independent of route components and remains active during navigation.
    finishTranslation?.();
    await vi.waitFor(() => expect(getTranslationJobSnapshot()?.stage).toBe("complete"));
    expect(isTranslationJobRunning()).toBe(false);
  });
});