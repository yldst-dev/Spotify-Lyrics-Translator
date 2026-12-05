import { Database } from "bun:sqlite";
import { afterAll, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "slt-tr-"));
process.env.SLT_DATA_DIR = dir;
const {
  classifyFailure,
  createTranslator,
  isSupportedLanguage,
  isTransient,
  isTranslatable,
  lineNeedsDisplay,
  needsRetranslation,
  parseLines,
  providerFromEnv,
  readDisplayOptions,
} = await import("../src/translator");
const PROMPT_PREFIX = (await Bun.file(new URL("../src/translator.ts", import.meta.url)).text()).match(/PROMPT_VERSION = (\d+)/)![1] + ":";
const asProvider = (translate: (lang: string, items: { i: number; text: string }[]) => Promise<{ i: number; text: string }[]>) => ({ id: "test", translate });

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TRACK = "0123456789abcdefghijkl";

test("isTranslatable skips lines without letters and Korean lines", () => {
  expect(isTranslatable("♪", "ko")).toBe(false);
  expect(isTranslatable("", "ko")).toBe(false);
  expect(isTranslatable("오늘도 걷는다", "ko")).toBe(false);
  expect(isTranslatable("오늘도 walking alone", "ko")).toBe(true);
  expect(isTranslatable("夜の駅で待ってる", "ko")).toBe(true);
  expect(isTranslatable("walking on today", "ko")).toBe(true);
  expect(isTranslatable("오늘도 걷는다", "en")).toBe(true);
});

test("translate aligns results to lines, skips untranslatable ones, and caches", async () => {
  const provider = mock(async (_lang: string, items: { i: number; text: string }[]) =>
    items.map(({ i, text }) => ({ i, text: `번역 ${text}` })),
  );
  const translate = createTranslator(asProvider(provider), join(dir, "a.sqlite"));
  const lines = ["paper boats  at dawn", "♪", "", "종이배", "the river keeps them"];

  const first = await translate(TRACK, "ko", lines);
  expect(first).toEqual(["번역 paper boats at dawn", null, null, null, "번역 the river keeps them"]);
  expect(provider).toHaveBeenCalledTimes(1);

  expect(await translate(TRACK, "ko", lines)).toEqual(first);
  expect(provider).toHaveBeenCalledTimes(1);
});

test("missing indexes from the provider become null and concurrent calls share one request", async () => {
  const provider = mock(async (_lang: string, items: { i: number; text: string }[]) => [{ i: items[0].i, text: " 불빛 하나 " }]);
  const translate = createTranslator(asProvider(provider), join(dir, "b.sqlite"));
  const lines = ["one small light", "two small lights"];

  const [a, b] = await Promise.all([translate(TRACK, "ko", lines), translate(TRACK, "ko", lines)]);
  expect(a).toEqual(["불빛 하나", null]);
  expect(b).toEqual(a);
  expect(provider).toHaveBeenCalledTimes(2);
});

test("provider failures are not cached", async () => {
  let fail = true;
  const provider = mock(async (_lang: string, items: { i: number; text: string }[]) => {
    if (fail) throw new Error("boom");
    return items.map(({ i }) => ({ i, text: "안녕" }));
  });
  const translate = createTranslator(asProvider(provider), join(dir, "c.sqlite"));
  await expect(translate(TRACK, "ko", ["hello there"])).rejects.toThrow("boom");
  fail = false;
  expect(await translate(TRACK, "ko", ["hello there"])).toEqual(["안녕"]);
});

const slowProvider = () => {
  const seen: AbortSignal[] = [];
  const provider = asProvider(async (_lang, items) => {
    throw new Error(`unused ${items.length}`);
  });
  provider.translate = ((_lang: string, items: { i: number; text: string }[], { signal }: { signal?: AbortSignal } = {}) => {
    if (signal) seen.push(signal);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(items.map(({ i }) => ({ i, text: "완료" }))), 300);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
  }) as typeof provider.translate;
  return { provider, seen };
};

test("the only waiter cancelling aborts the upstream call and nothing is cached", async () => {
  const { provider, seen } = slowProvider();
  const translate = createTranslator(provider, join(dir, "d.sqlite"));
  const controller = new AbortController();
  const pending = translate(TRACK, "ko", ["a paper lantern"], controller.signal);
  await Bun.sleep(20);
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(seen[0].aborted).toBe(true);
  expect(await translate(TRACK, "ko", ["a paper lantern"])).toEqual(["완료"]);
});

test("upstream keeps running while another waiter still wants it", async () => {
  const { provider, seen } = slowProvider();
  const translate = createTranslator(provider, join(dir, "e.sqlite"));
  const leaving = new AbortController();
  const first = translate(TRACK, "ko", ["the tide comes back"], leaving.signal);
  const second = translate(TRACK, "ko", ["the tide comes back"]);
  await Bun.sleep(20);
  leaving.abort();
  await expect(first).rejects.toThrow();
  expect(await second).toEqual(["완료"]);
  expect(seen).toHaveLength(1);
  expect(seen[0].aborted).toBe(false);
});

test("a request that arrives after every waiter left starts a fresh upstream call", async () => {
  let calls = 0;
  const provider = asProvider(async () => []);
  provider.translate = ((_lang: string, items: { i: number; text: string }[], { signal }: { signal?: AbortSignal } = {}) =>
    new Promise((resolve, reject) => {
      if (++calls > 1) return resolve(items.map(({ i }) => ({ i, text: "완료" })));
      signal?.addEventListener("abort", () => setTimeout(() => reject(signal.reason), 100));
    })) as typeof provider.translate;
  const translate = createTranslator(provider, join(dir, "f.sqlite"));
  const leaving = new AbortController();
  const first = translate(TRACK, "ko", ["a lantern in the rain"], leaving.signal);
  await Bun.sleep(20);
  leaving.abort();
  await expect(first).rejects.toThrow();
  expect(await translate(TRACK, "ko", ["a lantern in the rain"])).toEqual(["완료"]);
  expect(calls).toBe(2);
});

test("only the languages the table names are supported, not inherited object keys", () => {
  expect(isSupportedLanguage("ko")).toBe(true);
  expect(isSupportedLanguage("zh-TW")).toBe(true);
  for (const inherited of ["constructor", "toString", "__proto__"]) expect(isSupportedLanguage(inherited)).toBe(false);
});

test("isTranslatable decides by script for Japanese and Chinese targets", () => {
  expect(isTranslatable("夜の駅で待ってる", "ja")).toBe(false);
  expect(isTranslatable("风吹过城市", "ja")).toBe(true);
  expect(isTranslatable("夜の駅で running", "ja")).toBe(true);
  expect(isTranslatable("风吹过城市", "zh-CN")).toBe(false);
  expect(isTranslatable("夜の駅で待ってる", "zh-CN")).toBe(true);
});

test("needsRetranslation flags lines left in another language", () => {
  expect(needsRetranslation("we run until the light", "we run until the light", "ko")).toBe(true);
  expect(needsRetranslation("we run until the light", undefined, "ko")).toBe(true);
  expect(needsRetranslation("夜の駅で待ってる", "夜の駅で待ってる", "ko")).toBe(true);
  expect(needsRetranslation("we run until the light", "빛이 올 때까지 달려", "ko")).toBe(false);
  expect(needsRetranslation("oh oh oh", undefined, "ko")).toBe(false);
  expect(needsRetranslation("OK", undefined, "ko")).toBe(false);
  expect(needsRetranslation("we run", "we run", "en")).toBe(false);
});

test("mixed-language songs get a second pass for the lines left untranslated", async () => {
  const lines = ["夜の駅で待ってる", "we run until the light", "风吹过城市", "oh oh oh", "夜の駅で running away"];
  const calls: { focus?: number[] }[] = [];
  const provider = asProvider(async () => []);
  provider.translate = (async (_lang: string, items: { i: number; text: string }[], options: { focus?: number[] } = {}) => {
    calls.push({ focus: options.focus });
    if (!options.focus)
      return [
        { i: 0, text: "밤의 역에서 기다려" },
        { i: 1, text: "we run until the light" },
        { i: 2, text: "" },
        { i: 3, text: "" },
        { i: 4, text: "밤의 역에서 running away" },
      ];
    return items.filter(({ i }) => options.focus?.includes(i)).map(({ i }) => ({ i, text: `다시 번역 ${i}` }));
  }) as typeof provider.translate;

  const translate = createTranslator(provider, join(dir, "f.sqlite"));
  const result = await translate(TRACK, "ko", lines);

  expect(calls).toHaveLength(2);
  expect(calls[1].focus).toEqual([1, 2]);
  expect(result).toEqual(["밤의 역에서 기다려", "다시 번역 1", "다시 번역 2", null, "밤의 역에서 running away"]);
});

test("a failed second pass keeps the first results", async () => {
  let call = 0;
  const provider = asProvider(async () => []);
  provider.translate = (async (_lang: string, _items: { i: number; text: string }[], options: { focus?: number[] } = {}) => {
    call++;
    if (options.focus) throw new Error("second pass down");
    return [
      { i: 0, text: "밤의 역에서 기다려" },
      { i: 1, text: "we run until the light" },
    ];
  }) as typeof provider.translate;

  const translate = createTranslator(provider, join(dir, "g.sqlite"));
  expect(await translate(TRACK, "ko", ["夜の駅で待ってる", "we run until the light"])).toEqual(["밤의 역에서 기다려", null]);
  expect(call).toBe(2);
  await translate(TRACK, "ko", ["夜の駅で待ってる", "we run until the light"]);
  expect(call).toBe(4);
});

test("an answer with no lines fails instead of caching an empty song", async () => {
  const provider = mock(async () => [] as { i: number; text: string }[]);
  const translate = createTranslator(asProvider(provider), join(dir, "empty.sqlite"));
  await expect(translate(TRACK, "en", ["안녕하세요"])).rejects.toThrow("provider returned no lines");
  await expect(translate(TRACK, "en", ["안녕하세요"])).rejects.toThrow("provider returned no lines");
  expect(provider).toHaveBeenCalledTimes(4);
});

test("lines the provider skipped get a second pass in every language, then the answer is cached", async () => {
  const provider = mock(async (_lang: string, items: { i: number; text: string }[], options?: { focus?: number[] }) =>
    options?.focus ? [{ i: 1, text: "Good night" }] : [{ i: 0, text: "Hello" }],
  );
  const translate = createTranslator({ id: "skip", translate: provider }, join(dir, "skip.sqlite"));
  expect(await translate(TRACK, "en", ["안녕", "잘 자"])).toEqual(["Hello", "Good night"]);
  await translate(TRACK, "en", ["안녕", "잘 자"]);
  expect(provider).toHaveBeenCalledTimes(2);
});

test("an empty entry counts as answered, so it is not asked again", async () => {
  const provider = mock(async () => [{ i: 0, text: "" }]);
  const translate = createTranslator({ id: "blank", translate: provider }, join(dir, "blank.sqlite"));
  expect(await translate(TRACK, "en", ["hello there"])).toEqual([null]);
  expect(provider).toHaveBeenCalledTimes(1);
});

test("rows from older prompt versions are removed on open", () => {
  const path = join(dir, "stale.sqlite");
  createTranslator(asProvider(async () => []), path);
  const db = new Database(path);
  const insert = db.query("INSERT INTO translations (key, lines, created) VALUES (?, '[]', ?)");
  insert.run("1:mock:ko:x:y", Date.now());
  insert.run(`${PROMPT_PREFIX}codex:ko:x:y`, Date.now());
  db.close();
  createTranslator(asProvider(async () => []), path);
  const keys = new Database(path).query<{ key: string }, []>("SELECT key FROM translations").all().map(({ key }) => key);
  expect(keys).toEqual([`${PROMPT_PREFIX}codex:ko:x:y`]);
});

test("rows older than the retention period are removed on open", () => {
  const path = join(dir, "expired.sqlite");
  createTranslator(asProvider(async () => []), path);
  const db = new Database(path);
  const insert = db.query("INSERT INTO translations (key, lines, created) VALUES (?, '[]', ?)");
  insert.run(`${PROMPT_PREFIX}codex:ko:x:old`, Date.now() - 400 * 86_400_000);
  insert.run(`${PROMPT_PREFIX}codex:ko:x:new`, Date.now());
  db.close();
  createTranslator(asProvider(async () => []), path);
  const keys = new Database(path).query<{ key: string }, []>("SELECT key FROM translations").all().map(({ key }) => key);
  expect(keys).toEqual([`${PROMPT_PREFIX}codex:ko:x:new`]);
});

test("long runs of m in a line do not make the vocalization check slow", () => {
  const started = performance.now();
  expect(needsRetranslation(`${"m".repeat(450)} baby`, "번역", "ko")).toBe(false);
  expect(performance.now() - started).toBeLessThan(100);
  expect(needsRetranslation("mmm hmm", undefined, "ko")).toBe(false);
});

test("failures are sorted into what the settings screen can explain", () => {
  const cases: [unknown, string][] = [
    [new Error("codex gateway 401: denied"), "rejected"],
    [new Error("openai 403: denied"), "rejected"],
    [new Error("Claude API 401: denied"), "rejected"],
    [new Error("openrouter 402: {}"), "no_credit"],
    [new Error("openai 404: no such model"), "not_found"],
    [new Error("openai 429: slow down"), "rate_limited"],
    [new Error("codex gateway unreachable: Error: Unable to connect"), "unreachable"],
    [new DOMException("slow", "TimeoutError"), "timeout"],
    [new Error("openai 500: boom"), "failed"],
    [new Error("codex gateway 503: login expired on port 401"), "failed"],
    ["not an error", "failed"],
  ];
  for (const [error, expected] of cases) expect(classifyFailure(error)).toBe(expected);
});

test("only transient failures are marked for another try", () => {
  const failure = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      return error;
    }
  };
  expect(isTransient(failure(() => parseLines("no json here")))).toBe(true);
  expect(isTransient(new DOMException("slow", "TimeoutError"))).toBe(true);
  expect(isTransient(new Error("codex gateway 401"))).toBe(false);
});

test("lineNeedsDisplay selects lines per meaning, Korean pronunciation, and romanization", () => {
  expect(readDisplayOptions({})).toEqual({ meaning: true, pronunciationKo: false, romanization: false });
  expect(readDisplayOptions({ SLT_SHOW_MEANING: "0", SLT_SHOW_PRONUNCIATION_KO: "1", SLT_SHOW_ROMANIZATION: "1" })).toEqual({
    meaning: false,
    pronunciationKo: true,
    romanization: true,
  });

  const onlyMeaning = { meaning: true, pronunciationKo: false, romanization: false };
  const onlyPk = { meaning: false, pronunciationKo: true, romanization: false };
  const onlyRm = { meaning: false, pronunciationKo: false, romanization: true };

  expect(lineNeedsDisplay("오늘도 걷는다", "ko", onlyMeaning)).toBe(false);
  expect(lineNeedsDisplay("오늘도 걷는다", "ko", onlyPk)).toBe(false);
  expect(lineNeedsDisplay("오늘도 걷는다", "ko", onlyRm)).toBe(true);

  expect(lineNeedsDisplay("hello world", "ko", onlyPk)).toBe(true);
  expect(lineNeedsDisplay("hello world", "ko", onlyRm)).toBe(false);

  expect(lineNeedsDisplay("夜の駅で待ってる", "ko", onlyPk)).toBe(true);
  expect(lineNeedsDisplay("夜の駅で待ってる", "ko", onlyRm)).toBe(true);
  expect(lineNeedsDisplay("♪", "ko", { meaning: true, pronunciationKo: true, romanization: true })).toBe(false);
});

test("annotate supports meaning, Korean pronunciation, romanization, second-pass retry, and isolated cache", async () => {
  const calls: { focus?: number[]; display?: unknown }[] = [];
  const provider = {
    id: "multi",
    translate: async (
      _lang: string,
      items: { i: number; text: string }[],
      options: { focus?: number[]; display?: { meaning: boolean; pronunciationKo: boolean; romanization: boolean } } = {},
    ) => {
      calls.push({ focus: options.focus, display: options.display });
      if (!options.focus) {
        return [
          { i: 0, meaning: "밤의 역에서 기다려", pronunciation_ko: "夜の駅で待ってる", romanization: "yoru no eki de matteru" },
          { i: 1, meaning: "안녕 세상", pronunciation_ko: "헬로 월드", romanization: "hello world" },
          { i: 2, meaning: "", pronunciation_ko: "", romanization: "oneuldo geonneunda" },
        ];
      }
      return items
        .filter(({ i }) => options.focus?.includes(i))
        .map(({ i }) => ({ i, meaning: "밤의 역에서 기다려", pronunciation_ko: "요루노 에키데 맛테루", romanization: "yoru no eki de matteru" }));
    },
  };

  const translate = createTranslator(provider, join(dir, "multi.sqlite"));
  const display = { meaning: true, pronunciationKo: true, romanization: true };
  const lines = ["夜の駅で待ってる", "hello world", "오늘도 걷는다", "♪"];

  const first = await translate.annotate(TRACK, "ko", lines, display);
  expect(calls).toHaveLength(2);
  expect(calls[1].focus).toEqual([0]);
  expect(first).toEqual([
    { meaning: "밤의 역에서 기다려", pronunciationKo: "요루노 에키데 맛테루", romanization: "yoru no eki de matteru" },
    { meaning: "안녕 세상", pronunciationKo: "헬로 월드", romanization: null },
    { meaning: null, pronunciationKo: null, romanization: "oneuldo geonneunda" },
    null,
  ]);

  expect(await translate.annotate(TRACK, "ko", lines, display)).toEqual(first);
  expect(calls).toHaveLength(2);

  const mockAll = await createTranslator(providerFromEnv({ SLT_TRANSLATOR: "mock" }), join(dir, "mock-multi.sqlite")).annotate(
    TRACK,
    "ko",
    ["夜の駅で待ってる"],
    display,
  );
  expect(mockAll).toEqual([{ meaning: "〔1〕", pronunciationKo: "발음 1", romanization: "romaji 1" }]);
});
