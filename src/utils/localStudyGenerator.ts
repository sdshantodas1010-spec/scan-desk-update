import { StudyMcqQuestion, StudyPack } from '../types/scanner';

function cleanLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function splitMeaningfulSentences(raw: string): string[] {
  const cleaned = raw
    .replace(/---\s*Page\s*\d+\s*---/gi, '\n')
    .replace(/\r/g, '\n');

  const rawChunks = cleaned
    .split(/\n+|(?<=[.!?।])\s+/)
    .map(cleanLine)
    .filter((s) => {
      const alphaCount = s.replace(/[^a-zA-Z0-9\u0980-\u09FF]/g, '').length;
      return alphaCount >= 14 && s.length <= 280;
    });

  // Deduplicate near-identical lines
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of rawChunks) {
    const key = item.toLowerCase().slice(0, 60);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique;
}

interface ExtractedPair {
  term: string;
  definition: string;
  sourceSentence: string;
}

function extractKeyPairs(sentences: string[]): ExtractedPair[] {
  const pairs: ExtractedPair[] = [];
  const seenTerms = new Set<string>();

  for (const s of sentences) {
    // Pattern 1: "Term: definition" or "Term - definition" or "Term -> definition"
    const sepMatch = s.match(/^([^:->—–]{2,48}?)\s*(?::|->|—|–|-\s+)\s*(.{8,200})$/);
    if (sepMatch) {
      const term = cleanLine(sepMatch[1]);
      const def = cleanLine(sepMatch[2]);
      if (
        term.length >= 2 &&
        term.length <= 48 &&
        def.length >= 8 &&
        !seenTerms.has(term.toLowerCase())
      ) {
        seenTerms.add(term.toLowerCase());
        pairs.push({ term, definition: def, sourceSentence: s });
        continue;
      }
    }

    // Pattern 2: "X is/are/refers to/means Y"
    const defMatch = s.match(
      /^([A-Z\u0980-\u09FF][A-Za-z0-9\u0980-\u09FF\s\-()]{2,42}?)\s+(?:is|are|refers to|means|represents|হলো|বলে)\s+(.{10,180})$/
    );
    if (defMatch) {
      const term = cleanLine(defMatch[1]);
      const def = cleanLine(defMatch[2]);
      if (!seenTerms.has(term.toLowerCase())) {
        seenTerms.add(term.toLowerCase());
        pairs.push({ term, definition: def, sourceSentence: s });
      }
    }
  }

  return pairs;
}

function extractFactTargets(sentences: string[]): Array<{
  sentence: string;
  answer: string;
  questionStem: string;
}> {
  const targets: Array<{ sentence: string; answer: string; questionStem: string }> = [];
  for (const s of sentences) {
    // Match currency, percentages, dates, numbers, or capitalized key phrases inside sentence
    const numMatch = s.match(
      /(\$[0-9,.]+|\d+(?:\.\d+)?%|\b\d{4}\b|\b\d+(?:\.\d+)?\s*(?:days?|hours?|months?|years?|mg|kg|km|ml|pages?|items?)\b)/i
    );
    if (numMatch && numMatch[1]) {
      const ans = cleanLine(numMatch[1]);
      const stem = s.replace(numMatch[1], '______');
      if (stem !== s && stem.length >= 20) {
        targets.push({ sentence: s, answer: ans, questionStem: stem });
        continue;
      }
    }

    const capMatch = s.match(/\b([A-Z][a-zA-Z]{3,}(?:\s+[A-Z][a-zA-Z]{2,}){0,2})\b/);
    if (capMatch && capMatch[1]) {
      const ans = capMatch[1];
      // Avoid replacing very first word unless there's another candidate
      const idx = s.indexOf(ans);
      if (idx > 6) {
        const stem = `${s.slice(0, idx)}______${s.slice(idx + ans.length)}`;
        targets.push({ sentence: s, answer: ans, questionStem: stem });
      }
    }
  }
  return targets;
}

function rotateOptions(correct: string, pool: string[], seed: number): {
  options: string[];
  correctIndex: number;
} {
  const distractors = pool
    .filter((p) => p.toLowerCase() !== correct.toLowerCase())
    .slice(0, 3);

  while (distractors.length < 3) {
    const fallbackNum = Number(correct.replace(/[^0-9.]/g, ''));
    if (!Number.isNaN(fallbackNum) && fallbackNum > 0) {
      const factor = [1.25, 0.75, 1.5][distractors.length] || 2;
      const alt = correct.replace(
        String(fallbackNum),
        String(Math.max(1, Math.round(fallbackNum * factor)))
      );
      if (alt !== correct && !distractors.includes(alt)) {
        distractors.push(alt);
        continue;
      }
    }
    const defaults = [
      'None of the stated specifications',
      'Only applicable to external parties',
      'Excluded from the primary clause',
    ];
    const next = defaults[distractors.length] || `Option ${distractors.length + 2}`;
    if (!distractors.includes(next)) distractors.push(next);
  }

  const combined = [correct, ...distractors.slice(0, 3)];
  const shift = seed % 4;
  const options = combined.map((_, idx) => combined[(idx - shift + 4) % 4]);
  const correctIndex = options.indexOf(correct);
  return { options, correctIndex };
}

export function hasEnoughTextForLocalStudy(rawText: string): boolean {
  const meaningful = rawText.replace(/[^a-zA-Z0-9\u0980-\u09FF]/g, '');
  return meaningful.length >= 60;
}

export function buildLocalStudyPack(
  title: string,
  rawText: string,
  requestedCount = 10,
  difficulty: 'mixed' | 'easy' | 'medium' | 'hard' = 'mixed'
): StudyPack {
  const cappedCount = Math.max(5, Math.min(100, requestedCount));
  const sentences = splitMeaningfulSentences(rawText);
  const pairs = extractKeyPairs(sentences);
  const factTargets = extractFactTargets(sentences);

  const overview =
    sentences.slice(0, 3).join(' ') ||
    `Structured revision notes compiled locally from "${title}".`;

  const keyTakeaways = (
    sentences.length >= 4
      ? sentences.slice(0, 5)
      : sentences.length > 0
      ? sentences
      : [overview]
  ).map((s) => (s.length > 150 ? `${s.slice(0, 147)}...` : s));

  // Chunk sentences into 2-4 clean revision sections
  const chunkSize = Math.max(2, Math.ceil(sentences.length / 3));
  const organizedNotes: StudyPack['organizedNotes'] = [];
  for (let i = 0; i < sentences.length && organizedNotes.length < 4; i += chunkSize) {
    const slice = sentences.slice(i, i + chunkSize);
    if (slice.length === 0) break;
    const firstPair = pairs.find((p) => slice.includes(p.sourceSentence));
    organizedNotes.push({
      heading: firstPair
        ? `${firstPair.term} & Key Details`
        : `Section ${organizedNotes.length + 1}: Core Concepts`,
      bullets: slice.slice(0, 5),
      highlight:
        slice.length > 1
          ? `Review carefully: ${slice[0].slice(0, 95)}${slice[0].length > 95 ? '...' : ''}`
          : undefined,
    });
  }

  const keyTerms = pairs.slice(0, 8).map((p) => ({
    term: p.term,
    definition: p.definition,
  }));

  const flashcards =
    keyTerms.length >= 3
      ? keyTerms.slice(0, 6).map((kt) => ({
          front: `What does "${kt.term}" refer to in this document?`,
          back: kt.definition,
        }))
      : sentences.slice(0, 5).map((s, idx) => ({
          front: `Key Point #${idx + 1} (${title})`,
          back: s,
        }));

  // Build MCQs from extracted definition pairs and factual blanks
  const mcqs: StudyMcqQuestion[] = [];
  const defPool = pairs.map((p) => p.definition);
  const answerPool = factTargets.map((f) => f.answer);

  pairs.forEach((p, idx) => {
    if (mcqs.length >= cappedCount) return;
    const { options, correctIndex } = rotateOptions(p.definition, defPool, idx + 1);
    const diff: 'easy' | 'medium' | 'hard' =
      difficulty === 'mixed' ? (idx % 3 === 0 ? 'easy' : idx % 3 === 1 ? 'medium' : 'hard') : difficulty;
    mcqs.push({
      id: `local-mcq-pair-${Date.now()}-${idx}`,
      question: `According to the material, what best describes "${p.term}"?`,
      options,
      correctIndex,
      explanation: `Source note: "${p.sourceSentence}"`,
      difficulty: diff,
      topic: p.term,
      questionType: diff === 'easy' ? 'recall' : diff === 'hard' ? 'exception' : 'concept',
      hint: `Focus on how "${p.term}" is defined in your notes (${p.definition.slice(0, 28)}...).`,
    });
  });

  factTargets.forEach((ft, idx) => {
    if (mcqs.length >= cappedCount) return;
    if (mcqs.some((m) => m.explanation.includes(ft.sentence))) return;
    const { options, correctIndex } = rotateOptions(ft.answer, answerPool, idx + 2);
    const diff: 'easy' | 'medium' | 'hard' = difficulty === 'mixed' ? 'medium' : difficulty;
    mcqs.push({
      id: `local-mcq-fact-${Date.now()}-${idx}`,
      question: `Fill in the blank from "${title}": ${ft.questionStem}`,
      options,
      correctIndex,
      explanation: `Complete statement: "${ft.sentence}"`,
      difficulty: diff,
      topic: title,
      questionType: diff === 'hard' ? 'scenario' : 'concept',
      hint: `Check the exact value or key phrase stated around "${ft.questionStem.slice(0, 32)}...".`,
    });
  });

  if (mcqs.length < Math.min(cappedCount, sentences.length) && sentences.length >= 2) {
    sentences.forEach((s, idx) => {
      if (mcqs.length >= cappedCount) return;
      if (mcqs.some((m) => m.explanation.includes(s))) return;
      const { options, correctIndex } = rotateOptions(
        s,
        sentences.filter((other) => other !== s),
        idx
      );
      const diff: 'easy' | 'medium' | 'hard' = difficulty === 'mixed' ? 'easy' : difficulty;
      mcqs.push({
        id: `local-mcq-comp-${Date.now()}-${idx}`,
        question: `Which of the following statements is directly supported by "${title}"?`,
        options,
        correctIndex,
        explanation: `Directly stated in the source text: "${s}"`,
        difficulty: diff,
        topic: 'Document Comprehension',
        questionType: 'recall',
        hint: `Look for the statement that matches the exact wording of your notes.`,
      });
    });
  }

  return {
    title,
    subject: 'Offline Study Revision',
    language: /[\u0980-\u09FF]/.test(rawText) ? 'Bengali / Bilingual' : 'English',
    overview,
    keyTakeaways,
    organizedNotes,
    keyTerms,
    flashcards,
    mcqs,
    activeDifficulty: difficulty,
    difficultySets: { [difficulty]: mcqs },
    generatedAt: Date.now(),
  };
}
