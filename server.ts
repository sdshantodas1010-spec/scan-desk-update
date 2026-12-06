import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '24mb' }));

// Security headers across API responses
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// In-memory sliding-window rate limiter for AI routes (50 requests per 60s per IP)
const AI_WINDOW_MS = 60_000;
const AI_MAX_REQ = 50;
const aiRateMap = new Map<string, number[]>();

function isAiRateLimited(ipKey: string): boolean {
  const now = Date.now();
  const timestamps = (aiRateMap.get(ipKey) || []).filter(
    (ts) => now - ts < AI_WINDOW_MS
  );
  if (timestamps.length >= AI_MAX_REQ) {
    aiRateMap.set(ipKey, timestamps);
    return true;
  }
  timestamps.push(now);
  aiRateMap.set(ipKey, timestamps);
  if (aiRateMap.size > 500) {
    for (const [k, list] of aiRateMap.entries()) {
      if (list.every((ts) => now - ts >= AI_WINDOW_MS)) {
        aiRateMap.delete(k);
      }
    }
  }
  return false;
}

const ALLOWED_OCR_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_OCR_MODES = new Set(['text', 'table', 'translate']);
const SAFE_LANG_REGEX = /^[a-zA-Z0-9\s\-+(),/]{1,48}$/;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseImagePayload(
  rawData: string,
  declaredMime?: string
): { mimeType: string; data: string } | null {
  const trimmed = rawData.trim();
  let mimeType =
    declaredMime && declaredMime !== 'image/jpg'
      ? declaredMime
      : declaredMime === 'image/jpg'
      ? 'image/jpeg'
      : 'image/jpeg';

  let data = trimmed;
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
    if (!match) return null;
    const extractedMime = match[1].toLowerCase().trim();
    mimeType = extractedMime === 'image/jpg' ? 'image/jpeg' : extractedMime;
    data = match[2].trim();
  } else if (trimmed.includes(',')) {
    data = trimmed.split(',')[1].trim();
  }

  if (!ALLOWED_OCR_MIMES.has(mimeType)) {
    mimeType = 'image/jpeg';
  }
  if (!data || data.length > 16_000_000) {
    return null;
  }
  return { mimeType, data };
}

function sanitizeJsonControlChars(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else if (ch.charCodeAt(0) < 0x20) {
        out += ' ';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
    }
  }
  return out;
}

function closeOpenJsonBrackets(prefix: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < prefix.length; i++) {
    const ch = prefix[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else {
      if (ch === '"') inString = true;
      else if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if ((ch === '}' || ch === ']') && stack.length > 0) stack.pop();
    }
  }
  let cleaned = prefix.replace(/,\s*$/, '');
  if (inString) {
    cleaned = cleaned.replace(/\\+$/, '') + '"';
  }
  cleaned = cleaned.replace(/,\s*$/, '');
  while (stack.length > 0) {
    cleaned += stack.pop();
  }
  return cleaned;
}

function recoverTruncatedJson<T>(rawObjectText: string): T | null {
  let tries = 0;
  for (let pos = rawObjectText.length; pos > 2 && tries < 60; pos--) {
    const ch = rawObjectText[pos - 1];
    if (ch !== '}' && ch !== ']' && ch !== '"') continue;
    tries++;
    const slice = rawObjectText.slice(0, pos);
    const closed = closeOpenJsonBrackets(slice).replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(closed) as T;
    } catch {
      // continue scanning earlier safe token boundary
    }
  }
  return null;
}

function parseGeminiJson<T>(rawText: string | undefined, fallback?: T): T {
  const text = (rawText ?? '').trim();
  if (!text) {
    if (fallback !== undefined) return fallback;
    throw new Error('Model returned an empty response.');
  }

  const stripped = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const firstBrace = stripped.indexOf('{');
  const candidate = firstBrace >= 0 ? stripped.slice(firstBrace) : stripped;
  const sanitized = sanitizeJsonControlChars(candidate).replace(
    /,\s*([}\]])/g,
    '$1'
  );

  // 1. Direct parse & brace-trimmed parse
  const attempts: string[] = [text, stripped, sanitized];
  const lastBrace = sanitized.lastIndexOf('}');
  if (lastBrace > 0) {
    attempts.push(sanitized.slice(0, lastBrace + 1));
  }

  for (const item of attempts) {
    try {
      return JSON.parse(item) as T;
    } catch {
      // continue
    }
  }

  // 2. Recover gracefully if MAX_TOKENS truncated the JSON mid-array/object
  if (sanitized.startsWith('{')) {
    const recovered = recoverTruncatedJson<T>(sanitized);
    if (recovered !== null) {
      return recovered;
    }
  }

  if (fallback !== undefined) return fallback;
  console.error(
    'Unparseable Gemini JSON snippet:',
    JSON.stringify({
      length: text.length,
      head: text.slice(0, 160),
      tail: text.slice(-160),
    })
  );
  throw new Error('Failed to parse structured JSON response from AI.');
}

function classifyGeminiHttpError(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown AI error');
  const lower = raw.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('403')
  ) {
    return {
      status: 401,
      code: 'API_KEY_INVALID',
      message:
        'Gemini API key permission denied or invalid. Please check GEMINI_API_KEY in AI Studio Settings > Secrets, or switch to Private Offline OCR.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      code: 'RATE_LIMITED',
      message:
        'AI request quota temporarily reached. Wait a few seconds and retry, or use Private Offline OCR.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 500,
      code: 'MODEL_UNAVAILABLE',
      message: `AI model configuration error: ${raw}`,
    };
  }
  if (lower.includes('safety') || lower.includes('blocked')) {
    return {
      status: 422,
      code: 'SAFETY_BLOCKED',
      message: 'This image was blocked by safety filters. Try cropping or using Private Offline OCR.',
    };
  }
  return {
    status: 500,
    code: 'AI_ERROR',
    message: `AI processing error: ${raw}. You can retry or switch to Private Offline OCR.`,
  };
}

async function callGeminiWithRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    const isTransient =
      msg.includes('503') ||
      msg.includes('500') ||
      msg.includes('unavailable') ||
      msg.includes('timeout') ||
      msg.includes('fetch failed') ||
      msg.includes('econnreset');
    if (!isTransient) throw err;
    await new Promise((r) => setTimeout(r, 700));
    return await fn();
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, aiConfigured: Boolean(getGeminiClient()) });
});

app.post('/api/ocr', async (req, res) => {
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'local';
    if (isAiRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many OCR requests. Please wait a moment or switch to Private Offline OCR.',
      });
      return;
    }

    const { imageBase64, mimeType, languageHint, targetLanguage, mode } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      languageHint?: string;
      targetLanguage?: string;
      mode?: 'text' | 'table' | 'translate';
    };

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      res.status(400).json({ error: 'Image data is required for OCR extraction.' });
      return;
    }

    const parsedImage = parseImagePayload(imageBase64, mimeType);
    if (!parsedImage) {
      res.status(413).json({
        error: 'Invalid or oversized image payload (maximum 12 MB binary image).',
      });
      return;
    }

    const resolvedMode = mode && ALLOWED_OCR_MODES.has(mode) ? mode : 'text';
    const safeLangHint =
      languageHint && SAFE_LANG_REGEX.test(languageHint) ? languageHint : 'auto';
    const safeTargetLang =
      targetLanguage && SAFE_LANG_REGEX.test(targetLanguage) ? targetLanguage : 'none';

    const ai = getGeminiClient();
    if (!ai) {
      res.status(501).json({
        code: 'MISSING_API_KEY',
        error:
          'AI Vision OCR requires a Gemini API key in AI Studio Settings > Secrets. For printed text, use Private Offline OCR.',
      });
      return;
    }

    const instructions = [
      'Perform ultra-accurate OCR on this scanned document or handwritten note image.',
      'Carefully transcribe both printed and handwritten text—including mixed Bengali (বাংলা) and English scripts, Roman/Bengali numbering, bullet points, scientific terms, arrows (->), equations, dates, currency amounts, and IDs.',
      'Preserve natural reading order, headings, paragraphs, and line breaks cleanly.',
      safeLangHint !== 'auto'
        ? `Prioritize script/language: ${safeLangHint}.`
        : 'Detect and transcribe all visible languages accurately (including mixed Bengali + English).',
      resolvedMode === 'table'
        ? 'If tables, receipts, or itemized lists exist, extract them into clean RFC-4180 CSV format in csvData (with a header row); if there is no table, set csvData to empty string.'
        : 'If clear tabular rows exist, also extract csvData; otherwise set csvData to empty string.',
      safeTargetLang !== 'none' && resolvedMode === 'translate'
        ? `Also provide a natural, accurate full translation of the extracted text into ${safeTargetLang} in translatedText.`
        : 'Set translatedText to empty string unless translation was requested.',
      'Suggest a concise 3-6 word document title, best folder category (Receipts, ID Cards, Contracts, or Notes), receiptTotal (only if receipt/invoice/bill, else empty string), and up to 6 key structured metadata fields.',
    ];

    const runOcrRequest = async () => {
      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: parsedImage.mimeType,
                  data: parsedImage.data,
                },
              },
              { text: instructions.join(' ') },
            ],
          },
          config: {
            maxOutputTokens: 8192,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                extractedText: {
                  type: Type.STRING,
                  description:
                    'Full transcribed text preserving formatting, Bengali/English characters, and line breaks.',
                },
                csvData: {
                  type: Type.STRING,
                  description:
                    'Valid CSV string if tables or itemized rows exist, else empty string.',
                },
                translatedText: {
                  type: Type.STRING,
                  description:
                    'Full translation into targetLanguage if requested, else empty string.',
                },
                suggestedTitle: {
                  type: Type.STRING,
                  description: 'Short descriptive file title (3-6 words).',
                },
                detectedCategory: {
                  type: Type.STRING,
                  description:
                    'Best matching folder: Receipts, ID Cards, Contracts, or Notes.',
                },
                receiptTotal: {
                  type: Type.STRING,
                  description:
                    'Total invoice/receipt currency amount if applicable, else empty string.',
                },
                keyFields: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      value: { type: Type.STRING },
                    },
                  },
                  description: 'Key structured fields extracted from the document.',
                },
              },
              required: [
                'extractedText',
                'csvData',
                'translatedText',
                'suggestedTitle',
                'detectedCategory',
                'receiptTotal',
                'keyFields',
              ],
            },
          },
        })
      );

      return parseGeminiJson<{
        extractedText?: string;
        csvData?: string;
        translatedText?: string;
        suggestedTitle?: string;
        detectedCategory?: string;
        receiptTotal?: string;
        keyFields?: Array<{ label: string; value: string }>;
      }>(response.text);
    };

    let parsed: Awaited<ReturnType<typeof runOcrRequest>>;
    try {
      parsed = await runOcrRequest();
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (!msg.includes('parse structured JSON') && !msg.includes('empty response')) {
        throw firstErr;
      }
      parsed = await runOcrRequest();
    }

    res.json({
      extractedText: parsed.extractedText || '',
      csvData: parsed.csvData || '',
      translatedText: parsed.translatedText || '',
      suggestedTitle: parsed.suggestedTitle || '',
      detectedCategory: parsed.detectedCategory || 'Notes',
      receiptTotal: parsed.receiptTotal || '',
      keyFields: Array.isArray(parsed.keyFields) ? parsed.keyFields : [],
    });
  } catch (err) {
    console.error('OCR error:', err);
    const { status, code, message } = classifyGeminiHttpError(err);
    res.status(status).json({ error: message, code });
  }
});

function buildStudyLanguageInstruction(language: string): string {
  if (language === 'Bengali') {
    return 'Write ALL summaries, organized notes, key terms, flashcards, MCQ questions, options, and explanations in clear natural Bengali (বাংলা), keeping essential scientific/technical English terms in parentheses where helpful.';
  }
  if (language === 'English') {
    return 'Write ALL study notes, summaries, flashcards, and MCQs in crisp academic English.';
  }
  if (language === 'Bilingual') {
    return 'Write clear English explanations paired with Bengali (বাংলা) clarifications for key points and terms so bilingual students revise effortlessly.';
  }
  return 'Match the primary language(s) of the source material naturally (e.g. Bengali/English mixed or pure English/Bengali as appropriate).';
}

function buildDifficultyDirective(
  difficulty: 'mixed' | 'easy' | 'medium' | 'hard'
): string {
  if (difficulty === 'easy') {
    return [
      'DIFFICULTY TIER — EASY (FOUNDATION RECALL SET):',
      '- Every question MUST have difficulty="easy" and questionType="recall".',
      '- Focus strictly on foundational definitions, direct term recognition, primary examples from the text, and straightforward one-step factual checks.',
      '- Keep stems crisp and unambiguous; avoid double negatives or multi-statement traps.',
      '- Distractors should be clearly distinct terms/concepts from the same subject so beginners build confidence.',
    ].join('\n');
  }
  if (difficulty === 'medium') {
    return [
      'DIFFICULTY TIER — MEDIUM (CONCEPTUAL & APPLICATION SET):',
      '- Every question MUST have difficulty="medium" and questionType="concept".',
      '- Focus on cause-and-effect, comparing two classes/concepts, functional mechanisms ("Why does X occur?", "How does A differ from B?"), and direct real-world/biological application.',
      '- Distractors MUST be plausible sibling concepts or partially reversed mechanisms from the document that test genuine comprehension rather than rote word matching.',
    ].join('\n');
  }
  if (difficulty === 'hard') {
    return [
      'DIFFICULTY TIER — HARD (COMPETITIVE EXAM / ANALYTICAL PRO SET):',
      '- Every question MUST have difficulty="hard".',
      '- Vary questionType across "assertion" (Statement I & Statement II / Assertion-Reason), "exception" ("Which of the following is NOT true / INCORRECT regarding...?"), and "scenario" (multi-attribute matching combinations like Class + Skeleton + Heart + Fertilization, or experimental/clinical deduction).',
      '- Require synthesizing 2+ facts or subtle distinctions from the document.',
      '- Engineer all 4 options to look highly plausible to a student with partial knowledge—avoid obvious giveaways, "All/None of the above" shortcuts, or trivial phrasing.',
      '- In explanation, concisely explain BOTH why the right option is valid and why the closest trap option is wrong.',
    ].join('\n');
  }
  return [
    'DIFFICULTY TIER — MIXED (BALANCED EXAM BLUEPRINT):',
    '- Distribute questions cleanly: ~30% difficulty="easy" (questionType="recall"), ~40% difficulty="medium" (questionType="concept"), and ~30% difficulty="hard" (questionType="assertion" | "exception" | "scenario").',
    '- Tag each question accurately with its real difficulty ("easy", "medium", or "hard") and questionType.',
    '- Ensure even Easy questions are meaningful and Hard questions genuinely demand multi-fact reasoning or exception analysis.',
  ].join('\n');
}

interface RawStudyMcq {
  question?: string;
  options?: string[];
  correctIndex?: number;
  explanation?: string;
  difficulty?: string;
  topic?: string;
  questionType?: string;
  hint?: string;
}

function normalizeStudyMcqs(
  rawList: RawStudyMcq[] | undefined,
  fallbackSubject: string,
  requestedDifficulty: 'mixed' | 'easy' | 'medium' | 'hard',
  existingStems: Set<string> = new Set()
) {
  const validStyles = new Set([
    'recall',
    'concept',
    'assertion',
    'exception',
    'scenario',
  ]);
  const results: Array<{
    id: string;
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
    difficulty: 'easy' | 'medium' | 'hard';
    topic: string;
    questionType: 'recall' | 'concept' | 'assertion' | 'exception' | 'scenario';
    hint: string;
  }> = [];

  for (let idx = 0; idx < (rawList?.length || 0); idx++) {
    const q = rawList![idx];
    if (!q || !q.question || !Array.isArray(q.options) || q.options.length < 2) {
      continue;
    }
    const cleanQ = q.question.trim();
    const stemKey = cleanQ.toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]/g, '').slice(0, 90);
    if (!stemKey || existingStems.has(stemKey)) continue;
    existingStems.add(stemKey);

    const opts = q.options.slice(0, 4).map((o) => String(o).trim());
    const safeCorrect =
      typeof q.correctIndex === 'number' &&
      q.correctIndex >= 0 &&
      q.correctIndex < opts.length
        ? q.correctIndex
        : 0;

    let diff: 'easy' | 'medium' | 'hard' =
      q.difficulty === 'easy' || q.difficulty === 'hard' || q.difficulty === 'medium'
        ? q.difficulty
        : requestedDifficulty === 'mixed'
        ? 'medium'
        : requestedDifficulty;
    if (requestedDifficulty !== 'mixed') {
      diff = requestedDifficulty;
    }

    const rawStyle = (q.questionType || '').toLowerCase();
    const defaultStyle =
      diff === 'easy' ? 'recall' : diff === 'hard' ? 'assertion' : 'concept';
    const questionType = (
      validStyles.has(rawStyle) ? rawStyle : defaultStyle
    ) as 'recall' | 'concept' | 'assertion' | 'exception' | 'scenario';

    const topicStr = (q.topic || fallbackSubject || 'General').trim();
    const cleanHint = (q.hint || '').trim() || `Think about the key rule of ${topicStr} in your notes.`;

    results.push({
      id: `mcq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${idx}`,
      question: cleanQ,
      options: opts,
      correctIndex: safeCorrect,
      explanation: (q.explanation || '').trim(),
      difficulty: diff,
      topic: topicStr,
      questionType,
      hint: cleanHint,
    });
  }

  return results;
}

app.post('/api/study-pack', async (req, res) => {
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'local';
    if (isAiRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before generating another study pack.',
      });
      return;
    }

    const {
      text,
      images,
      title,
      language = 'auto',
      questionCount = 10,
      difficulty = 'mixed',
    } = req.body as {
      text?: string;
      images?: Array<{ base64: string; mimeType?: string }>;
      title?: string;
      language?: 'auto' | 'English' | 'Bengali' | 'Bilingual';
      questionCount?: number;
      difficulty?: 'mixed' | 'easy' | 'medium' | 'hard';
    };

    const cleanText = typeof text === 'string' ? text.trim().slice(0, 38000) : '';
    const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];

    if (Array.isArray(images)) {
      for (const item of images.slice(0, 6)) {
        if (!item?.base64) continue;
        const parsed = parseImagePayload(item.base64, item.mimeType);
        if (parsed) {
          imageParts.push({
            inlineData: { mimeType: parsed.mimeType, data: parsed.data },
          });
        }
      }
    }

    if (!cleanText && imageParts.length === 0) {
      res.status(400).json({
        error: 'Provide extracted text, a PDF, or scanned page images to generate study notes & MCQs.',
      });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(501).json({
        code: 'MISSING_API_KEY',
        error: 'Gemini API key is not configured in AI Studio Settings > Secrets.',
      });
      return;
    }

    const totalRequested = Math.max(5, Math.min(100, Number(questionCount) || 10));
    const batchTarget = Math.min(totalRequested, 18);
    const safeDifficulty: 'mixed' | 'easy' | 'medium' | 'hard' =
      difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard'
        ? difficulty
        : 'mixed';
    const safeTitle =
      typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : 'Study Material';
    const langInstruction = buildStudyLanguageInstruction(language);
    const diffInstruction = buildDifficultyDirective(safeDifficulty);

    const promptText = [
      `Analyze the provided document ("${safeTitle}") — including any handwritten notes, diagrams, printed book pages, or extracted PDF text.`,
      langInstruction,
      diffInstruction,
      'Create an exam-ready Study & Revision Pack with:',
      '1. title & subject: concise study topic title and academic subject.',
      '2. overview: a crisp, well-written 2-4 sentence executive summary explaining the core topic.',
      '3. keyTakeaways: 4-6 punchy, high-yield bullet takeaways for rapid last-minute revision.',
      '4. organizedNotes: 3-6 logical structured sections. Each section has a clear heading, 3-6 concise bullet points (cleaned up and well-structured, NOT messy raw OCR), and an optional highlight/memory tip.',
      '5. keyTerms: 4-8 important terms/concepts with clear definitions.',
      '6. flashcards: 5-8 active-recall Q/A flashcards (short front prompt + crisp back answer).',
                      `7. mcqs: Exactly ${batchTarget} distinct, exam-grade multiple-choice questions strictly following the Difficulty Tier above and grounded in the source material. Each MCQ must have 4 options, accurate correctIndex (0-3), concise 1-2 sentence explanation, topic, difficulty, questionType, and a short 1-sentence conceptual hint (WITHOUT revealing the option letter or exact answer text).`,
      'Keep every field concise and crisp so the complete JSON payload fits cleanly without truncation.',
      cleanText ? `\n--- SOURCE TEXT ---\n${cleanText}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const runStudyPackRequest = async () => {
      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [...imageParts, { text: promptText }],
          },
          config: {
            maxOutputTokens: 16384,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                subject: { type: Type.STRING },
                language: { type: Type.STRING },
                overview: { type: Type.STRING },
                keyTakeaways: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                organizedNotes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      heading: { type: Type.STRING },
                      bullets: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      highlight: { type: Type.STRING },
                    },
                    required: ['heading', 'bullets'],
                  },
                },
                keyTerms: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      term: { type: Type.STRING },
                      definition: { type: Type.STRING },
                    },
                    required: ['term', 'definition'],
                  },
                },
                flashcards: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      front: { type: Type.STRING },
                      back: { type: Type.STRING },
                    },
                    required: ['front', 'back'],
                  },
                },
                mcqs: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      question: { type: Type.STRING },
                      options: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      correctIndex: { type: Type.INTEGER },
                      explanation: { type: Type.STRING },
                      difficulty: { type: Type.STRING },
                      topic: { type: Type.STRING },
                      questionType: { type: Type.STRING },
                      hint: { type: Type.STRING },
                    },
                    required: [
                      'question',
                      'options',
                      'correctIndex',
                      'explanation',
                      'difficulty',
                      'topic',
                      'questionType',
                      'hint',
                    ],
                  },
                },
              },
              required: [
                'title',
                'subject',
                'overview',
                'keyTakeaways',
                'organizedNotes',
                'keyTerms',
                'flashcards',
                'mcqs',
              ],
            },
          },
        })
      );

      return parseGeminiJson<{
        title?: string;
        subject?: string;
        language?: string;
        overview?: string;
        keyTakeaways?: string[];
        organizedNotes?: Array<{ heading: string; bullets: string[]; highlight?: string }>;
        keyTerms?: Array<{ term: string; definition: string }>;
        flashcards?: Array<{ front: string; back: string }>;
        mcqs?: RawStudyMcq[];
      }>(response.text);
    };

    let parsed: Awaited<ReturnType<typeof runStudyPackRequest>>;
    try {
      parsed = await runStudyPackRequest();
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (!msg.includes('parse structured JSON') && !msg.includes('empty response')) {
        throw firstErr;
      }
      parsed = await runStudyPackRequest();
    }

    const normalizedMcqs = normalizeStudyMcqs(
      parsed.mcqs,
      parsed.subject || 'General',
      safeDifficulty
    );

    res.json({
      title: parsed.title || safeTitle,
      subject: parsed.subject || 'Study Notes',
      language: parsed.language || language,
      overview: parsed.overview || '',
      keyTakeaways: Array.isArray(parsed.keyTakeaways) ? parsed.keyTakeaways : [],
      organizedNotes: Array.isArray(parsed.organizedNotes) ? parsed.organizedNotes : [],
      keyTerms: Array.isArray(parsed.keyTerms) ? parsed.keyTerms : [],
      flashcards: Array.isArray(parsed.flashcards) ? parsed.flashcards : [],
      mcqs: normalizedMcqs,
      activeDifficulty: safeDifficulty,
      generatedAt: Date.now(),
    });
  } catch (err) {
    console.error('Study pack error:', err);
    const { status, code, message } = classifyGeminiHttpError(err);
    res.status(status).json({ error: message, code });
  }
});

app.post('/api/study-pack/more-mcqs', async (req, res) => {
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'local';
    if (isAiRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Rate limit temporarily reached. Please wait a few seconds before loading the next MCQ batch.',
      });
      return;
    }

    const {
      text,
      images,
      title,
      subject,
      language = 'auto',
      batchSize = 15,
      difficulty = 'mixed',
      existingQuestions = [],
    } = req.body as {
      text?: string;
      images?: Array<{ base64: string; mimeType?: string }>;
      title?: string;
      subject?: string;
      language?: 'auto' | 'English' | 'Bengali' | 'Bilingual';
      batchSize?: number;
      difficulty?: 'mixed' | 'easy' | 'medium' | 'hard';
      existingQuestions?: string[];
    };

    const cleanText = typeof text === 'string' ? text.trim().slice(0, 38000) : '';
    const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];

    if (Array.isArray(images)) {
      for (const item of images.slice(0, 6)) {
        if (!item?.base64) continue;
        const parsed = parseImagePayload(item.base64, item.mimeType);
        if (parsed) {
          imageParts.push({
            inlineData: { mimeType: parsed.mimeType, data: parsed.data },
          });
        }
      }
    }

    if (!cleanText && imageParts.length === 0) {
      res.status(400).json({
        error: 'Source document text or page images are required to generate additional MCQs.',
      });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(501).json({
        code: 'MISSING_API_KEY',
        error: 'Gemini API key is not configured in AI Studio Settings > Secrets.',
      });
      return;
    }

    const targetCount = Math.max(4, Math.min(20, Number(batchSize) || 15));
    const safeDifficulty: 'mixed' | 'easy' | 'medium' | 'hard' =
      difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard'
        ? difficulty
        : 'mixed';
    const safeTitle =
      typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : 'Study Material';
    const existingList = Array.isArray(existingQuestions)
      ? existingQuestions
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .slice(-80)
      : [];

    const existingStems = new Set(
      existingList.map((q) =>
        q.toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]/g, '').slice(0, 90)
      )
    );

    const promptLines = [
      `Generate a FRESH batch of exactly ${targetCount} unique multiple-choice questions for "${safeTitle}" (${subject || 'Study Material'}).`,
      buildStudyLanguageInstruction(language),
      buildDifficultyDirective(safeDifficulty),
      'CRITICAL ANTI-DUPLICATION & DEPTH RULES:',
      '- Explore new subtopics, cross-concept comparisons, edge cases, examples, numerical details, and deeper analytical angles from the source material.',
      '- Do NOT repeat or lightly reword any of the already-created questions listed below.',
                      '- Keep each question, option, hint, and explanation crisp and concise so the JSON payload finishes cleanly.',
      existingList.length > 0
        ? `\n--- DO NOT REPEAT THESE EXISTING QUESTIONS ---\n${existingList
            .map((q, i) => `${i + 1}. ${q.slice(0, 140)}`)
            .join('\n')}`
        : '',
      cleanText ? `\n--- SOURCE TEXT ---\n${cleanText}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const runBatchRequest = async () => {
      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [...imageParts, { text: promptLines }],
          },
          config: {
            maxOutputTokens: 16384,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                mcqs: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      question: { type: Type.STRING },
                      options: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      correctIndex: { type: Type.INTEGER },
                      explanation: { type: Type.STRING },
                      difficulty: { type: Type.STRING },
                      topic: { type: Type.STRING },
                      questionType: { type: Type.STRING },
                      hint: { type: Type.STRING },
                    },
                    required: [
                      'question',
                      'options',
                      'correctIndex',
                      'explanation',
                      'difficulty',
                      'topic',
                      'questionType',
                      'hint',
                    ],
                  },
                },
              },
              required: ['mcqs'],
            },
          },
        })
      );

      return parseGeminiJson<{ mcqs?: RawStudyMcq[] }>(response.text);
    };

    let parsed: { mcqs?: RawStudyMcq[] };
    try {
      parsed = await runBatchRequest();
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (!msg.includes('parse structured JSON') && !msg.includes('empty response')) {
        throw firstErr;
      }
      parsed = await runBatchRequest();
    }

    const mcqs = normalizeStudyMcqs(
      parsed.mcqs,
      subject || safeTitle,
      safeDifficulty,
      existingStems
    );

    res.json({ mcqs });
  } catch (err) {
    console.error('More MCQs batch error:', err);
    const { status, code, message } = classifyGeminiHttpError(err);
    res.status(status).json({ error: message, code });
  }
});

app.post('/api/study-pack/explain-mcq', async (req, res) => {
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'local';
    if (isAiRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Rate limit reached. Please wait a few seconds before asking the AI Tutor.',
      });
      return;
    }

    const {
      question,
      options,
      correctIndex,
      chosenIndex,
      explanation,
      followUpPrompt,
      studyContext,
      language = 'auto',
    } = req.body as {
      question?: string;
      options?: string[];
      correctIndex?: number;
      chosenIndex?: number;
      explanation?: string;
      followUpPrompt?: string;
      studyContext?: string;
      language?: string;
    };

    if (!question || !Array.isArray(options) || options.length < 2) {
      res.status(400).json({ error: 'Question and options are required.' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(501).json({
        code: 'MISSING_API_KEY',
        error: 'Gemini API key is not configured in AI Studio Settings > Secrets.',
      });
      return;
    }

    const correctOpt = options[correctIndex ?? 0] || options[0];
    const chosenOpt =
      typeof chosenIndex === 'number' && chosenIndex >= 0 && chosenIndex < options.length
        ? options[chosenIndex]
        : null;

    const prompt = [
      'You are an inspiring, ultra-clear human tutor helping a student master an exam question.',
      buildStudyLanguageInstruction(language),
      `Question: ${question}`,
      'Options:',
      ...options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`),
      `Correct Answer: ${String.fromCharCode(65 + (correctIndex ?? 0))}. ${correctOpt}`,
      chosenOpt ? `Student selected: ${chosenOpt}` : '',
      explanation ? `Base explanation: ${explanation}` : '',
      studyContext ? `\nRelevant study notes:\n${studyContext.slice(0, 5000)}` : '',
      followUpPrompt?.trim()
        ? `\nStudent's specific question: "${followUpPrompt.trim().slice(0, 400)}"\nAnswer this directly first, then give a quick memory hook.`
        : '\nProvide a crisp 3-part breakdown:\n1) Core Concept (why the right option is definitely true)\n2) Trap Alert (why the other/chosen option is wrong)\n3) 1-line Memory Trick to never miss this in the exam.',
      'Keep it warm, sharp, readable in ~120-180 words without fluff.',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await callGeminiWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          maxOutputTokens: 1024,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      })
    );

    const tutorReply = (response.text || '').trim();
    if (!tutorReply) {
      throw new Error('AI Tutor returned an empty response.');
    }

    res.json({ tutorReply });
  } catch (err) {
    console.error('Explain MCQ error:', err);
    const { status, code, message } = classifyGeminiHttpError(err);
    res.status(status).json({ error: message, code });
  }
});

app.post('/api/study-pack/cheat-sheet', async (req, res) => {
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'local';
    if (isAiRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Rate limit reached. Please wait a moment before creating a cheat sheet.',
      });
      return;
    }

    const {
      text,
      images,
      title,
      subject,
      language = 'auto',
    } = req.body as {
      text?: string;
      images?: Array<{ base64: string; mimeType?: string }>;
      title?: string;
      subject?: string;
      language?: string;
    };

    const cleanText = typeof text === 'string' ? text.trim().slice(0, 32000) : '';
    const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
    if (Array.isArray(images)) {
      for (const item of images.slice(0, 5)) {
        if (!item?.base64) continue;
        const parsed = parseImagePayload(item.base64, item.mimeType);
        if (parsed) {
          imageParts.push({
            inlineData: { mimeType: parsed.mimeType, data: parsed.data },
          });
        }
      }
    }

    if (!cleanText && imageParts.length === 0) {
      res.status(400).json({ error: 'Study text or images are required to build a cheat sheet.' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(501).json({
        code: 'MISSING_API_KEY',
        error: 'Gemini API key is not configured in AI Studio Settings > Secrets.',
      });
      return;
    }

    const safeTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : 'Study Material';
    const prompt = [
      `Create a high-yield 1-Page Exam Cheat Sheet for "${safeTitle}" (${subject || 'Study'}).`,
      buildStudyLanguageInstruction(language),
      'Include:',
      '1. mnemonics: 3-5 catchy, memorable mnemonics / acronyms / Bengali+English rhymes (ছন্দ) that help memorize tough facts, lists, or sequences from this material.',
      '2. comparisonTable: If the material compares 2 or more concepts/classes/types/processes, extract a clean side-by-side comparison table (columns + 4-7 concise rows). Otherwise summarize the core properties across subtopics.',
      '3. commonTraps: 4-5 common exam mistakes or confusions examiners use to trick students on this topic.',
      cleanText ? `\n--- SOURCE NOTES ---\n${cleanText}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await callGeminiWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts: [...imageParts, { text: prompt }] },
        config: {
          maxOutputTokens: 8192,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              mnemonics: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    trick: { type: Type.STRING },
                    meaning: { type: Type.STRING },
                  },
                  required: ['title', 'trick', 'meaning'],
                },
              },
              comparisonTable: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  columns: { type: Type.ARRAY, items: { type: Type.STRING } },
                  rows: {
                    type: Type.ARRAY,
                    items: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                },
                required: ['title', 'columns', 'rows'],
              },
              commonTraps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['mnemonics', 'commonTraps'],
          },
        },
      })
    );

    const parsed = parseGeminiJson<{
      mnemonics?: Array<{ title: string; trick: string; meaning: string }>;
      comparisonTable?: { title: string; columns: string[]; rows: string[][] };
      commonTraps?: string[];
    }>(response.text);

    res.json({
      mnemonics: Array.isArray(parsed.mnemonics) ? parsed.mnemonics : [],
      comparisonTable:
        parsed.comparisonTable &&
        Array.isArray(parsed.comparisonTable.columns) &&
        parsed.comparisonTable.columns.length > 0 &&
        Array.isArray(parsed.comparisonTable.rows) &&
        parsed.comparisonTable.rows.length > 0
          ? parsed.comparisonTable
          : undefined,
      commonTraps: Array.isArray(parsed.commonTraps) ? parsed.commonTraps : [],
      generatedAt: Date.now(),
    });
  } catch (err) {
    console.error('Cheat sheet error:', err);
    const { status, code, message } = classifyGeminiHttpError(err);
    res.status(status).json({ error: message, code });
  }
});

// Guarantee all unmatched or errored /api/* requests return JSON (never HTML)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
});

app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    const rawStatus =
      typeof err === 'object' && err !== null && 'status' in err
        ? Number((err as { status?: number }).status) || 400
        : 400;
    const safeStatus = rawStatus === 403 || rawStatus >= 502 ? 500 : rawStatus;
    const message =
      err instanceof Error ? err.message : 'Invalid API request payload.';
    res.status(safeStatus).json({ error: message, code: 'BAD_REQUEST' });
  }
);

async function startServer() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: disableHmr ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ScanDesk server listening on http://localhost:${PORT}`);
  });
}

startServer();
