import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./config";

const PROMPT_VERSION = 3;
const CACHE_TTL_MS = 180 * 86_400_000;
const REQUEST_TIMEOUT_MS = 180_000;
const MAX_ATTEMPTS = 3;

const LANGUAGE_NAMES: Record<string, string> = {
  ko: "Korean",
  en: "English",
  ja: "Japanese",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  es: "Spanish",
  fr: "French",
  de: "German",
};

export const isSupportedLanguage = (lang: string) => Object.hasOwn(LANGUAGE_NAMES, lang);

export type DisplayOptions = {
  meaning: boolean;
  pronunciationKo: boolean;
  romanization: boolean;
};

export type LyricAnnotation = {
  meaning: string | null;
  pronunciationKo: string | null;
  romanization: string | null;
};

export const DEFAULT_DISPLAY: DisplayOptions = {
  meaning: true,
  pronunciationKo: false,
  romanization: false,
};

export const hasAnyDisplay = (display: DisplayOptions) => display.meaning || display.pronunciationKo || display.romanization;

export const isMeaningOnly = (display?: DisplayOptions) =>
  !display || (display.meaning && !display.pronunciationKo && !display.romanization);

export function readDisplayOptions(env: Record<string, string | undefined>): DisplayOptions {
  return {
    meaning: env.SLT_SHOW_MEANING !== "0",
    pronunciationKo: env.SLT_SHOW_PRONUNCIATION_KO === "1",
    romanization: env.SLT_SHOW_ROMANIZATION === "1",
  };
}

const displayTag = (display: DisplayOptions) =>
  [display.meaning && "m", display.pronunciationKo && "pk", display.romanization && "rm"].filter(Boolean).join("+");

const SYSTEM = `You translate song lyrics for display directly under each original line in a music player.
Translate each line so it reads naturally as lyrics in the target language, keeping tone, imagery, and wordplay rather than translating word for word.
Read the whole song first and keep repeated lines and recurring phrases consistent.
Songs often mix languages, such as Japanese, Chinese, Korean, and English, both across lines and inside a single line. Translate every line and every part of a line that is not in the target language. Do not leave English or any other language untranslated because it looks like a hook, a chorus, or a stylistic choice. When a line mixes languages, return the whole line fully in the target language.
Keep only proper nouns and pure vocalizations such as "oh" or "la la" as they are.
Return exactly one entry for every input index. Return an empty string only when the entire line is already in the target language, or is only a vocalization or a symbol.
If the request has a "retranslate" list, an earlier attempt left those lines untranslated or partly untranslated. Translate those lines fully into the target language, using the other lines only as context, and return entries for those indexes only.`;

const JSON_RULE = `Respond with only a JSON object of the form {"lines":[{"i":0,"text":"..."}]}, with no Markdown fences and no other text.`;

const SCHEMA = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: { i: { type: "integer" }, text: { type: "string" } },
        required: ["i", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["lines"],
  additionalProperties: false,
};

function buildSystemPrompt(display?: DisplayOptions) {
  if (isMeaningOnly(display)) return SYSTEM;
  const parts = [
    "You annotate song lyrics for display directly under each original line in a music player.",
    "Read the whole song first and keep repeated lines and recurring phrases consistent.",
  ];
  if (display!.meaning) {
    parts.push(
      'For "meaning": translate each line naturally as lyrics in the target language, keeping tone, imagery, and wordplay. Translate every non-target-language part in mixed-language lines. Keep only proper nouns and pure vocalizations as they are. Return "" for "meaning" when the entire line is already in the target language, or is only a vocalization or a symbol.',
    );
  }
  if (display!.pronunciationKo) {
    parts.push(
      'For "pronunciation_ko": write how the original line is sung in natural Korean Hangul pronunciation (e.g., Japanese kanji/kana, Chinese, English, or other foreign words written phonetically in Hangul). For mixed lines with Korean and foreign words, return the entire line in Hangul pronunciation. Return "" when the entire line is already written only in Korean Hangul or has no speakable letters.',
    );
  }
  if (display!.romanization) {
    parts.push(
      'For "romanization": write how the original line is sung in clean Latin-alphabet romanization (e.g., Hepburn romaji for Japanese, Revised Romanization for Korean, tone-free pinyin for Chinese). For mixed lines with non-Latin and Latin words, return the entire line in Latin letters. Return "" when the entire line is already written only in Latin letters or has no speakable letters.',
    );
  }
  parts.push(
    'Return exactly one entry for every input index. If the request has a "retranslate" list, fill or fix the requested fields for those indexes using the other lines as context, and return entries for those indexes only.',
  );
  return parts.join("\n");
}

function buildSchema(display?: DisplayOptions) {
  if (isMeaningOnly(display)) return SCHEMA;
  const properties: Record<string, { type: string }> = { i: { type: "integer" } };
  const required = ["i"];
  if (display!.meaning) {
    properties.meaning = { type: "string" };
    required.push("meaning");
  }
  if (display!.pronunciationKo) {
    properties.pronunciation_ko = { type: "string" };
    required.push("pronunciation_ko");
  }
  if (display!.romanization) {
    properties.romanization = { type: "string" };
    required.push("romanization");
  }
  return {
    type: "object",
    properties: {
      lines: {
        type: "array",
        items: {
          type: "object",
          properties,
          required,
          additionalProperties: false,
        },
      },
    },
    required: ["lines"],
    additionalProperties: false,
  };
}

function buildJsonRule(display?: DisplayOptions) {
  if (isMeaningOnly(display)) return JSON_RULE;
  const sample: Record<string, unknown> = { i: 0 };
  if (display!.meaning) sample.meaning = "...";
  if (display!.pronunciationKo) sample.pronunciation_ko = "...";
  if (display!.romanization) sample.romanization = "...";
  return `Respond with only a JSON object of the form ${JSON.stringify({ lines: [sample] })}, with no Markdown fences and no other text.`;
}

type InputItem = { i: number; text: string };
type Item = {
  i: number;
  text?: string;
  meaning?: string;
  pronunciation_ko?: string;
  romanization?: string;
};
type TranslateOptions = { signal?: AbortSignal; focus?: number[]; display?: DisplayOptions };
export type Provider = { id: string; translate: (lang: string, items: InputItem[], options?: TranslateOptions) => Promise<Item[]> };
type SseEvent = { type?: string; [key: string]: unknown };

class RetryableError extends Error {}

export const isTransient = (error: unknown) =>
  error instanceof RetryableError || (error instanceof DOMException && error.name === "TimeoutError");

export function classifyFailure(error: unknown) {
  if (error instanceof DOMException && error.name === "TimeoutError") return "timeout";
  const message = error instanceof Error ? error.message : "";
  const status = Number(message.match(/^[^:]*?\b([45]\d\d):/)?.[1]);
  if (status === 401 || status === 403) return "rejected";
  if (status === 402) return "no_credit";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  return message.includes("unreachable") ? "unreachable" : "failed";
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

const requestSignal = (signal?: AbortSignal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS);

const isAbort = (error: unknown) => error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError");

const raceAbort = <T>(promise: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });

const userContent = (lang: string, items: InputItem[], focus?: number[], display?: DisplayOptions) => {
  const fields = isMeaningOnly(display)
    ? undefined
    : [display!.meaning && "meaning", display!.pronunciationKo && "pronunciation_ko", display!.romanization && "romanization"].filter(Boolean);
  return JSON.stringify({
    target_language: LANGUAGE_NAMES[lang],
    ...(fields ? { fields } : {}),
    lines: items,
    ...(focus?.length ? { retranslate: focus } : {}),
  });
};

const HANGUL = /\p{Script=Hangul}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
const VOCALIZATION = /^(?:o+h+|a+h+|la|na|ye+a+h?|hey|wo+|whoa|uh|m|hmm|ha|da|doo|ya|yo)+$/;

const lettersOf = (text: string): string[] => text.match(/\p{L}/gu) ?? [];

const isTargetScript = (char: string, lang: string): boolean | null => {
  if (lang === "ko") return HANGUL.test(char);
  if (lang === "ja") return KANA.test(char) || HAN.test(char);
  if (lang === "zh-CN" || lang === "zh-TW") return HAN.test(char);
  return null;
};

const foreignLetterCount = (text: string, lang: string) => {
  const letters = lettersOf(text);
  if (lang === "ja" && !letters.some((char) => KANA.test(char))) return letters.filter((char) => !KANA.test(char)).length;
  return letters.filter((char) => isTargetScript(char, lang) === false).length;
};

const isVocalization = (text: string) => VOCALIZATION.test(lettersOf(text).join("").toLowerCase());

export function isTranslatable(text: string, lang: string) {
  const letters = lettersOf(text);
  if (!letters.length) return false;
  if (isTargetScript(letters[0], lang) === null) return true;
  return foreignLetterCount(text, lang) > 0;
}

export const needsKoreanPronunciation = (text: string) => lettersOf(text).some((char) => !HANGUL.test(char));

export const needsRomanization = (text: string) => lettersOf(text).some((char) => !LATIN.test(char));

export function lineNeedsDisplay(text: string, lang: string, display: DisplayOptions) {
  if (!lettersOf(text).length) return false;
  return (
    (display.meaning && isTranslatable(text, lang)) ||
    (display.pronunciationKo && needsKoreanPronunciation(text)) ||
    (display.romanization && needsRomanization(text))
  );
}

export function needsRetranslation(source: string, translation: string | undefined, lang: string) {
  if (isTargetScript("a", lang) === null || isVocalization(source) || foreignLetterCount(source, lang) < 3) return false;
  if (!translation || normalize(translation) === normalize(source)) return true;
  return !lettersOf(translation).some((char) => isTargetScript(char, lang));
}

function needsPronunciationRetry(source: string, value: string | undefined, target: RegExp) {
  if (isVocalization(source)) return false;
  const nonTarget = lettersOf(source).filter((char) => !target.test(char)).length;
  if (nonTarget < 3) return false;
  if (!value || normalize(value) === normalize(source)) return true;
  return !lettersOf(value).some((char) => target.test(char));
}

export function parseLines(text: string): Item[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new RetryableError("response has no JSON object");
  let lines: unknown;
  try {
    lines = (JSON.parse(text.slice(start, end + 1)) as { lines?: unknown }).lines;
  } catch {
    throw new RetryableError("response JSON is invalid");
  }
  if (!Array.isArray(lines)) throw new RetryableError("response JSON has no lines array");
  return lines.filter(
    (line): line is Item =>
      typeof line === "object" &&
      line !== null &&
      Number.isInteger((line as Item).i) &&
      (typeof (line as Item).text === "string" ||
        typeof (line as Item).meaning === "string" ||
        typeof (line as Item).pronunciation_ko === "string" ||
        typeof (line as Item).romanization === "string"),
  );
}

const parseSseBlock = (block: string): SseEvent | null => {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  return data && data !== "[DONE]" ? (JSON.parse(data) as SseEvent) : null;
};

export async function* readSse(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const event = parseSseBlock(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (event) yield event;
    }
  }
  const last = parseSseBlock(buffer.trim());
  if (last) yield last;
}

async function withRetry<T>(work: () => Promise<T>, delayMs: number, signal?: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof RetryableError) || attempt >= MAX_ATTEMPTS) throw error;
      await Bun.sleep(delayMs * attempt);
      signal?.throwIfAborted();
    }
  }
}

type Env = Record<string, string | undefined>;

export const CONNECTIONS: Record<string, { label: string; urlVar: string; keyVar: string; defaultUrl: string }> = {
  codex: { label: "Codex Gateway", urlVar: "CODEX_GATEWAY_BASE_URL", keyVar: "CODEX_GATEWAY_API_KEY", defaultUrl: "" },
  openrouter: { label: "OpenRouter", urlVar: "OPENROUTER_BASE_URL", keyVar: "OPENROUTER_API_KEY", defaultUrl: "https://openrouter.ai/api/v1" },
  claude: { label: "Claude", urlVar: "ANTHROPIC_BASE_URL", keyVar: "ANTHROPIC_API_KEY", defaultUrl: "https://api.anthropic.com" },
  openai: { label: "OpenAI API", urlVar: "OPENAI_BASE_URL", keyVar: "OPENAI_API_KEY", defaultUrl: "https://api.openai.com/v1" },
};

export const translatorId = (env: Env) => env.SLT_TRANSLATOR || "codex";

const connectionFrom = (id: string, env: Env) => {
  const { urlVar, keyVar, defaultUrl } = CONNECTIONS[id];
  return { baseUrl: env[urlVar] || defaultUrl, apiKey: env[keyVar] };
};

const STREAM_FAILURES = new Set(["response.failed", "response.incomplete", "response.refusal.done", "error"]);

const CODEX_SERVICE_TIERS = ["priority", "default"] as const;
type CodexServiceTier = (typeof CODEX_SERVICE_TIERS)[number];

type ConnectionOptions = { baseUrl: string; apiKey?: string; model: string; effort: string; retryDelayMs?: number };

function createResponsesProvider(
  name: string,
  label: string,
  { baseUrl, apiKey, model, effort, retryDelayMs = 2000 }: ConnectionOptions,
  extraBody: (display?: DisplayOptions) => Record<string, unknown>,
  isRetryableStatus: (status: number) => boolean,
): Provider {
  const { urlVar, keyVar } = CONNECTIONS[name];

  async function once(lang: string, items: InputItem[], { signal, focus, display }: TranslateOptions) {
    if (!baseUrl) throw new Error(`${urlVar} is not set`);
    if (!apiKey) throw new Error(`${keyVar} is not set`);
    let res: Response;
    try {
      res = await fetch(`${baseUrl.replace(/\/+$/, "")}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          instructions: `${buildSystemPrompt(display)}\n${buildJsonRule(display)}`,
          input: [{ role: "user", content: userContent(lang, items, focus, display) }],
          store: false,
          stream: true,
          reasoning: { effort },
          ...extraBody(display),
        }),
        signal: requestSignal(signal),
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new RetryableError(`${label} unreachable: ${String(error)}`);
    }
    if (!res.ok || !res.body) {
      const detail = `${label} ${res.status}: ${(await res.text()).slice(0, 300)}`;
      throw isRetryableStatus(res.status) ? new RetryableError(detail) : new Error(detail);
    }

    let deltas = "";
    let done: string | null = null;
    const events = async function* () {
      try {
        yield* readSse(res.body!);
      } catch (error) {
        if (isAbort(error)) throw error;
        throw new RetryableError(`${label} stream broke: ${String(error)}`);
      }
    };
    for await (const event of events()) {
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") deltas += event.delta;
      else if (event.type === "response.output_text.done" && typeof event.text === "string") done = event.text;
      else if (STREAM_FAILURES.has(String(event.type))) throw new Error(`${label} ${event.type}: ${JSON.stringify(event).slice(0, 300)}`);
    }
    return parseLines(done ?? deltas);
  }

  return {
    id: `${name}:${model}:${effort}`,
    translate: (lang, items, options = {}) => withRetry(() => once(lang, items, options), retryDelayMs, options.signal),
  };
}

export function createCodexProvider({ serviceTier = "priority", ...options }: ConnectionOptions & { serviceTier?: CodexServiceTier }) {
  const tier = serviceTier === "priority" ? { service_tier: "priority" } : {};
  return createResponsesProvider(
    "codex",
    "codex gateway",
    options,
    () => tier,
    (status) => status === 429 || status === 500 || status === 502 || status === 504,
  );
}

export function createOpenAIProvider(options: ConnectionOptions) {
  return createResponsesProvider(
    "openai",
    "openai",
    options,
    (display) => ({ text: { format: { type: "json_schema", name: "lyrics_translation", strict: true, schema: buildSchema(display) } } }),
    (status) => status === 429 || status >= 500,
  );
}

export function createOpenRouterProvider(options: ConnectionOptions): Provider {
  const { baseUrl, apiKey, model, effort, retryDelayMs = 2000 } = options;

  async function once(lang: string, items: InputItem[], { signal, focus, display }: TranslateOptions) {
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
    let res: Response;
    try {
      res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "x-title": "Spotify Lyrics Translator",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: buildSystemPrompt(display) },
            { role: "user", content: userContent(lang, items, focus, display) },
          ],
          response_format: { type: "json_schema", json_schema: { name: "lyrics_translation", strict: true, schema: buildSchema(display) } },
          provider: { require_parameters: true },
          reasoning: { effort, exclude: true },
        }),
        signal: requestSignal(signal),
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new RetryableError(`openrouter unreachable: ${String(error)}`);
    }

    const raw = await res.text();
    const detail = `openrouter ${res.status}: ${raw.slice(0, 300)}`;
    if (res.status === 429 || res.status >= 500) throw new RetryableError(detail);
    if (!res.ok) throw new Error(detail);

    const body = JSON.parse(raw) as {
      error?: { code?: number; message?: string };
      choices?: { finish_reason?: string; message?: { content?: string | null } }[];
    };
    if (body.error) {
      const code = body.error.code ?? 0;
      const coded = `openrouter ${code || res.status}: ${raw.slice(0, 300)}`;
      throw code === 429 || code >= 500 ? new RetryableError(coded) : new Error(coded);
    }
    const choice = body.choices?.[0];
    if (choice?.finish_reason === "length") throw new Error("openrouter answer was cut off");
    return parseLines(choice?.message?.content ?? "");
  }

  return {
    id: `openrouter:${model}:${effort}`,
    translate: (lang, items, options = {}) => withRetry(() => once(lang, items, options), retryDelayMs, options.signal),
  };
}

export function createClaudeProvider(options: ConnectionOptions): Provider {
  const { baseUrl, apiKey, model, effort, retryDelayMs = 2000 } = options;

  async function once(lang: string, items: InputItem[], { signal, focus, display }: TranslateOptions) {
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    let res: Response;
    try {
      res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "server-side-fallback-2026-07-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 16000,
          fallbacks: "default",
          output_config: { effort, format: { type: "json_schema", schema: buildSchema(display) } },
          system: buildSystemPrompt(display),
          messages: [{ role: "user", content: userContent(lang, items, focus, display) }],
        }),
        signal: requestSignal(signal),
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new RetryableError(`anthropic unreachable: ${String(error)}`);
    }
    if (!res.ok) {
      const detail = `Claude API ${res.status}: ${(await res.text()).slice(0, 300)}`;
      throw res.status === 429 || res.status >= 500 ? new RetryableError(detail) : new Error(detail);
    }
    const message = (await res.json()) as { stop_reason: string; content: { type: string; text?: string }[] };
    if (message.stop_reason !== "end_turn") throw new Error(`Claude stopped with ${message.stop_reason}`);
    return parseLines(message.content.find((block) => block.type === "text")?.text ?? "");
  }

  return {
    id: `claude:${model}:${effort}`,
    translate: (lang, items, options = {}) => withRetry(() => once(lang, items, options), retryDelayMs, options.signal),
  };
}

const mockProvider: Provider = {
  id: "mock",
  translate: async (_lang, items, { focus, display } = {}) =>
    items
      .filter(({ i }) => !focus || focus.includes(i))
      .map(({ i }) =>
        isMeaningOnly(display)
          ? { i, text: `〔${i + 1}〕` }
          : {
              i,
              ...(display!.meaning ? { meaning: `〔${i + 1}〕` } : {}),
              ...(display!.pronunciationKo ? { pronunciation_ko: `발음 ${i + 1}` } : {}),
              ...(display!.romanization ? { romanization: `romaji ${i + 1}` } : {}),
            },
      ),
};

export function providerFromEnv(env: Env = process.env): Provider {
  const effort = env.SLT_EFFORT || "medium";
  switch (translatorId(env)) {
    case "codex": {
      const serviceTier = env.CODEX_SERVICE_TIER || "priority";
      if (!CODEX_SERVICE_TIERS.includes(serviceTier as CodexServiceTier))
        throw new Error(`CODEX_SERVICE_TIER must be one of ${CODEX_SERVICE_TIERS.join(", ")}: ${serviceTier}`);
      return createCodexProvider({
        ...connectionFrom("codex", env),
        model: env.CODEX_MODEL || "gpt-6-astra",
        effort,
        serviceTier: serviceTier as CodexServiceTier,
      });
    }
    case "openrouter":
      return createOpenRouterProvider({
        ...connectionFrom("openrouter", env),
        model: env.OPENROUTER_MODEL || "openai/gpt-6-luna",
        effort,
      });
    case "claude":
      return createClaudeProvider({ ...connectionFrom("claude", env), model: env.ANTHROPIC_MODEL || env.SLT_MODEL || "claude-opus-5-5", effort });
    case "openai":
      return createOpenAIProvider({ ...connectionFrom("openai", env), model: env.OPENAI_MODEL || "gpt-6-luna", effort });
    case "mock":
      return mockProvider;
    default:
      throw new Error(`unknown SLT_TRANSLATOR: ${env.SLT_TRANSLATOR}`);
  }
}

const databases = new Map<string, Database>();

function openCache(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  let db = databases.get(path);
  if (!db) {
    db = new Database(path, { create: true });
    databases.set(path, db);
  }
  db.run("CREATE TABLE IF NOT EXISTS translations (key TEXT PRIMARY KEY, lines TEXT NOT NULL, created INTEGER NOT NULL)");
  db.run("DELETE FROM translations WHERE key NOT LIKE ? OR created < ?", [`${PROMPT_VERSION}:%`, Date.now() - CACHE_TTL_MS]);
  return db;
}

const cleanField = (value: string | undefined, source: string) => {
  const trimmed = value?.trim();
  return trimmed && normalize(trimmed) !== source ? trimmed : null;
};

export type TranslatorFn = {
  (trackId: string, lang: string, lines: string[], signal?: AbortSignal): Promise<(string | null)[]>;
  annotate: (
    trackId: string,
    lang: string,
    lines: string[],
    display?: DisplayOptions,
    signal?: AbortSignal,
  ) => Promise<(LyricAnnotation | null)[]>;
};

export function createTranslator(provider: Provider = providerFromEnv(), dbPath = join(DATA_DIR, "cache.sqlite")): TranslatorFn {
  const db = openCache(dbPath);
  const read = db.query<{ lines: string }, [string]>("SELECT lines FROM translations WHERE key = ?");
  const write = db.query("INSERT OR REPLACE INTO translations (key, lines, created) VALUES (?, ?, ?)");
  const jobs = new Map<string, { promise: Promise<(LyricAnnotation | null)[]>; controller: AbortController; waiters: number }>();

  const keyOf = (trackId: string, lang: string, lines: string[], display: DisplayOptions) => {
    const hash = Bun.hash(lines.join("\n")).toString(16);
    if (isMeaningOnly(display)) return [PROMPT_VERSION, provider.id, lang, trackId, hash].join(":");
    return [PROMPT_VERSION, provider.id, lang, displayTag(display), trackId, hash].join(":");
  };

  async function run(key: string, lang: string, lines: string[], display: DisplayOptions, signal: AbortSignal) {
    if (!hasAnyDisplay(display)) return lines.map(() => null);
    const meaningOnly = isMeaningOnly(display);
    const items = lines
      .map((text, i) => ({ i, text: normalize(text) }))
      .filter(({ text }) => lineNeedsDisplay(text, lang, display));
    const sources = new Map(items.map(({ i, text }) => [i, text]));
    const byIndex = new Map<number, { meaning?: string; pronunciationKo?: string; romanization?: string }>();
    const answered = new Set<number>();

    const accept = (entries: Item[], focus?: Set<number>) => {
      for (const entry of entries) {
        const source = sources.get(entry.i);
        if (source === undefined || (focus && !focus.has(entry.i))) continue;
        answered.add(entry.i);
        const current = byIndex.get(entry.i) ?? {};
        if (display.meaning) {
          const rawMeaning = (meaningOnly ? entry.text : (entry.meaning ?? entry.text))?.trim();
          if (rawMeaning && (!focus || !needsRetranslation(source, rawMeaning, lang) || !current.meaning)) {
            current.meaning = rawMeaning;
          }
        }
        if (display.pronunciationKo) {
          const rawPk = entry.pronunciation_ko?.trim();
          if (rawPk && (!focus || !needsPronunciationRetry(source, rawPk, HANGUL) || !current.pronunciationKo)) {
            current.pronunciationKo = rawPk;
          }
        }
        if (display.romanization) {
          const rawRm = entry.romanization?.trim();
          if (rawRm && (!focus || !needsPronunciationRetry(source, rawRm, LATIN) || !current.romanization)) {
            current.romanization = rawRm;
          }
        }
        byIndex.set(entry.i, current);
      }
    };

    const needsSecondPass = ({ i, text }: InputItem) => {
      if (!answered.has(i)) return true;
      const current = byIndex.get(i);
      if (display.meaning && isTranslatable(text, lang) && needsRetranslation(text, current?.meaning, lang)) return true;
      if (display.pronunciationKo && needsKoreanPronunciation(text) && needsPronunciationRetry(text, current?.pronunciationKo, HANGUL))
        return true;
      if (display.romanization && needsRomanization(text) && needsPronunciationRetry(text, current?.romanization, LATIN)) return true;
      return false;
    };

    let complete = true;
    if (items.length) {
      const options: TranslateOptions = meaningOnly ? { signal } : { signal, display };
      accept(await provider.translate(lang, items, options));
      const focus = items.filter(needsSecondPass).map(({ i }) => i);
      if (focus.length) {
        try {
          accept(await provider.translate(lang, items, { ...options, focus }), new Set(focus));
        } catch (error) {
          if (signal.aborted) throw error;
          complete = false;
        }
      }
      if (!answered.size) throw new RetryableError("provider returned no lines");
    }

    const result: (LyricAnnotation | null)[] = lines.map((_, i) => {
      const source = sources.get(i);
      const entry = byIndex.get(i);
      if (!source || !entry) return null;
      const meaning = display.meaning && isTranslatable(source, lang) ? cleanField(entry.meaning, source) : null;
      const pronunciationKo = display.pronunciationKo && needsKoreanPronunciation(source) ? cleanField(entry.pronunciationKo, source) : null;
      const romanization = display.romanization && needsRomanization(source) ? cleanField(entry.romanization, source) : null;
      if (!meaning && !pronunciationKo && !romanization) return null;
      return { meaning, pronunciationKo, romanization };
    });

    if (complete) {
      const stored = meaningOnly ? result.map((entry) => entry?.meaning ?? null) : result;
      write.run(key, JSON.stringify(stored), Date.now());
    }
    return result;
  }

  async function annotate(
    trackId: string,
    lang: string,
    lines: string[],
    display: DisplayOptions = DEFAULT_DISPLAY,
    signal?: AbortSignal,
  ): Promise<(LyricAnnotation | null)[]> {
    const key = keyOf(trackId, lang, lines, display);
    const cached = read.get(key);
    if (cached) {
      const parsed = JSON.parse(cached.lines) as unknown[];
      if (isMeaningOnly(display)) {
        return (parsed as (string | null)[]).map((meaning) =>
          meaning ? { meaning, pronunciationKo: null, romanization: null } : null,
        );
      }
      return parsed as (LyricAnnotation | null)[];
    }

    let job = jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const promise = run(key, lang, lines, display, controller.signal).finally(() => {
        if (jobs.get(key)?.controller === controller) jobs.delete(key);
      });
      promise.catch(() => {});
      job = { promise, controller, waiters: 0 };
      jobs.set(key, job);
    }

    const current = job;
    current.waiters++;
    try {
      return await (signal ? raceAbort(current.promise, signal) : current.promise);
    } finally {
      current.waiters--;
      if (current.waiters === 0 && signal?.aborted) {
        current.controller.abort();
        if (jobs.get(key) === current) jobs.delete(key);
      }
    }
  }

  const translate = (async (trackId: string, lang: string, lines: string[], signal?: AbortSignal) =>
    (await annotate(trackId, lang, lines, DEFAULT_DISPLAY, signal)).map((entry) => entry?.meaning ?? null)) as TranslatorFn;
  translate.annotate = annotate;
  return translate;
}
