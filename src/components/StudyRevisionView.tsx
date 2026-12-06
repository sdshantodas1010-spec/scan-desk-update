import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  Flag,
  GraduationCap,
  HelpCircle,
  Layers,
  Lightbulb,
  ListChecks,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Shuffle,
  Sparkles,
  Square,
  StopCircle,
  Table2,
  Upload,
  Volume2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  ScanDocument,
  StudyCheatSheet,
  StudyDifficulty,
  StudyFlashcard,
  StudyMcqQuestion,
  StudyPack,
  StudyQuestionStyle,
} from '../types/scanner';
import { ApiRequestError, postApiJson } from '../utils/apiClient';
import {
  buildLocalStudyPack,
  hasEnoughTextForLocalStudy,
} from '../utils/localStudyGenerator';
import { runOfflineWasmOcr } from '../utils/offlineOcr';
import {
  downloadWordDocument,
  extractPdfTextOffline,
  renderPdfToImages,
} from '../utils/pdfEngine';

export type PreloadedStudySource =
  | { kind: 'doc'; docId: string; key: number }
  | { kind: 'pdfBytes'; name: string; bytes: ArrayBuffer; sizeBytes: number; key: number }
  | { kind: 'images'; name: string; files: File[]; key: number };

interface StudyRevisionViewProps {
  documents: ScanDocument[];
  preloadedSource?: PreloadedStudySource | null;
  onUpdateDocument: (doc: ScanDocument) => void;
  onSaveNotesAsDocument?: (title: string, markdown: string) => void;
}

type StudyTab = 'overview' | 'notes' | 'cheatsheet' | 'quiz';
type QuizSubMode = 'mcq' | 'flashcards';
type QuizCheckingMode = 'instant' | 'exam';
type QuizLayoutMode = 'focus' | 'paper';
type QuestionFilter = 'all' | 'easy' | 'medium' | 'hard' | 'flagged';
type FlashcardRating = 'again' | 'good' | 'mastered';

const MCQ_COUNT_PRESETS = [5, 10, 15, 25, 40, 50, 75, 100];
const PAGE_SIZE = 20;
const BATCH_CHUNK_SIZE = 18;

const DIFFICULTY_META: Record<
  StudyDifficulty,
  {
    label: string;
    shortLabel: string;
    subtitle: string;
    activeBorder: string;
  }
> = {
  mixed: {
    label: 'Mixed Blueprint',
    shortLabel: 'Mixed Set',
    subtitle: 'Balanced 30% Recall · 40% Conceptual · 30% Competitive Analytical',
    activeBorder: 'border-teal-600 dark:border-teal-500',
  },
  easy: {
    label: 'Easy Foundation Set',
    shortLabel: 'Easy Set',
    subtitle: 'Direct definitions, terminology checks, and primary examples',
    activeBorder: 'border-emerald-600 dark:border-emerald-500',
  },
  medium: {
    label: 'Medium Conceptual Set',
    shortLabel: 'Medium Set',
    subtitle: 'Compare-and-contrast, mechanisms, and applied reasoning',
    activeBorder: 'border-sky-600 dark:border-sky-500',
  },
  hard: {
    label: 'Hard Analytical Pro Set',
    shortLabel: 'Hard Pro Set',
    subtitle: 'Assertion-Reason, Exception checks ("NOT true"), & exam traps',
    activeBorder: 'border-rose-600 dark:border-rose-500',
  },
};

const QUESTION_STYLE_LABELS: Record<StudyQuestionStyle, string> = {
  recall: 'Recall',
  concept: 'Concept',
  assertion: 'Assertion-Reason',
  exception: 'Exception',
  scenario: 'Scenario',
};

function clampMcqCount(n: number): number {
  if (!Number.isFinite(n)) return 15;
  return Math.max(5, Math.min(100, Math.round(n)));
}

function stemKeyOf(questionText: string): string {
  return questionText
    .toLowerCase()
    .replace(/[^a-z0-9\u0980-\u09FF]/g, '')
    .slice(0, 90);
}

function getNormalizedDifficultySets(
  pack: StudyPack
): Partial<Record<StudyDifficulty, StudyMcqQuestion[]>> {
  const baseSets: Partial<Record<StudyDifficulty, StudyMcqQuestion[]>> = pack.difficultySets
    ? { ...pack.difficultySets }
    : {};
  const fallbackTier: StudyDifficulty = pack.activeDifficulty || 'mixed';
  if ((!baseSets[fallbackTier] || baseSets[fallbackTier]!.length === 0) && pack.mcqs.length > 0) {
    baseSets[fallbackTier] = pack.mcqs;
  }
  return baseSets;
}

function synthesizeContextFromPack(pack: StudyPack): string {
  const parts: string[] = [
    `Title: ${pack.title}`,
    `Subject: ${pack.subject}`,
    `Overview: ${pack.overview}`,
  ];
  if (pack.keyTakeaways.length > 0) {
    parts.push('Key Takeaways:\n' + pack.keyTakeaways.map((t) => `- ${t}`).join('\n'));
  }
  if (pack.organizedNotes.length > 0) {
    parts.push(
      'Study Notes:\n' +
        pack.organizedNotes
          .map(
            (s) =>
              `## ${s.heading}\n${s.bullets.map((b) => `- ${b}`).join('\n')}${
                s.highlight ? `\nNote: ${s.highlight}` : ''
              }`
          )
          .join('\n\n')
    );
  }
  if (pack.keyTerms.length > 0) {
    parts.push(
      'Key Terms:\n' +
        pack.keyTerms.map((k) => `- ${k.term}: ${k.definition}`).join('\n')
    );
  }
  return parts.join('\n\n');
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function computeEliminatedOptions(q: StudyMcqQuestion): number[] {
  const wrongIndices = q.options
    .map((_, idx) => idx)
    .filter((idx) => idx !== q.correctIndex);
  if (wrongIndices.length <= 1) return [];
  // Deterministically pick 2 wrong indices based on question id hash
  const seed = q.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const first = wrongIndices[seed % wrongIndices.length];
  const rest = wrongIndices.filter((i) => i !== first);
  const second = rest[(seed + 1) % rest.length];
  return [first, second].filter((v) => v !== undefined);
}

async function toCompactJpegDataUrl(src: string, maxDim = 1200): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || 800;
        const h = img.naturalHeight || 1000;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const outW = Math.max(64, Math.round(w * scale));
        const outH = Math.max(64, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(img, 0, 0, outW, outH);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('Failed to load page image'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function studyPackToMarkdown(pack: StudyPack, activeMcqs?: StudyMcqQuestion[]): string {
  const mcqsToInclude = activeMcqs || pack.mcqs;
  const parts: string[] = [
    `# ${pack.title}`,
    `Subject: ${pack.subject}${pack.language ? ` · Language: ${pack.language}` : ''}`,
    '',
    '## Overview',
    pack.overview,
    '',
    '## Key Takeaways',
    ...pack.keyTakeaways.map((t, i) => `${i + 1}. ${t}`),
    '',
    '## Organized Study Notes',
  ];

  for (const sec of pack.organizedNotes) {
    parts.push(`### ${sec.heading}`);
    for (const b of sec.bullets) {
      parts.push(`- ${b}`);
    }
    if (sec.highlight) {
      parts.push(`> Tip: ${sec.highlight}`);
    }
    parts.push('');
  }

  if (pack.keyTerms.length > 0) {
    parts.push('## Key Terms & Definitions');
    for (const kt of pack.keyTerms) {
      parts.push(`- **${kt.term}**: ${kt.definition}`);
    }
    parts.push('');
  }

  if (pack.cheatSheet) {
    parts.push('## Exam Cheat Sheet & Mnemonics');
    for (const m of pack.cheatSheet.mnemonics) {
      parts.push(`- **${m.title}**: ${m.trick} — ${m.meaning}`);
    }
    if (pack.cheatSheet.commonTraps.length > 0) {
      parts.push('### Common Exam Traps');
      pack.cheatSheet.commonTraps.forEach((trap, i) => parts.push(`${i + 1}. ${trap}`));
    }
    parts.push('');
  }

  if (mcqsToInclude.length > 0) {
    parts.push(`## Revision MCQ Practice (${mcqsToInclude.length} Questions)`);
    mcqsToInclude.forEach((q, idx) => {
      parts.push(`${idx + 1}. [${q.difficulty.toUpperCase()} · ${q.topic}] ${q.question}`);
      q.options.forEach((opt, oi) => {
        const letter = String.fromCharCode(65 + oi);
        parts.push(`   ${letter}. ${opt}`);
      });
      const ansLetter = String.fromCharCode(65 + q.correctIndex);
      parts.push(`   Answer: ${ansLetter} — ${q.explanation}`);
      parts.push('');
    });
  }

  return parts.join('\n');
}

function examPaperToMarkdown(
  pack: StudyPack,
  mcqs: StudyMcqQuestion[],
  tier: StudyDifficulty
): string {
  const tierInfo = DIFFICULTY_META[tier];
  const parts: string[] = [
    `# ${pack.title} — Practice Exam Paper`,
    `Subject: ${pack.subject} · Set: ${tierInfo.label} · Total Questions: ${mcqs.length}`,
    '',
    '## Section A: Multiple Choice Questions',
    '',
  ];

  mcqs.forEach((q, idx) => {
    const styleLabel = q.questionType ? QUESTION_STYLE_LABELS[q.questionType] : q.difficulty;
    parts.push(`${idx + 1}. (${styleLabel} · ${q.topic}) ${q.question}`);
    q.options.forEach((opt, oi) => {
      const letter = String.fromCharCode(65 + oi);
      parts.push(`   ${letter}. ${opt}`);
    });
    parts.push('');
  });

  parts.push('---');
  parts.push('## Section B: Answer Key & Explanations');
  parts.push('');

  mcqs.forEach((q, idx) => {
    const ansLetter = String.fromCharCode(65 + q.correctIndex);
    parts.push(
      `${idx + 1}. **${ansLetter}** (${q.difficulty.toUpperCase()}) — ${q.explanation}`
    );
  });

  return parts.join('\n');
}

function cheatSheetToMarkdown(pack: StudyPack, sheet: StudyCheatSheet): string {
  const parts: string[] = [
    `# ${pack.title} — Exam Cheat Sheet & Mnemonics`,
    `Subject: ${pack.subject}`,
    '',
    '## Memory Mnemonics & Tricks',
    ...sheet.mnemonics.map((m, i) => `${i + 1}. **${m.title}**: \`${m.trick}\` — ${m.meaning}`),
    '',
  ];
  if (sheet.comparisonTable) {
    parts.push(`## ${sheet.comparisonTable.title}`);
    parts.push(`| ${sheet.comparisonTable.columns.join(' | ')} |`);
    parts.push(`| ${sheet.comparisonTable.columns.map(() => '---').join(' | ')} |`);
    for (const row of sheet.comparisonTable.rows) {
      parts.push(`| ${row.join(' | ')} |`);
    }
    parts.push('');
  }
  if (sheet.commonTraps.length > 0) {
    parts.push('## Common Exam Traps to Avoid');
    sheet.commonTraps.forEach((trap, i) => parts.push(`${i + 1}. ${trap}`));
  }
  return parts.join('\n');
}

export const StudyRevisionView: React.FC<StudyRevisionViewProps> = ({
  documents,
  preloadedSource,
  onUpdateDocument,
  onSaveNotesAsDocument,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const generationRunRef = useRef<number>(0);

  const [selectedDocId, setSelectedDocId] = useState<string | null>(
    documents[0]?.id || null
  );
  const [sourceTitle, setSourceTitle] = useState<string>(
    documents[0]?.title || 'Study Material'
  );
  const [sourceKindLabel, setSourceKindLabel] = useState<string>(
    documents[0] ? `${documents[0].pages.length} scanned page(s)` : 'No file selected'
  );
  const [sourceText, setSourceText] = useState<string>(() =>
    documents[0]
      ? documents[0].pages
          .map((p) => p.ocrText || '')
          .filter(Boolean)
          .join('\n\n')
      : ''
  );
  const [sourceThumbs, setSourceThumbs] = useState<string[]>(() =>
    documents[0]
      ? documents[0].pages.slice(0, 5).map((p) => p.processedUrl)
      : []
  );

  // Generation controls
  const [outputLanguage, setOutputLanguage] = useState<
    'auto' | 'English' | 'Bengali' | 'Bilingual'
  >('auto');
  const [questionCount, setQuestionCount] = useState<number>(15);
  const [countInputText, setCountInputText] = useState<string>('15');
  const [difficulty, setDifficulty] = useState<StudyDifficulty>('mixed');
  const [preparingSource, setPreparingSource] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [cheatSheetLoading, setCheatSheetLoading] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    label: string;
    currentBatch: number;
    totalBatches: number;
    loaded: number;
    target: number;
    difficulty: StudyDifficulty;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [localFallbackNotice, setLocalFallbackNotice] = useState<string | null>(null);

  // Study Pack & Navigation
  const [studyPack, setStudyPack] = useState<StudyPack | null>(
    documents[0]?.studyPack || null
  );
  const [viewedDifficulty, setViewedDifficulty] = useState<StudyDifficulty>(
    documents[0]?.studyPack?.activeDifficulty || 'mixed'
  );
  const [activeTab, setActiveTab] = useState<StudyTab>('overview');
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [savedToVaultToast, setSavedToVaultToast] = useState(false);
  const [missedAddedToast, setMissedAddedToast] = useState<string | null>(null);

  // Active-Recall Cloze / Blur Mode + Voice Read-Aloud
  const [recallHideTerms, setRecallHideTerms] = useState(false);
  const [revealedTermIndices, setRevealedTermIndices] = useState<Record<number, boolean>>({});
  const [recallHideNotesTips, setRecallHideNotesTips] = useState(false);
  const [revealedNoteTips, setRevealedNoteTips] = useState<Record<number, boolean>>({});
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speechRate, setSpeechRate] = useState<0.9 | 1.0 | 1.25>(1.0);

  // Interactive Quiz & CBT Exam Arena State (scoped per difficulty set)
  const [quizSubMode, setQuizSubMode] = useState<QuizSubMode>('mcq');
  const [checkingMode, setCheckingMode] = useState<QuizCheckingMode>('instant');
  const [quizLayoutMode, setQuizLayoutMode] = useState<QuizLayoutMode>('focus');
  const [questionFilter, setQuestionFilter] = useState<QuestionFilter>('all');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [focusIndex, setFocusIndex] = useState<number>(0);
  const [showPaperNavigator, setShowPaperNavigator] = useState<boolean>(false);

  // CBT Exam Timer & Negative Marking
  const [negativeMarking, setNegativeMarking] = useState<0 | 0.25 | 0.33 | 0.5>(0);
  const [useCountdown, setUseCountdown] = useState<boolean>(false);
  const [countdownTotalSec, setCountdownTotalSec] = useState<number>(900);
  const [examElapsedSec, setExamElapsedSec] = useState<number>(0);

  const [answersBySet, setAnswersBySet] = useState<
    Partial<Record<StudyDifficulty, Record<string, number>>>
  >({});
  const [flaggedBySet, setFlaggedBySet] = useState<
    Partial<Record<StudyDifficulty, Record<string, boolean>>>
  >({});
  const [submittedBySet, setSubmittedBySet] = useState<
    Partial<Record<StudyDifficulty, boolean>>
  >({});
  const [missedIdsBySet, setMissedIdsBySet] = useState<
    Partial<Record<StudyDifficulty, string[] | null>>
  >({});

  // Per-question Hints, 50/50 Lifeline & AI Tutor
  const [shownHints, setShownHints] = useState<Record<string, boolean>>({});
  const [eliminatedMap, setEliminatedMap] = useState<Record<string, number[]>>({});
  const [tutorOpenMap, setTutorOpenMap] = useState<Record<string, boolean>>({});
  const [tutorLoadingMap, setTutorLoadingMap] = useState<Record<string, boolean>>({});
  const [tutorInputs, setTutorInputs] = useState<Record<string, string>>({});

  // Flashcard Spaced Repetition Deck
  const [flashIdx, setFlashIdx] = useState(0);
  const [flashFlipped, setFlashFlipped] = useState(false);
  const [cardRatings, setCardRatings] = useState<Record<number, FlashcardRating>>({});
  const [deckOrder, setDeckOrder] = useState<number[] | null>(null);

  const difficultySets = useMemo(
    () => (studyPack ? getNormalizedDifficultySets(studyPack) : {}),
    [studyPack]
  );

  const activeSetMcqs = useMemo(() => {
    if (!studyPack) return [];
    return difficultySets[viewedDifficulty] || [];
  }, [studyPack, difficultySets, viewedDifficulty]);

  const totalUniqueMcqCount = useMemo(() => {
    const counts = Object.values(difficultySets).map((arr) => arr?.length || 0);
    return counts.reduce((sum, n) => sum + n, 0);
  }, [difficultySets]);

  const selectedAnswers = answersBySet[viewedDifficulty] || {};
  const flaggedQuestions = flaggedBySet[viewedDifficulty] || {};
  const missedOnlyIds = missedIdsBySet[viewedDifficulty] || null;
  const isCurrentSubmitted = !!submittedBySet[viewedDifficulty];

  // Stop speech synthesis cleanly on unmount
  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Live exam timer (Stopwatch or Countdown with auto-submit)
  useEffect(() => {
    if (
      activeTab !== 'quiz' ||
      quizSubMode !== 'mcq' ||
      checkingMode !== 'exam' ||
      isCurrentSubmitted ||
      !studyPack ||
      activeSetMcqs.length === 0
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setExamElapsedSec((prev) => {
        const next = prev + 1;
        if (useCountdown && next >= countdownTotalSec) {
          setSubmittedBySet((s) => ({ ...s, [viewedDifficulty]: true }));
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [
    activeTab,
    quizSubMode,
    checkingMode,
    isCurrentSubmitted,
    studyPack,
    activeSetMcqs.length,
    useCountdown,
    countdownTotalSec,
    viewedDifficulty,
  ]);

  const stopSpeech = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  };

  const speakText = (raw: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setErrorMsg('Voice read-aloud is not supported in this browser.');
      return;
    }
    if (isSpeaking) {
      stopSpeech();
      return;
    }
    const cleaned = raw.replace(/[#>*_`]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cleaned.slice(0, 4500));
    const hasBengali = /[\u0980-\u09FF]/.test(cleaned);
    utterance.lang = hasBengali ? 'bn-BD' : 'en-US';
    utterance.rate = speechRate;
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    setIsSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const resetAllQuizProgress = () => {
    setAnswersBySet({});
    setFlaggedBySet({});
    setSubmittedBySet({});
    setMissedIdsBySet({});
    setShownHints({});
    setEliminatedMap({});
    setTutorOpenMap({});
    setQuestionFilter('all');
    setCurrentPage(1);
    setFocusIndex(0);
    setExamElapsedSec(0);
    setFlashIdx(0);
    setFlashFlipped(false);
    setCardRatings({});
    setDeckOrder(null);
  };

  const resetActiveSetProgress = (tier: StudyDifficulty = viewedDifficulty) => {
    setAnswersBySet((prev) => ({ ...prev, [tier]: {} }));
    setSubmittedBySet((prev) => ({ ...prev, [tier]: false }));
    setMissedIdsBySet((prev) => ({ ...prev, [tier]: null }));
    setQuestionFilter('all');
    setCurrentPage(1);
    setFocusIndex(0);
    setExamElapsedSec(0);
  };

  const updateQuestionCount = (raw: number) => {
    const clamped = clampMcqCount(raw);
    setQuestionCount(clamped);
    setCountInputText(String(clamped));
  };

  const savePackToDocIfLinked = (pack: StudyPack) => {
    if (!selectedDocId) return;
    const targetDoc = documents.find((d) => d.id === selectedDocId);
    if (targetDoc) {
      onUpdateDocument({
        ...targetDoc,
        updatedAt: Date.now(),
        studyPack: pack,
      });
    }
  };

  const prepareCompactImages = async (): Promise<
    Array<{ base64: string; mimeType: string }>
  > => {
    const shouldAttachImages =
      sourceThumbs.length > 0 && (sourceText.trim().length < 2500 || selectedDocId !== null);
    if (!shouldAttachImages) return [];
    return Promise.all(
      sourceThumbs.slice(0, 5).map(async (src) => ({
        base64: await toCompactJpegDataUrl(src, 1200),
        mimeType: 'image/jpeg',
      }))
    );
  };

  const selectDocumentSource = (doc: ScanDocument) => {
    stopSpeech();
    generationRunRef.current += 1;
    setGenerating(false);
    setBatchProgress(null);
    setSelectedDocId(doc.id);
    setSourceTitle(doc.title);
    setSourceKindLabel(
      `${doc.pages.length} page${doc.pages.length > 1 ? 's' : ''} · ${doc.category}`
    );
    const combinedOcr = doc.pages
      .map((p, idx) =>
        p.ocrText?.trim() ? `--- Page ${idx + 1} ---\n${p.ocrText.trim()}` : ''
      )
      .filter(Boolean)
      .join('\n\n');
    setSourceText(combinedOcr);
    setSourceThumbs(doc.pages.slice(0, 6).map((p) => p.processedUrl));
    setErrorMsg(null);
    setLocalFallbackNotice(null);
    resetAllQuizProgress();
    if (doc.studyPack) {
      setStudyPack(doc.studyPack);
      setViewedDifficulty(doc.studyPack.activeDifficulty || 'mixed');
    } else {
      setStudyPack(null);
      setViewedDifficulty(difficulty);
    }
  };

  const loadPdfBytesSource = async (name: string, bytes: ArrayBuffer) => {
    stopSpeech();
    generationRunRef.current += 1;
    setGenerating(false);
    setBatchProgress(null);
    setPreparingSource(true);
    setErrorMsg(null);
    setLocalFallbackNotice(null);
    setSelectedDocId(null);
    setSourceTitle(name.replace(/\.pdf$/i, ''));
    resetAllQuizProgress();
    setStudyPack(null);
    try {
      const extracted = await extractPdfTextOffline(bytes, 40);
      const cleanLen = extracted.text.replace(/--- Page \d+ ---/g, '').trim().length;
      if (cleanLen >= 140) {
        setSourceText(extracted.text);
        try {
          const preview = await renderPdfToImages(bytes, 1.0, 3);
          setSourceThumbs(preview.map((p) => p.dataUrl));
        } catch {
          setSourceThumbs([]);
        }
        setSourceKindLabel(
          `PDF · ${extracted.pageCount} page${extracted.pageCount > 1 ? 's' : ''} (Digital Text)`
        );
      } else {
        const rendered = await renderPdfToImages(bytes, 1.5, 6);
        setSourceText(extracted.text);
        setSourceThumbs(rendered.map((p) => p.dataUrl));
        setSourceKindLabel(
          `Scanned PDF · ${rendered.length} page${rendered.length > 1 ? 's' : ''} rendered for AI Vision`
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to read PDF for study generation.'
      );
    } finally {
      setPreparingSource(false);
    }
  };

  const loadImageFilesSource = async (files: File[], labelOverride?: string) => {
    const imgs = files.filter((f) => f.type.startsWith('image/')).slice(0, 6);
    if (imgs.length === 0) return;
    stopSpeech();
    generationRunRef.current += 1;
    setGenerating(false);
    setBatchProgress(null);
    setPreparingSource(true);
    setErrorMsg(null);
    setLocalFallbackNotice(null);
    setSelectedDocId(null);
    setSourceTitle(
      labelOverride ||
        (imgs.length === 1
          ? imgs[0].name.replace(/\.[^.]+$/, '')
          : `${imgs.length} Study Note Photos`)
    );
    setSourceText('');
    resetAllQuizProgress();
    setStudyPack(null);
    try {
      const urls = await Promise.all(imgs.map((f) => readFileAsDataUrl(f)));
      setSourceThumbs(urls);
      setSourceKindLabel(`${imgs.length} image page${imgs.length > 1 ? 's' : ''}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load image files.');
    } finally {
      setPreparingSource(false);
    }
  };

  const handleIncomingFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const arr = Array.from(files);
    const pdf = arr.find(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );
    if (pdf) {
      const bytes = await pdf.arrayBuffer();
      await loadPdfBytesSource(pdf.name, bytes);
      return;
    }
    const imgs = arr.filter((f) => f.type.startsWith('image/'));
    if (imgs.length > 0) {
      await loadImageFilesSource(imgs);
    }
  };

  useEffect(() => {
    if (!preloadedSource) return;
    if (preloadedSource.kind === 'doc') {
      const match = documents.find((d) => d.id === preloadedSource.docId);
      if (match) selectDocumentSource(match);
    } else if (preloadedSource.kind === 'pdfBytes') {
      void loadPdfBytesSource(preloadedSource.name, preloadedSource.bytes);
    } else if (preloadedSource.kind === 'images') {
      void loadImageFilesSource(preloadedSource.files, preloadedSource.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preloadedSource?.key]);

  const stopGeneration = () => {
    generationRunRef.current += 1;
    setGenerating(false);
    setBatchProgress(null);
  };

  const fetchRemainingMcqBatches = async (params: {
    runId: number;
    basePack: StudyPack;
    targetDifficulty: StudyDifficulty;
    targetTotal: number;
    initialMcqs: StudyMcqQuestion[];
    compactImages: Array<{ base64: string; mimeType: string }>;
    effectiveText: string;
    totalBatchesPlanned: number;
    startingBatchIndex: number;
  }) => {
    const {
      runId,
      targetDifficulty,
      targetTotal,
      compactImages,
      effectiveText,
      totalBatchesPlanned,
    } = params;

    let currentPack = params.basePack;
    let collected = [...params.initialMcqs];
    const seenStems = new Set(collected.map((q) => stemKeyOf(q.question)));
    let batchIdx = params.startingBatchIndex;
    let consecutiveEmpty = 0;

    while (collected.length < targetTotal && consecutiveEmpty < 2) {
      if (generationRunRef.current !== runId) return;

      const remaining = targetTotal - collected.length;
      const batchSize = Math.min(BATCH_CHUNK_SIZE, Math.max(4, remaining));

      setBatchProgress({
        label: `Building ${DIFFICULTY_META[targetDifficulty].shortLabel} (Batch ${batchIdx} of ${totalBatchesPlanned})`,
        currentBatch: batchIdx,
        totalBatches: totalBatchesPlanned,
        loaded: collected.length,
        target: targetTotal,
        difficulty: targetDifficulty,
      });

      const batchRes = await postApiJson<{ mcqs?: StudyMcqQuestion[] }>(
        '/api/study-pack/more-mcqs',
        {
          text: effectiveText,
          images: compactImages,
          title: currentPack.title || sourceTitle,
          subject: currentPack.subject,
          language: outputLanguage,
          batchSize,
          difficulty: targetDifficulty,
          existingQuestions: collected.map((q) => q.question),
        }
      );

      if (generationRunRef.current !== runId) return;

      const incoming = Array.isArray(batchRes.mcqs) ? batchRes.mcqs : [];
      const fresh: StudyMcqQuestion[] = [];
      for (const item of incoming) {
        if (collected.length + fresh.length >= targetTotal) break;
        const key = stemKeyOf(item.question);
        if (!key || seenStems.has(key)) continue;
        seenStems.add(key);
        fresh.push(item);
      }

      if (fresh.length === 0) {
        consecutiveEmpty += 1;
      } else {
        consecutiveEmpty = 0;
        collected = [...collected, ...fresh];
        const prevSets = getNormalizedDifficultySets(currentPack);
        currentPack = {
          ...currentPack,
          mcqs: collected,
          activeDifficulty: targetDifficulty,
          difficultySets: {
            ...prevSets,
            [targetDifficulty]: collected,
          },
          generatedAt: Date.now(),
        };
        setStudyPack(currentPack);
        savePackToDocIfLinked(currentPack);
      }

      batchIdx += 1;
    }
  };

  const handleGenerateStudyPack = async () => {
    if (!sourceText.trim() && sourceThumbs.length === 0) {
      setErrorMsg('Please select a document or upload a PDF/photo first.');
      return;
    }

    const safeCount = clampMcqCount(Number(countInputText) || questionCount);
    updateQuestionCount(safeCount);

    const runId = ++generationRunRef.current;
    setGenerating(true);
    setErrorMsg(null);
    setLocalFallbackNotice(null);

    const totalBatches = Math.max(1, Math.ceil(safeCount / BATCH_CHUNK_SIZE));
    setBatchProgress({
      label: `Creating Notes + ${DIFFICULTY_META[difficulty].shortLabel} (Batch 1 of ${totalBatches})`,
      currentBatch: 1,
      totalBatches,
      loaded: 0,
      target: safeCount,
      difficulty,
    });

    try {
      const compactImages = await prepareCompactImages();
      if (generationRunRef.current !== runId) return;

      const data = await postApiJson<{
        title?: string;
        subject?: string;
        language?: string;
        overview?: string;
        keyTakeaways?: string[];
        organizedNotes?: StudyPack['organizedNotes'];
        keyTerms?: StudyPack['keyTerms'];
        flashcards?: StudyPack['flashcards'];
        mcqs?: StudyMcqQuestion[];
        activeDifficulty?: StudyDifficulty;
        generatedAt?: number;
      }>('/api/study-pack', {
        text: sourceText,
        images: compactImages,
        title: sourceTitle,
        language: outputLanguage,
        questionCount: safeCount,
        difficulty,
      });

      if (generationRunRef.current !== runId) return;

      const batch1Mcqs = Array.isArray(data.mcqs) ? data.mcqs.slice(0, safeCount) : [];
      const existingSets = studyPack ? getNormalizedDifficultySets(studyPack) : {};

      const nextPack: StudyPack = {
        title: data.title || sourceTitle,
        subject: data.subject || 'Study Notes',
        language: data.language || outputLanguage,
        overview: data.overview || '',
        keyTakeaways: Array.isArray(data.keyTakeaways) ? data.keyTakeaways : [],
        organizedNotes: Array.isArray(data.organizedNotes) ? data.organizedNotes : [],
        keyTerms: Array.isArray(data.keyTerms) ? data.keyTerms : [],
        flashcards: Array.isArray(data.flashcards) ? data.flashcards : [],
        mcqs: batch1Mcqs,
        activeDifficulty: difficulty,
        difficultySets: {
          ...existingSets,
          [difficulty]: batch1Mcqs,
        },
        cheatSheet: studyPack?.cheatSheet,
        generatedAt: data.generatedAt || Date.now(),
      };

      setStudyPack(nextPack);
      setViewedDifficulty(difficulty);
      setCountdownTotalSec(Math.max(300, safeCount * 60));
      resetActiveSetProgress(difficulty);
      setActiveTab('quiz');
      setQuizSubMode('mcq');
      savePackToDocIfLinked(nextPack);

      if (batch1Mcqs.length < safeCount) {
        const effectiveText =
          sourceText.trim() || synthesizeContextFromPack(nextPack);
        await fetchRemainingMcqBatches({
          runId,
          basePack: nextPack,
          targetDifficulty: difficulty,
          targetTotal: safeCount,
          initialMcqs: batch1Mcqs,
          compactImages,
          effectiveText,
          totalBatchesPlanned: totalBatches,
          startingBatchIndex: 2,
        });
      }
    } catch (err) {
      if (generationRunRef.current !== runId) return;

      const canTryOfflineFallback =
        (err instanceof ApiRequestError &&
          (err.code === 'MISSING_API_KEY' ||
            err.status === 501 ||
            err.code === 'NON_JSON_GATEWAY')) ||
        (err instanceof Error && err.message.toLowerCase().includes('failed to fetch'));

      if (canTryOfflineFallback) {
        let effectiveText = sourceText.trim();
        let lowOcrConfidence = false;

        if (!hasEnoughTextForLocalStudy(effectiveText) && sourceThumbs.length > 0) {
          try {
            const ocrRes = await runOfflineWasmOcr(sourceThumbs[0], 'ben+eng');
            effectiveText = ocrRes.text;
            lowOcrConfidence = ocrRes.isLowConfidence;
          } catch {
            // keep empty if offline WASM fails
          }
        }

        if (hasEnoughTextForLocalStudy(effectiveText) && !lowOcrConfidence) {
          const localPack = buildLocalStudyPack(
            sourceTitle,
            effectiveText,
            safeCount,
            difficulty
          );
          const mergedSets = {
            ...(studyPack ? getNormalizedDifficultySets(studyPack) : {}),
            ...(localPack.difficultySets || {}),
          };
          const mergedPack: StudyPack = {
            ...localPack,
            difficultySets: mergedSets,
          };
          setStudyPack(mergedPack);
          setViewedDifficulty(difficulty);
          resetActiveSetProgress(difficulty);
          setActiveTab('quiz');
          savePackToDocIfLinked(mergedPack);
          setLocalFallbackNotice(
            'Generated using Offline Study Mode (text-based) because AI Vision is temporarily unavailable.'
          );
          return;
        }

        setErrorMsg(
          'AI Vision requires GEMINI_API_KEY in AI Studio Settings > Secrets, and this handwritten/scanned image could not be reliably converted offline.'
        );
        return;
      }

      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to generate study notes and MCQs.'
      );
    } finally {
      if (generationRunRef.current === runId) {
        setGenerating(false);
        setBatchProgress(null);
      }
    }
  };

  const handleGenerateDifficultySet = async (
    targetDifficulty: StudyDifficulty,
    targetCountRaw: number,
    appendToExisting = false
  ) => {
    if (!studyPack) {
      setDifficulty(targetDifficulty);
      updateQuestionCount(targetCountRaw);
      await handleGenerateStudyPack();
      return;
    }

    const existingSets = getNormalizedDifficultySets(studyPack);
    const baseMcqs = appendToExisting ? existingSets[targetDifficulty] || [] : [];
    const targetTotal = appendToExisting
      ? Math.min(100, baseMcqs.length + Math.max(5, targetCountRaw))
      : clampMcqCount(targetCountRaw);

    if (appendToExisting && baseMcqs.length >= 100) {
      setErrorMsg('Maximum 100 MCQs per difficulty set reached.');
      return;
    }

    const runId = ++generationRunRef.current;
    setGenerating(true);
    setErrorMsg(null);
    setLocalFallbackNotice(null);

    const needed = Math.max(1, targetTotal - baseMcqs.length);
    const totalBatches = Math.max(1, Math.ceil(needed / BATCH_CHUNK_SIZE));

    setBatchProgress({
      label: `${appendToExisting ? 'Expanding' : 'Generating'} ${DIFFICULTY_META[targetDifficulty].shortLabel}`,
      currentBatch: 1,
      totalBatches,
      loaded: baseMcqs.length,
      target: targetTotal,
      difficulty: targetDifficulty,
    });

    try {
      const compactImages = await prepareCompactImages();
      if (generationRunRef.current !== runId) return;

      const effectiveText =
        sourceText.trim() || synthesizeContextFromPack(studyPack);

      if (!appendToExisting) {
        resetActiveSetProgress(targetDifficulty);
      }
      setViewedDifficulty(targetDifficulty);
      setCountdownTotalSec(Math.max(300, targetTotal * 60));
      setActiveTab('quiz');
      setQuizSubMode('mcq');

      await fetchRemainingMcqBatches({
        runId,
        basePack: studyPack,
        targetDifficulty,
        targetTotal,
        initialMcqs: baseMcqs,
        compactImages,
        effectiveText,
        totalBatchesPlanned: totalBatches,
        startingBatchIndex: 1,
      });
    } catch (err) {
      if (generationRunRef.current !== runId) return;
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to generate MCQ difficulty set.'
      );
    } finally {
      if (generationRunRef.current === runId) {
        setGenerating(false);
        setBatchProgress(null);
      }
    }
  };

  const handleGenerateCheatSheet = async () => {
    if (!studyPack) return;
    setCheatSheetLoading(true);
    setErrorMsg(null);
    try {
      const compactImages = await prepareCompactImages();
      const effectiveText =
        sourceText.trim() || synthesizeContextFromPack(studyPack);
      const sheet = await postApiJson<StudyCheatSheet>('/api/study-pack/cheat-sheet', {
        text: effectiveText,
        images: compactImages,
        title: studyPack.title,
        subject: studyPack.subject,
        language: outputLanguage,
      });
      const updatedPack: StudyPack = {
        ...studyPack,
        cheatSheet: sheet,
      };
      setStudyPack(updatedPack);
      savePackToDocIfLinked(updatedPack);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to build Exam Cheat Sheet.'
      );
    } finally {
      setCheatSheetLoading(false);
    }
  };

  const handleAskAiTutor = async (
    q: StudyMcqQuestion,
    followUpPrompt?: string
  ) => {
    if (!studyPack) return;
    setTutorOpenMap((prev) => ({ ...prev, [q.id]: true }));
    setTutorLoadingMap((prev) => ({ ...prev, [q.id]: true }));
    try {
      const chosenIdx = selectedAnswers[q.id];
      const studyContext =
        sourceText.trim().slice(0, 4500) || synthesizeContextFromPack(studyPack);
      const res = await postApiJson<{ tutorReply: string }>(
        '/api/study-pack/explain-mcq',
        {
          question: q.question,
          options: q.options,
          correctIndex: q.correctIndex,
          chosenIndex: chosenIdx,
          explanation: q.explanation,
          followUpPrompt: followUpPrompt || '',
          studyContext,
          language: outputLanguage,
        }
      );

      const updatedSet = activeSetMcqs.map((item) =>
        item.id === q.id ? { ...item, aiDeepDive: res.tutorReply } : item
      );
      const updatedPack: StudyPack = {
        ...studyPack,
        mcqs: updatedSet,
        difficultySets: {
          ...difficultySets,
          [viewedDifficulty]: updatedSet,
        },
      };
      setStudyPack(updatedPack);
      savePackToDocIfLinked(updatedPack);
      if (followUpPrompt) {
        setTutorInputs((prev) => ({ ...prev, [q.id]: '' }));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI Tutor could not respond.');
    } finally {
      setTutorLoadingMap((prev) => ({ ...prev, [q.id]: false }));
    }
  };

  const handleSelectDifficultyTab = (tier: StudyDifficulty) => {
    setViewedDifficulty(tier);
    setQuestionFilter('all');
    setCurrentPage(1);
    setFocusIndex(0);
    setExamElapsedSec(0);
    if (studyPack && difficultySets[tier] && difficultySets[tier]!.length > 0) {
      const updatedPack: StudyPack = {
        ...studyPack,
        activeDifficulty: tier,
        mcqs: difficultySets[tier]!,
      };
      setCountdownTotalSec(Math.max(300, difficultySets[tier]!.length * 60));
      setStudyPack(updatedPack);
      savePackToDocIfLinked(updatedPack);
    }
  };

  const handleShuffleActiveSet = () => {
    if (!studyPack || activeSetMcqs.length < 2) return;
    const shuffled = [...activeSetMcqs];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const updatedPack: StudyPack = {
      ...studyPack,
      mcqs: shuffled,
      activeDifficulty: viewedDifficulty,
      difficultySets: {
        ...difficultySets,
        [viewedDifficulty]: shuffled,
      },
    };
    setStudyPack(updatedPack);
    setCurrentPage(1);
    setFocusIndex(0);
    savePackToDocIfLinked(updatedPack);
  };

  const flaggedCount = useMemo(
    () => activeSetMcqs.filter((q) => flaggedQuestions[q.id]).length,
    [activeSetMcqs, flaggedQuestions]
  );

  const displayedMcqs = useMemo(() => {
    let list = activeSetMcqs;
    if (missedOnlyIds) {
      const missedSet = new Set(missedOnlyIds);
      list = list.filter((q) => missedSet.has(q.id));
    }
    if (questionFilter === 'easy' || questionFilter === 'medium' || questionFilter === 'hard') {
      list = list.filter((q) => q.difficulty === questionFilter);
    } else if (questionFilter === 'flagged') {
      list = list.filter((q) => flaggedQuestions[q.id]);
    }
    return list;
  }, [activeSetMcqs, missedOnlyIds, questionFilter, flaggedQuestions]);

  const totalPages = Math.max(1, Math.ceil(displayedMcqs.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const safeFocusIdx = Math.min(focusIndex, Math.max(0, displayedMcqs.length - 1));

  const paginatedMcqs = useMemo(() => {
    if (displayedMcqs.length <= PAGE_SIZE) return displayedMcqs;
    const start = (safePage - 1) * PAGE_SIZE;
    return displayedMcqs.slice(start, start + PAGE_SIZE);
  }, [displayedMcqs, safePage]);

  const quizStats = useMemo(() => {
    if (activeSetMcqs.length === 0) {
      return { answered: 0, correct: 0, wrong: 0, total: 0, pct: 0, netScore: 0 };
    }
    let answered = 0;
    let correct = 0;
    let wrong = 0;
    for (const q of activeSetMcqs) {
      if (selectedAnswers[q.id] !== undefined) {
        answered += 1;
        if (selectedAnswers[q.id] === q.correctIndex) {
          correct += 1;
        } else {
          wrong += 1;
        }
      }
    }
    const total = activeSetMcqs.length;
    const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
    const netScore = Number((correct - wrong * negativeMarking).toFixed(2));
    return { answered, correct, wrong, total, pct, netScore };
  }, [activeSetMcqs, selectedAnswers, negativeMarking]);

  const performanceBreakdown = useMemo(() => {
    const byDifficulty: Record<'easy' | 'medium' | 'hard', { total: number; answered: number; correct: number }> = {
      easy: { total: 0, answered: 0, correct: 0 },
      medium: { total: 0, answered: 0, correct: 0 },
      hard: { total: 0, answered: 0, correct: 0 },
    };
    const byTopic = new Map<string, { total: number; answered: number; correct: number }>();

    for (const q of activeSetMcqs) {
      byDifficulty[q.difficulty].total += 1;
      const topicEntry = byTopic.get(q.topic) || { total: 0, answered: 0, correct: 0 };
      topicEntry.total += 1;

      const ans = selectedAnswers[q.id];
      if (ans !== undefined) {
        byDifficulty[q.difficulty].answered += 1;
        topicEntry.answered += 1;
        if (ans === q.correctIndex) {
          byDifficulty[q.difficulty].correct += 1;
          topicEntry.correct += 1;
        }
      }
      byTopic.set(q.topic, topicEntry);
    }

    const topTopics = Array.from(byTopic.entries())
      .map(([topic, stats]) => ({ topic, ...stats }))
      .slice(0, 5);

    const weakestTopic = topTopics
      .filter((t) => t.answered > 0 && t.correct < t.answered)
      .sort((a, b) => a.correct / a.answered - b.correct / b.answered)[0];

    return { byDifficulty, topTopics, weakestTopic };
  }, [activeSetMcqs, selectedAnswers]);

  const missedQuestionIds = useMemo(() => {
    return activeSetMcqs
      .filter(
        (q) =>
          selectedAnswers[q.id] !== undefined &&
          selectedAnswers[q.id] !== q.correctIndex
      )
      .map((q) => q.id);
  }, [activeSetMcqs, selectedAnswers]);

  const handleConvertMissedToFlashcards = () => {
    if (!studyPack || missedQuestionIds.length === 0) return;
    const existingFronts = new Set(
      studyPack.flashcards.map((f) => f.front.trim().toLowerCase())
    );
    const missedCards: StudyFlashcard[] = [];
    for (const q of activeSetMcqs) {
      if (!missedQuestionIds.includes(q.id)) continue;
      if (existingFronts.has(q.question.trim().toLowerCase())) continue;
      const ans = q.options[q.correctIndex] || '';
      missedCards.push({
        front: q.question,
        back: `${ans}${q.explanation ? ` — ${q.explanation}` : ''}`,
      });
    }
    if (missedCards.length === 0) {
      setMissedAddedToast('All missed questions are already in your flashcard deck.');
      setTimeout(() => setMissedAddedToast(null), 2600);
      return;
    }
    const updatedPack: StudyPack = {
      ...studyPack,
      flashcards: [...missedCards, ...studyPack.flashcards],
    };
    setStudyPack(updatedPack);
    setDeckOrder(null);
    setFlashIdx(0);
    setFlashFlipped(false);
    savePackToDocIfLinked(updatedPack);
    setMissedAddedToast(`Added ${missedCards.length} missed question(s) to Flashcards.`);
    setTimeout(() => setMissedAddedToast(null), 2600);
  };

  // Ordered flashcard indices (supports Shuffle)
  const effectiveCardOrder = useMemo(() => {
    const len = studyPack?.flashcards.length || 0;
    if (len === 0) return [];
    if (deckOrder && deckOrder.length === len) return deckOrder;
    return Array.from({ length: len }, (_, i) => i);
  }, [studyPack?.flashcards.length, deckOrder]);

  const masteredCount = useMemo(
    () => Object.values(cardRatings).filter((r) => r === 'mastered').length,
    [cardRatings]
  );

  // Keyboard shortcuts for Focus Exam Mode & Flashcards
  useEffect(() => {
    if (activeTab !== 'quiz' || !studyPack) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (quizSubMode === 'flashcards' && effectiveCardOrder.length > 0) {
        if (e.code === 'Space') {
          e.preventDefault();
          setFlashFlipped((f) => !f);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setFlashIdx((i) => Math.min(effectiveCardOrder.length - 1, i + 1));
          setFlashFlipped(false);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setFlashIdx((i) => Math.max(0, i - 1));
          setFlashFlipped(false);
        }
        return;
      }

      if (quizSubMode === 'mcq' && quizLayoutMode === 'focus' && displayedMcqs.length > 0) {
        const q = displayedMcqs[safeFocusIdx];
        if (!q) return;
        const chosenIdx = selectedAnswers[q.id];
        const locked =
          checkingMode === 'instant' ? chosenIdx !== undefined : isCurrentSubmitted;

        if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'n') {
          e.preventDefault();
          setFocusIndex((i) => Math.min(displayedMcqs.length - 1, i + 1));
        } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'p') {
          e.preventDefault();
          setFocusIndex((i) => Math.max(0, i - 1));
        } else if (e.key.toLowerCase() === 'h') {
          e.preventDefault();
          setShownHints((prev) => ({ ...prev, [q.id]: !prev[q.id] }));
        } else if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          setFlaggedBySet((prev) => ({
            ...prev,
            [viewedDifficulty]: {
              ...(prev[viewedDifficulty] || {}),
              [q.id]: !flaggedQuestions[q.id],
            },
          }));
        } else if (!locked) {
          const keyMap: Record<string, number> = {
            '1': 0,
            '2': 1,
            '3': 2,
            '4': 3,
            a: 0,
            b: 1,
            c: 2,
            d: 3,
          };
          const optIdx = keyMap[e.key.toLowerCase()];
          if (optIdx !== undefined && optIdx < q.options.length) {
            const elim = eliminatedMap[q.id] || [];
            if (!elim.includes(optIdx)) {
              e.preventDefault();
              setAnswersBySet((prev) => ({
                ...prev,
                [viewedDifficulty]: {
                  ...(prev[viewedDifficulty] || {}),
                  [q.id]: optIdx,
                },
              }));
            }
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTab,
    studyPack,
    quizSubMode,
    quizLayoutMode,
    displayedMcqs,
    safeFocusIdx,
    selectedAnswers,
    checkingMode,
    isCurrentSubmitted,
    viewedDifficulty,
    flaggedQuestions,
    eliminatedMap,
    effectiveCardOrder.length,
  ]);

  const jumpToQuestionIndex = (globalIdx: number) => {
    if (quizLayoutMode === 'focus') {
      setFocusIndex(globalIdx);
      return;
    }
    const targetPage = Math.floor(globalIdx / PAGE_SIZE) + 1;
    setCurrentPage(targetPage);
    window.setTimeout(() => {
      const el = document.getElementById(`mcq-card-${globalIdx}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const renderMcqCard = (q: StudyMcqQuestion, globalIdx: number, totalCount: number) => {
    const chosenIdx = selectedAnswers[q.id];
    const hasAnswered = chosenIdx !== undefined;
    const showFeedback = checkingMode === 'instant' ? hasAnswered : isCurrentSubmitted;
    const isRight = hasAnswered && chosenIdx === q.correctIndex;
    const isFlagged = !!flaggedQuestions[q.id];
    const hintVisible = !!shownHints[q.id];
    const eliminated = eliminatedMap[q.id] || [];
    const tutorOpen = !!tutorOpenMap[q.id];
    const tutorLoading = !!tutorLoadingMap[q.id];
    const styleLabel = q.questionType ? QUESTION_STYLE_LABELS[q.questionType] : null;

    return (
      <div
        key={q.id}
        id={`mcq-card-${globalIdx}`}
        className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4"
      >
        {/* Clean unboxed typographic metadata row + action affordances */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5 flex-1 min-w-[220px]">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                Q{globalIdx + 1}/{totalCount}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {q.topic}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={`capitalize font-semibold ${
                  q.difficulty === 'easy'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : q.difficulty === 'hard'
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-sky-700 dark:text-sky-400'
                }`}
              >
                {q.difficulty}
              </span>
              {styleLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{styleLabel}</span>
                </>
              )}
            </div>
            <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-snug whitespace-pre-line">
              {q.question}
            </h4>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!showFeedback && !hasAnswered && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setShownHints((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                  }
                  title="Reveal conceptual hint (Shortcut: H)"
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                    hintVisible
                      ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 text-amber-700 dark:text-amber-300'
                      : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-500'
                  }`}
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>Hint</span>
                </button>

                {q.options.length >= 4 && eliminated.length === 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setEliminatedMap((prev) => ({
                        ...prev,
                        [q.id]: computeEliminatedOptions(q),
                      }))
                    }
                    title="50/50 Lifeline: remove 2 incorrect options"
                    className="px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    50/50
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() =>
                setFlaggedBySet((prev) => ({
                  ...prev,
                  [viewedDifficulty]: {
                    ...(prev[viewedDifficulty] || {}),
                    [q.id]: !isFlagged,
                  },
                }))
              }
              title={isFlagged ? 'Remove flag (F)' : 'Flag for review (F)'}
              className={`p-1.5 rounded-lg border cursor-pointer transition-colors ${
                isFlagged
                  ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-400 text-amber-600 dark:text-amber-300'
                  : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-slate-400 hover:text-amber-500'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
            </button>

            {showFeedback && hasAnswered && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                  isRight
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                }`}
              >
                {isRight ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Correct</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Incorrect</span>
                  </>
                )}
              </span>
            )}
          </div>
        </div>

        {/* Conceptual Hint Drawer */}
        {hintVisible && !showFeedback && (
          <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <span>
              <strong>Hint:</strong>{' '}
              {q.hint || `Focus on the core rule of ${q.topic} in your study notes.`}
            </span>
          </div>
        )}

        {/* Options Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {q.options.map((opt, optIdx) => {
            const letter = String.fromCharCode(65 + optIdx);
            const isChosen = chosenIdx === optIdx;
            const isCorrectOpt = optIdx === q.correctIndex;
            const isEliminated = !showFeedback && eliminated.includes(optIdx);

            let optStyle =
              'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-800 dark:text-slate-200 hover:border-teal-500';
            if (isEliminated) {
              optStyle =
                'border-stone-200/60 dark:border-slate-800 bg-stone-100/60 dark:bg-[#0b0f17] text-slate-400 dark:text-slate-600 line-through opacity-50';
            } else if (showFeedback) {
              if (isCorrectOpt) {
                optStyle =
                  'border-emerald-500 bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-100';
              } else if (isChosen) {
                optStyle =
                  'border-rose-500 bg-rose-50/90 dark:bg-rose-950/50 text-rose-900 dark:text-rose-100';
              } else {
                optStyle =
                  'border-stone-200 dark:border-slate-800 bg-white/60 dark:bg-[#111622]/60 text-slate-500 dark:text-slate-400';
              }
            } else if (isChosen) {
              optStyle =
                'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-900 dark:text-teal-100';
            }

            return (
              <button
                key={optIdx}
                type="button"
                disabled={
                  isEliminated ||
                  (checkingMode === 'instant' ? hasAnswered : isCurrentSubmitted)
                }
                onClick={() =>
                  setAnswersBySet((prev) => ({
                    ...prev,
                    [viewedDifficulty]: {
                      ...(prev[viewedDifficulty] || {}),
                      [q.id]: optIdx,
                    },
                  }))
                }
                className={`p-3.5 rounded-xl border text-left text-xs sm:text-sm flex items-start gap-2.5 transition-colors cursor-pointer disabled:cursor-default ${optStyle}`}
              >
                <span className="w-5 h-5 rounded-md border border-current/25 flex items-center justify-center font-mono text-[11px] font-bold shrink-0 mt-0.5">
                  {letter}
                </span>
                <span className="flex-1 leading-snug">{opt}</span>
                {showFeedback && isCorrectOpt && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                )}
                {showFeedback && isChosen && !isCorrectOpt && (
                  <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                )}
              </button>
            );
          })}
        </div>

        {/* Explanation + Ask AI Tutor Trigger */}
        {showFeedback && (
          <div className="space-y-2.5 pt-1">
            {q.explanation && (
              <div className="p-3.5 rounded-xl bg-white dark:bg-[#111622] border border-stone-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed flex flex-wrap items-start justify-between gap-3">
                <div className="flex-1 min-w-[200px]">
                  <span className="font-semibold text-teal-700 dark:text-teal-400">
                    Explanation:{' '}
                  </span>
                  {q.explanation}
                </div>
                <button
                  type="button"
                  disabled={tutorLoading}
                  onClick={() => {
                    if (q.aiDeepDive && !tutorOpen) {
                      setTutorOpenMap((prev) => ({ ...prev, [q.id]: true }));
                    } else if (tutorOpen) {
                      setTutorOpenMap((prev) => ({ ...prev, [q.id]: false }));
                    } else {
                      void handleAskAiTutor(q);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg border border-teal-500/40 bg-teal-50/70 dark:bg-teal-950/40 hover:bg-teal-100 dark:hover:bg-teal-950/70 text-xs font-semibold text-teal-700 dark:text-teal-300 flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  {tutorLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <MessageSquare className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {q.aiDeepDive
                      ? tutorOpen
                        ? 'Hide Tutor'
                        : 'Show AI Tutor'
                      : 'Ask AI Tutor: Why?'}
                  </span>
                </button>
              </div>
            )}

            {/* AI Tutor Deep Breakdown Drawer */}
            {tutorOpen && (
              <div className="p-4 rounded-xl border border-teal-500/35 bg-white dark:bg-[#111622] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-teal-700 dark:text-teal-300">
                    <Brain className="w-4 h-4" />
                    <span>Concept Tutor Breakdown</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      {
                        label: 'Explain in Bangla',
                        prompt: 'Explain this clearly in natural Bengali (বাংলা) with a quick memory trick.',
                      },
                      {
                        label: 'Why Trap Option Fails',
                        prompt: 'Explain why each incorrect option is a trap or scientifically wrong.',
                      },
                      {
                        label: 'Give Memory Trick',
                        prompt: 'Give me a memorable 1-line mnemonic or shortcut for this.',
                      },
                    ].map((quick) => (
                      <button
                        key={quick.label}
                        type="button"
                        disabled={tutorLoading}
                        onClick={() => void handleAskAiTutor(q, quick.prompt)}
                        className="px-2.5 py-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-[#faf9f5] dark:bg-[#0f1520] hover:border-teal-500 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer disabled:opacity-50"
                      >
                        {quick.label}
                      </button>
                    ))}
                  </div>
                </div>

                {tutorLoading ? (
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 py-2">
                    <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
                    <span>Thinking through the concept...</span>
                  </div>
                ) : q.aiDeepDive ? (
                  <div className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">
                    {q.aiDeepDive}
                  </div>
                ) : null}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const text = (tutorInputs[q.id] || '').trim();
                    if (!text || tutorLoading) return;
                    void handleAskAiTutor(q, text);
                  }}
                  className="flex items-center gap-2 pt-1"
                >
                  <input
                    type="text"
                    value={tutorInputs[q.id] || ''}
                    onChange={(e) =>
                      setTutorInputs((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    placeholder="Ask a follow-up (e.g. Why isn't B correct? / সহজ বাংলায় বুঝিয়ে দাও)..."
                    className="flex-1 px-3 py-2 rounded-lg border border-stone-200 dark:border-slate-700 bg-[#faf9f5] dark:bg-[#0f1520] text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:border-teal-600"
                  />
                  <button
                    type="submit"
                    disabled={tutorLoading || !(tutorInputs[q.id] || '').trim()}
                    className="px-3 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Ask</span>
                  </button>
                </form>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-12 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-3xl">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <GraduationCap className="w-6 h-6 text-teal-600 dark:text-teal-400 shrink-0" />
            <span>Study Studio, Cheat Sheets &amp; Pro Exam Arena</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
            Convert any PDF, book chapter, or handwritten page into active-recall notes, memory mnemonics, and 5–100 CBT exam MCQs with Easy, Medium &amp; Hard sets plus an inline AI Tutor.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap shadow-sm"
          >
            <Upload className="w-4 h-4" />
            <span>Upload PDF or Photos</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleIncomingFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Library Quick Picker */}
      {documents.length > 0 && (
        <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
          {documents.map((doc) => {
            const active = selectedDocId === doc.id;
            const thumb = doc.pages[0]?.processedUrl;
            const docSetCount = doc.studyPack
              ? Object.values(getNormalizedDifficultySets(doc.studyPack)).reduce(
                  (acc, list) => acc + (list?.length || 0),
                  0
                )
              : 0;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => selectDocumentSource(doc)}
                className={`shrink-0 flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-teal-600 dark:border-teal-500 bg-teal-50/70 dark:bg-teal-950/40'
                    : 'border-stone-200 dark:border-slate-800 bg-[#faf9f5] dark:bg-[#111622] hover:border-teal-500'
                }`}
              >
                {thumb && (
                  <img
                    src={thumb}
                    alt={doc.title}
                    referrerPolicy="no-referrer"
                    className="w-8 h-10 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                  />
                )}
                <div className="max-w-[180px]">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {doc.title}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                    {doc.pages.length}p ·{' '}
                    {doc.studyPack ? `${docSetCount} MCQs Ready` : doc.category}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Source & Generator Control Workbench */}
      <section className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {sourceThumbs[0] ? (
              <img
                src={sourceThumbs[0]}
                alt={sourceTitle}
                referrerPolicy="no-referrer"
                className="w-12 h-14 rounded-lg object-cover border border-stone-200 dark:border-slate-700 shrink-0 bg-white"
              />
            ) : (
              <div className="w-12 h-14 rounded-lg border border-dashed border-stone-300 dark:border-slate-700 flex items-center justify-center text-slate-400 shrink-0">
                <FilePlus2 className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {sourceTitle}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {preparingSource ? 'Preparing pages...' : sourceKindLabel}
                {sourceText.trim().length > 0
                  ? ` · ${sourceText.trim().split(/\s+/).length} extracted words`
                  : ''}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={outputLanguage}
              onChange={(e) =>
                setOutputLanguage(
                  e.target.value as 'auto' | 'English' | 'Bengali' | 'Bilingual'
                )
              }
              aria-label="Study pack language"
              className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-teal-600"
            >
              <option value="auto">Lang: Auto Match</option>
              <option value="English">Lang: English</option>
              <option value="Bengali">Lang: বাংলা (Bengali)</option>
              <option value="Bilingual">Lang: EN + বাংলা</option>
            </select>

            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as StudyDifficulty)}
              aria-label="MCQ difficulty tier"
              className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-teal-600"
            >
              <option value="mixed">Tier: Mixed Blueprint</option>
              <option value="easy">Tier: Easy Foundation</option>
              <option value="medium">Tier: Medium Conceptual</option>
              <option value="hard">Tier: Hard Pro Analytical</option>
            </select>

            {/* 5–100 MCQ Count Selector */}
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622]">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                MCQs
              </span>
              <input
                type="number"
                min={5}
                max={100}
                value={countInputText}
                aria-label="Custom MCQ count between 5 and 100"
                onChange={(e) => {
                  const val = e.target.value;
                  setCountInputText(val);
                  const num = Number(val);
                  if (Number.isFinite(num) && num >= 5 && num <= 100) {
                    setQuestionCount(Math.round(num));
                  }
                }}
                onBlur={() => updateQuestionCount(Number(countInputText) || questionCount)}
                className="w-12 text-center text-xs font-bold text-slate-900 dark:text-white bg-transparent border-b border-stone-300 dark:border-slate-700 focus:border-teal-600 focus:outline-none tabular-nums"
              />
              <span className="text-[10px] text-slate-400 tabular-nums">(5–100)</span>
            </div>

            {generating ? (
              <button
                type="button"
                onClick={stopGeneration}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap shadow-sm"
              >
                <StopCircle className="w-4 h-4" />
                <span>Stop Generating</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={preparingSource}
                onClick={handleGenerateStudyPack}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-55 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap shadow-sm"
              >
                <Sparkles className="w-4 h-4" />
                <span>
                  {studyPack ? 'Regenerate Pack' : 'Generate Notes & MCQ Quiz'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Quick Preset Count Strip + Tier Descriptor */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-200/80 dark:border-slate-800/80">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">
              Quick Count:
            </span>
            {MCQ_COUNT_PRESETS.map((preset) => {
              const active = questionCount === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={generating}
                  onClick={() => updateQuestionCount(preset)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold tabular-nums border cursor-pointer transition-colors disabled:opacity-50 ${
                    active
                      ? 'bg-teal-600 border-teal-600 text-white'
                      : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-teal-500'
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              {DIFFICULTY_META[difficulty].label}:
            </span>{' '}
            {DIFFICULTY_META[difficulty].subtitle}
          </div>
        </div>

        {/* Multi-Batch Streaming Progress Bar */}
        {batchProgress && (
          <div className="p-3.5 rounded-xl border border-teal-500/30 bg-teal-50/70 dark:bg-teal-950/30 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-teal-800 dark:text-teal-200">
                <Loader2 className="w-4 h-4 animate-spin text-teal-600 dark:text-teal-400" />
                <span>{batchProgress.label}</span>
              </div>
              <span className="font-mono text-[11px] font-bold text-teal-700 dark:text-teal-300 tabular-nums">
                {batchProgress.loaded} / {batchProgress.target} MCQs ready
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-teal-200/70 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-teal-600 dark:bg-teal-400 transition-all duration-300"
                style={{
                  width: `${Math.max(
                    8,
                    Math.min(
                      100,
                      Math.round(
                        ((batchProgress.loaded || batchProgress.currentBatch - 0.5) /
                          Math.max(1, batchProgress.target)) *
                          100
                      )
                    )
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label="Dismiss error"
              className="text-rose-500 hover:text-rose-700 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {localFallbackNotice && !errorMsg && (
          <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3">
            <span>{localFallbackNotice}</span>
            <button
              type="button"
              onClick={() => setLocalFallbackNotice(null)}
              aria-label="Dismiss notice"
              className="text-amber-600 hover:text-amber-800 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </section>

      {/* Study Output Workspace */}
      {!studyPack ? (
        <section className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-10 text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400 flex items-center justify-center mx-auto">
            <BookOpen className="w-6 h-6" />
          </div>
          <div className="max-w-xl mx-auto space-y-1.5">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              Complete Revision &amp; Exam Training System
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Select a scanned document above or upload any PDF/photo, choose{' '}
              <strong>5–100 MCQs</strong> and your target difficulty tier, then click{' '}
              <strong>Generate Notes &amp; MCQ Quiz</strong>.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 max-w-4xl mx-auto text-left pt-1">
            {[
              {
                title: 'Active-Recall Notes',
                desc: 'Organized sections + blur-to-recall key term tester & voice read-aloud',
                icon: BookOpen,
              },
              {
                title: 'Cheat Sheet & Mnemonics',
                desc: 'AI memory tricks (ছন্দ), comparison tables & common exam traps',
                icon: Zap,
              },
              {
                title: 'CBT Exam Arena (5–100)',
                desc: '1-by-1 Focus Deck, negative marking, OMR grid & separate Easy/Hard sets',
                icon: ListChecks,
              },
              {
                title: 'Inline AI Concept Tutor',
                desc: 'Ask "Why?" on any question, 50/50 lifeline & convert mistakes to flashcards',
                icon: Brain,
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="p-3.5 rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-[#111622] space-y-1"
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                    <Icon className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    {item.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        <div className="space-y-5">
          {/* Study Pack Header & Actions */}
          <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <div className="text-xs text-teal-700 dark:text-teal-400 font-semibold tabular-nums">
                {studyPack.subject}
                {studyPack.language ? ` · ${studyPack.language}` : ''}
                {` · ${totalUniqueMcqCount} Saved MCQs`}
              </div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white truncate">
                {studyPack.title}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] p-0.5">
                <button
                  type="button"
                  onClick={() =>
                    speakText(
                      `${studyPack.title}. ${studyPack.overview}. ${studyPack.keyTakeaways.join('. ')}. ${studyPack.organizedNotes
                        .map((s) => `${s.heading}. ${s.bullets.join('. ')}`)
                        .join('. ')}`
                    )
                  }
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    isSpeaking
                      ? 'bg-rose-600 text-white'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {isSpeaking ? (
                    <>
                      <Square className="w-3 h-3" />
                      <span>Stop Audio</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      <span>Listen</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSpeechRate((r) => (r === 1.0 ? 1.25 : r === 1.25 ? 0.9 : 1.0))
                  }
                  title="Change read-aloud speed"
                  className="px-2 py-1.5 rounded-lg text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer tabular-nums"
                >
                  {speechRate}x
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(
                    studyPackToMarkdown(studyPack, activeSetMcqs)
                  );
                  setCopiedMarkdown(true);
                  setTimeout(() => setCopiedMarkdown(false), 1800);
                }}
                className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {copiedMarkdown ? (
                  <Check className="w-3.5 h-3.5 text-teal-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedMarkdown ? 'Copied' : 'Copy All'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadWordDocument(
                    `${studyPack.title}_Study_Notes`,
                    studyPackToMarkdown(studyPack, activeSetMcqs)
                  )
                }
                className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5 text-sky-500" />
                <span>Notes .DOC</span>
              </button>

              {onSaveNotesAsDocument && (
                <button
                  type="button"
                  onClick={() => {
                    onSaveNotesAsDocument(
                      `${studyPack.title} — Study Sheet`,
                      studyPackToMarkdown(studyPack, activeSetMcqs)
                    );
                    setSavedToVaultToast(true);
                    setTimeout(() => setSavedToVaultToast(false), 2200);
                  }}
                  className="px-3 py-2 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {savedToVaultToast ? (
                    <Check className="w-3.5 h-3.5 text-teal-400" />
                  ) : (
                    <Layers className="w-3.5 h-3.5 text-teal-400" />
                  )}
                  <span>{savedToVaultToast ? 'Saved to Vault' : 'Save to Library'}</span>
                </button>
              )}
            </div>
          </div>

          {/* 4-Tab Switcher */}
          <div className="flex items-center gap-1 p-1 bg-stone-200/70 dark:bg-[#111827] border border-stone-200/80 dark:border-slate-800 rounded-xl w-fit max-w-full overflow-x-auto">
            {(
              [
                { id: 'overview', label: 'Overview & Terms', icon: Sparkles },
                {
                  id: 'notes',
                  label: `Organized Notes (${studyPack.organizedNotes.length})`,
                  icon: BookOpen,
                },
                {
                  id: 'cheatsheet',
                  label: 'Cheat Sheet & Mnemonics',
                  icon: Zap,
                },
                {
                  id: 'quiz',
                  label: `Exam Arena & Flashcards (${activeSetMcqs.length})`,
                  icon: ListChecks,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* TAB 1: OVERVIEW & ACTIVE-RECALL KEY TERMS */}
          {activeTab === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 space-y-5">
                <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-5 space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-teal-700 dark:text-teal-400">
                    Executive Overview
                  </h3>
                  <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                    {studyPack.overview}
                  </p>
                </div>

                <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                    High-Yield Takeaways
                  </h3>
                  <div className="space-y-2.5">
                    {studyPack.keyTakeaways.map((item, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-3 p-3 rounded-xl bg-white dark:bg-[#111622] border border-stone-200/80 dark:border-slate-800"
                      >
                        <span className="w-6 h-6 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-mono text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">
                          {idx + 1}
                        </span>
                        <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                          {item}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 h-fit">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                    Key Terms &amp; Active Recall
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setRecallHideTerms((v) => !v);
                      setRevealedTermIndices({});
                    }}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors ${
                      recallHideTerms
                        ? 'bg-teal-600 border-teal-600 text-white'
                        : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-teal-500'
                    }`}
                  >
                    {recallHideTerms ? (
                      <>
                        <Eye className="w-3 h-3" />
                        <span>Show All</span>
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3 h-3" />
                        <span>Recall Test</span>
                      </>
                    )}
                  </button>
                </div>
                <div className="space-y-2.5">
                  {studyPack.keyTerms.map((kt, idx) => {
                    const isHidden = recallHideTerms && !revealedTermIndices[idx];
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          if (!recallHideTerms) return;
                          setRevealedTermIndices((prev) => ({
                            ...prev,
                            [idx]: !prev[idx],
                          }));
                        }}
                        className={`w-full text-left p-3 rounded-xl bg-white dark:bg-[#111622] border border-stone-200/80 dark:border-slate-800 space-y-1 ${
                          recallHideTerms ? 'cursor-pointer hover:border-teal-500' : 'cursor-default'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-teal-800 dark:text-teal-300">
                            {kt.term}
                          </span>
                          {recallHideTerms && (
                            <span className="text-[10px] font-mono text-slate-400">
                              {isHidden ? 'Tap to reveal' : 'Revealed'}
                            </span>
                          )}
                        </div>
                        <p
                          className={`text-xs text-slate-600 dark:text-slate-300 leading-relaxed transition-all ${
                            isHidden ? 'blur-sm select-none' : ''
                          }`}
                        >
                          {kt.definition}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: ORGANIZED STUDY NOTES WITH MEMORY BLUR */}
          {activeTab === 'notes' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800">
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  Tip: Use <strong>Hide Memory Highlights</strong> to quiz yourself on key takeaways while reading notes.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setRecallHideNotesTips((v) => !v);
                    setRevealedNoteTips({});
                  }}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                    recallHideNotesTips
                      ? 'bg-teal-600 border-teal-600 text-white'
                      : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-teal-500'
                  }`}
                >
                  {recallHideNotesTips ? (
                    <>
                      <Eye className="w-3.5 h-3.5" />
                      <span>Reveal All Tips</span>
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>Hide Memory Highlights</span>
                    </>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {studyPack.organizedNotes.map((sec, idx) => {
                  const tipHidden = recallHideNotesTips && !revealedNoteTips[idx];
                  return (
                    <article
                      key={idx}
                      className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-3">
                        <div className="flex items-center gap-2.5">
                          <span className="px-2 py-0.5 rounded-md bg-teal-600/10 text-teal-700 dark:text-teal-400 font-mono text-[11px] font-bold tabular-nums">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                            {sec.heading}
                          </h3>
                        </div>

                        <ul className="space-y-2">
                          {sec.bullets.map((b, bi) => (
                            <li
                              key={bi}
                              className="flex items-start gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-teal-500 mt-2 shrink-0" />
                              <span>{b}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      {sec.highlight && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!recallHideNotesTips) return;
                            setRevealedNoteTips((prev) => ({
                              ...prev,
                              [idx]: !prev[idx],
                            }));
                          }}
                          className={`p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/90 dark:border-amber-800/70 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200 text-left ${
                            recallHideNotesTips ? 'cursor-pointer' : 'cursor-default'
                          }`}
                        >
                          <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <span className={tipHidden ? 'blur-sm select-none' : ''}>
                            {sec.highlight}
                          </span>
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: EXAM CHEAT SHEET, COMPARISON MATRIX & MNEMONICS */}
          {activeTab === 'cheatsheet' && (
            <div className="space-y-5">
              {!studyPack.cheatSheet ? (
                <section className="bg-[#faf9f5] dark:bg-[#0f1520] border border-dashed border-stone-300 dark:border-slate-700 rounded-2xl p-8 text-center space-y-4">
                  <div className="w-11 h-11 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400 flex items-center justify-center mx-auto">
                    <Zap className="w-5 h-5" />
                  </div>
                  <div className="max-w-lg mx-auto space-y-1.5">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      Build a 1-Page Exam Cheat Sheet &amp; Mnemonics
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      Extracts catchy memory tricks (ছন্দ / acronyms), a side-by-side comparison matrix for multi-topic chapters, and top examiner traps to watch out for.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={cheatSheetLoading}
                    onClick={() => void handleGenerateCheatSheet()}
                    className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-55 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
                  >
                    {cheatSheetLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Crafting Mnemonics &amp; Matrix...</span>
                      </>
                    ) : (
                      <>
                        <Zap className="w-4 h-4" />
                        <span>Generate Cheat Sheet &amp; Mnemonics</span>
                      </>
                    )}
                  </button>
                </section>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Last-Minute Exam Cheat Sheet · {studyPack.cheatSheet.mnemonics.length} Mnemonics
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          downloadWordDocument(
                            `${studyPack.title}_Cheat_Sheet`,
                            cheatSheetToMarkdown(studyPack, studyPack.cheatSheet!)
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5 text-sky-500" />
                        <span>Cheat Sheet .DOC</span>
                      </button>
                      <button
                        type="button"
                        disabled={cheatSheetLoading}
                        onClick={() => void handleGenerateCheatSheet()}
                        className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-xs font-semibold text-teal-700 dark:text-teal-400 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${cheatSheetLoading ? 'animate-spin' : ''}`}
                        />
                        <span>Refresh</span>
                      </button>
                    </div>
                  </div>

                  {/* Mnemonics Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {studyPack.cheatSheet.mnemonics.map((m, idx) => (
                      <div
                        key={idx}
                        className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 space-y-2"
                      >
                        <div className="text-xs font-bold text-teal-700 dark:text-teal-400">
                          {idx + 1}. {m.title}
                        </div>
                        <div className="p-2.5 rounded-xl bg-white dark:bg-[#111622] border border-stone-200/80 dark:border-slate-800 text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                          {m.trick}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {m.meaning}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* Comparison Matrix Table */}
                  {studyPack.cheatSheet.comparisonTable && (
                    <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                        <Table2 className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                        <span>{studyPack.cheatSheet.comparisonTable.title}</span>
                      </div>
                      <div className="overflow-x-auto rounded-xl border border-stone-200 dark:border-slate-800">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-stone-100 dark:bg-[#111827] text-slate-700 dark:text-slate-200">
                            <tr>
                              {studyPack.cheatSheet.comparisonTable.columns.map((col, ci) => (
                                <th key={ci} className="px-3.5 py-2.5 font-bold whitespace-nowrap">
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-stone-200 dark:divide-slate-800 bg-white dark:bg-[#111622]">
                            {studyPack.cheatSheet.comparisonTable.rows.map((row, ri) => (
                              <tr key={ri}>
                                {row.map((cell, ci) => (
                                  <td
                                    key={ci}
                                    className={`px-3.5 py-2.5 leading-snug ${
                                      ci === 0
                                        ? 'font-semibold text-slate-900 dark:text-white'
                                        : 'text-slate-700 dark:text-slate-300'
                                    }`}
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Common Exam Traps */}
                  {studyPack.cheatSheet.commonTraps.length > 0 && (
                    <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                        <AlertTriangle className="w-4 h-4" />
                        <span>High-Frequency Exam Traps</span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {studyPack.cheatSheet.commonTraps.map((trap, ti) => (
                          <div
                            key={ti}
                            className="p-3 rounded-xl bg-white dark:bg-[#111622] border border-stone-200/80 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-200 leading-relaxed flex items-start gap-2.5"
                          >
                            <span className="font-mono font-bold text-rose-600 dark:text-rose-400 shrink-0 tabular-nums">
                              0{ti + 1}.
                            </span>
                            <span>{trap}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: PRO-MAX EXAM ARENA & SPACED-REPETITION FLASHCARDS */}
          {activeTab === 'quiz' && (
            <div className="space-y-4">
              {/* Separate Difficulty Question Sets Switcher */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {(['mixed', 'easy', 'medium', 'hard'] as StudyDifficulty[]).map((tier) => {
                  const meta = DIFFICULTY_META[tier];
                  const tierQuestions = difficultySets[tier] || [];
                  const hasSet = tierQuestions.length > 0;
                  const isActiveTier = viewedDifficulty === tier;

                  return (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => handleSelectDifficultyTab(tier)}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        isActiveTier
                          ? `${meta.activeBorder} bg-white dark:bg-[#111827] ring-1 ring-teal-500/20`
                          : 'border-stone-200 dark:border-slate-800 bg-[#faf9f5] dark:bg-[#0f1520] hover:border-teal-500/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          {meta.shortLabel}
                        </span>
                        <span
                          className={`text-[11px] font-mono font-bold tabular-nums ${
                            hasSet
                              ? 'text-teal-700 dark:text-teal-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {hasSet ? `${tierQuestions.length} Qs` : '+ Create'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-1">
                        {meta.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Exam Arena Control Bar */}
              <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 p-1 bg-stone-200/70 dark:bg-slate-900 rounded-xl">
                      <button
                        type="button"
                        onClick={() => setQuizSubMode('mcq')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                          quizSubMode === 'mcq'
                            ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        MCQ Arena ({activeSetMcqs.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuizSubMode('flashcards')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                          quizSubMode === 'flashcards'
                            ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Flashcards ({studyPack.flashcards.length})
                      </button>
                    </div>

                    {quizSubMode === 'mcq' && activeSetMcqs.length > 0 && (
                      <>
                        {/* Focus vs Paper View */}
                        <div className="flex items-center gap-1 p-1 bg-stone-200/70 dark:bg-slate-900 rounded-xl">
                          <button
                            type="button"
                            onClick={() => setQuizLayoutMode('focus')}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap ${
                              quizLayoutMode === 'focus'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Focus 1-by-1
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuizLayoutMode('paper')}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap ${
                              quizLayoutMode === 'paper'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Full Paper
                          </button>
                        </div>

                        {/* Instant Check vs CBT Exam */}
                        <div className="flex items-center gap-1 p-1 bg-stone-200/70 dark:bg-slate-900 rounded-xl">
                          <button
                            type="button"
                            onClick={() => {
                              setCheckingMode('instant');
                              setSubmittedBySet((prev) => ({
                                ...prev,
                                [viewedDifficulty]: false,
                              }));
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap ${
                              checkingMode === 'instant'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Instant Check
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCheckingMode('exam');
                              setExamElapsedSec(0);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap ${
                              checkingMode === 'exam'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            CBT Exam
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  {quizSubMode === 'mcq' && activeSetMcqs.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2 tabular-nums">
                      {/* Negative Marking Selector */}
                      <select
                        value={negativeMarking}
                        onChange={(e) =>
                          setNegativeMarking(Number(e.target.value) as 0 | 0.25 | 0.33 | 0.5)
                        }
                        aria-label="Negative marking per wrong answer"
                        className="px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        <option value={0}>Neg: None</option>
                        <option value={0.25}>Neg: -0.25</option>
                        <option value={0.33}>Neg: -0.33</option>
                        <option value={0.5}>Neg: -0.50</option>
                      </select>

                      {checkingMode === 'exam' && (
                        <div className="flex items-center gap-1 rounded-lg bg-white dark:bg-slate-900 border border-stone-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-mono font-bold text-slate-700 dark:text-slate-200">
                          <Clock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span>
                            {useCountdown
                              ? formatDuration(countdownTotalSec - examElapsedSec)
                              : formatDuration(examElapsedSec)}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setUseCountdown((v) => !v);
                              setExamElapsedSec(0);
                            }}
                            title="Switch between Stopwatch and Countdown Timer"
                            className="ml-1 text-[10px] font-sans font-semibold text-teal-700 dark:text-teal-400 underline cursor-pointer"
                          >
                            {useCountdown ? 'Countdown' : 'Timer'}
                          </button>
                        </div>
                      )}

                      {(checkingMode === 'instant' || isCurrentSubmitted) && (
                        <div className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-stone-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200">
                          Score: {quizStats.correct}/{quizStats.total} ({quizStats.pct}%)
                          {negativeMarking > 0 && ` · Net ${quizStats.netScore}`}
                        </div>
                      )}

                      {checkingMode === 'exam' && !isCurrentSubmitted && (
                        <button
                          type="button"
                          onClick={() =>
                            setSubmittedBySet((prev) => ({
                              ...prev,
                              [viewedDifficulty]: true,
                            }))
                          }
                          className="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          Submit Exam ({quizStats.answered}/{quizStats.total})
                        </button>
                      )}

                      {activeSetMcqs.length < 100 && (
                        <button
                          type="button"
                          disabled={generating}
                          onClick={() =>
                            void handleGenerateDifficultySet(
                              viewedDifficulty,
                              Math.min(15, 100 - activeSetMcqs.length),
                              true
                            )
                          }
                          className="px-3 py-1.5 rounded-lg border border-teal-500/40 bg-teal-50/70 dark:bg-teal-950/40 hover:bg-teal-100 dark:hover:bg-teal-950/70 text-xs font-semibold text-teal-700 dark:text-teal-300 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add +{Math.min(15, 100 - activeSetMcqs.length)}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleShuffleActiveSet}
                        title="Shuffle question order"
                        className="px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Shuffle</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          downloadWordDocument(
                            `${studyPack.title}_${DIFFICULTY_META[viewedDifficulty].shortLabel.replace(/\s+/g, '_')}_Exam`,
                            examPaperToMarkdown(studyPack, activeSetMcqs, viewedDifficulty)
                          )
                        }
                        title="Export printable Exam Paper + Answer Key (.DOC)"
                        className="px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5 text-sky-500" />
                        <span className="hidden sm:inline">Exam .DOC</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => resetActiveSetProgress(viewedDifficulty)}
                        className="px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Reset</span>
                      </button>

                      <button
                        type="button"
                        disabled={generating}
                        onClick={() =>
                          void handleGenerateDifficultySet(
                            viewedDifficulty,
                            questionCount,
                            false
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-teal-700 dark:text-teal-400 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`}
                        />
                        <span>Regenerate</span>
                      </button>
                    </div>
                  ) : quizSubMode === 'flashcards' ? (
                    <div className="flex items-center gap-2.5 tabular-nums">
                      <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                        Mastered: {masteredCount} / {studyPack.flashcards.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const indices = Array.from(
                            { length: studyPack.flashcards.length },
                            (_, i) => i
                          );
                          for (let i = indices.length - 1; i > 0; i--) {
                            const j = Math.floor(Math.random() * (i + 1));
                            [indices[i], indices[j]] = [indices[j], indices[i]];
                          }
                          setDeckOrder(indices);
                          setFlashIdx(0);
                          setFlashFlipped(false);
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        <span>Shuffle Deck</span>
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* Filter & Mistake Actions Strip */}
                {quizSubMode === 'mcq' && activeSetMcqs.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-stone-200/80 dark:border-slate-800/80">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'all', label: `All (${activeSetMcqs.length})` },
                          {
                            id: 'easy',
                            label: `Easy (${performanceBreakdown.byDifficulty.easy.total})`,
                          },
                          {
                            id: 'medium',
                            label: `Medium (${performanceBreakdown.byDifficulty.medium.total})`,
                          },
                          {
                            id: 'hard',
                            label: `Hard (${performanceBreakdown.byDifficulty.hard.total})`,
                          },
                          { id: 'flagged', label: `Flagged (${flaggedCount})` },
                        ] as const
                      ).map((pill) => {
                        const active = questionFilter === pill.id;
                        return (
                          <button
                            key={pill.id}
                            type="button"
                            onClick={() => {
                              setQuestionFilter(pill.id);
                              setCurrentPage(1);
                              setFocusIndex(0);
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer tabular-nums transition-colors ${
                              active
                                ? 'bg-slate-900 dark:bg-teal-600 border-slate-900 dark:border-teal-500 text-white'
                                : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-teal-500'
                            }`}
                          >
                            {pill.label}
                          </button>
                        );
                      })}

                      {missedQuestionIds.length > 0 && !missedOnlyIds && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const nextAnswers = { ...selectedAnswers };
                              for (const id of missedQuestionIds) {
                                delete nextAnswers[id];
                              }
                              setAnswersBySet((prev) => ({
                                ...prev,
                                [viewedDifficulty]: nextAnswers,
                              }));
                              setMissedIdsBySet((prev) => ({
                                ...prev,
                                [viewedDifficulty]: missedQuestionIds,
                              }));
                              setSubmittedBySet((prev) => ({
                                ...prev,
                                [viewedDifficulty]: false,
                              }));
                              setCurrentPage(1);
                              setFocusIndex(0);
                            }}
                            className="px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[11px] font-semibold cursor-pointer"
                          >
                            Retry Missed ({missedQuestionIds.length})
                          </button>

                          <button
                            type="button"
                            onClick={handleConvertMissedToFlashcards}
                            className="px-2.5 py-1 rounded-lg border border-teal-400/50 bg-teal-50/70 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 text-[11px] font-semibold cursor-pointer"
                          >
                            + Missed to Flashcards
                          </button>
                        </>
                      )}

                      {missedOnlyIds && (
                        <button
                          type="button"
                          onClick={() =>
                            setMissedIdsBySet((prev) => ({
                              ...prev,
                              [viewedDifficulty]: null,
                            }))
                          }
                          className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 cursor-pointer flex items-center gap-1"
                        >
                          <span>Missed Only ({missedOnlyIds.length})</span>
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {quizLayoutMode === 'paper' && displayedMcqs.length > 8 && (
                      <button
                        type="button"
                        onClick={() => setShowPaperNavigator((v) => !v)}
                        className="px-2.5 py-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:border-teal-500 cursor-pointer"
                      >
                        {showPaperNavigator
                          ? 'Hide Navigator'
                          : `Question Grid (${displayedMcqs.length})`}
                      </button>
                    )}

                    {quizLayoutMode === 'focus' && (
                      <span className="hidden md:inline text-[11px] text-slate-400 font-mono">
                        Keys: 1–4 / A–D Answer · ←/→ Move · H Hint · F Flag
                      </span>
                    )}
                  </div>
                )}

                {missedAddedToast && (
                  <div className="px-3 py-2 rounded-lg bg-teal-50 dark:bg-teal-950/50 border border-teal-300 dark:border-teal-700 text-xs font-medium text-teal-800 dark:text-teal-200">
                    {missedAddedToast}
                  </div>
                )}
              </div>

              {/* Performance Analytics Card */}
              {quizSubMode === 'mcq' &&
                activeSetMcqs.length > 0 &&
                (isCurrentSubmitted ||
                  (checkingMode === 'instant' && quizStats.answered >= 3)) && (
                  <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                        <BarChart3 className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                        <span>
                          Performance Diagnostic · {DIFFICULTY_META[viewedDifficulty].shortLabel}
                        </span>
                      </div>
                      <div className="text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                        Accuracy: <strong>{quizStats.pct}%</strong> ({quizStats.correct}/
                        {quizStats.answered || quizStats.total})
                        {negativeMarking > 0 ? ` · Net Score ${quizStats.netScore}` : ''}
                        {checkingMode === 'exam' ? ` · Time ${formatDuration(examElapsedSec)}` : ''}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          By Difficulty
                        </div>
                        {(['easy', 'medium', 'hard'] as const).map((d) => {
                          const stat = performanceBreakdown.byDifficulty[d];
                          if (stat.total === 0) return null;
                          const pct =
                            stat.answered > 0
                              ? Math.round((stat.correct / stat.answered) * 100)
                              : 0;
                          return (
                            <div key={d} className="space-y-1">
                              <div className="flex justify-between text-[11px] tabular-nums">
                                <span className="capitalize font-semibold text-slate-700 dark:text-slate-300">
                                  {d} ({stat.correct}/{stat.answered || stat.total})
                                </span>
                                <span className="font-mono text-slate-500 dark:text-slate-400">
                                  {stat.answered > 0 ? `${pct}%` : 'Not attempted'}
                                </span>
                              </div>
                              <div className="h-1.5 rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className={`h-full ${
                                    d === 'easy'
                                      ? 'bg-emerald-500'
                                      : d === 'medium'
                                      ? 'bg-sky-500'
                                      : 'bg-rose-500'
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Topics Breakdown
                          </span>
                          {performanceBreakdown.weakestTopic && (
                            <span className="text-rose-600 dark:text-rose-400 font-semibold">
                              Review: {performanceBreakdown.weakestTopic.topic}
                            </span>
                          )}
                        </div>
                        {performanceBreakdown.topTopics.map((t) => {
                          const pct =
                            t.answered > 0 ? Math.round((t.correct / t.answered) * 100) : 0;
                          return (
                            <div key={t.topic} className="space-y-1">
                              <div className="flex justify-between gap-2 text-[11px] tabular-nums">
                                <span className="font-medium text-slate-700 dark:text-slate-300 truncate">
                                  {t.topic}
                                </span>
                                <span className="font-mono text-slate-500 dark:text-slate-400 shrink-0">
                                  {t.correct}/{t.answered || t.total} (
                                  {t.answered > 0 ? `${pct}%` : '—'})
                                </span>
                              </div>
                              <div className="h-1.5 rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full bg-teal-600 dark:bg-teal-400"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

              {/* Empty Difficulty Set CTA */}
              {quizSubMode === 'mcq' && activeSetMcqs.length === 0 ? (
                <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-dashed border-stone-300 dark:border-slate-700 rounded-2xl p-8 text-center space-y-4">
                  <div className="max-w-lg mx-auto space-y-1.5">
                    <div className="text-xs font-bold uppercase tracking-wider text-teal-700 dark:text-teal-400">
                      {DIFFICULTY_META[viewedDifficulty].label}
                    </div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white pt-1">
                      No {DIFFICULTY_META[viewedDifficulty].shortLabel} Created Yet
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {DIFFICULTY_META[viewedDifficulty].subtitle}. Build this set independently without losing your existing notes or other difficulty sets.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {[10, 15, 25, 50, 100].map((cnt) => (
                      <button
                        key={cnt}
                        type="button"
                        disabled={generating}
                        onClick={() =>
                          void handleGenerateDifficultySet(viewedDifficulty, cnt, false)
                        }
                        className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer tabular-nums"
                      >
                        Generate {cnt} {DIFFICULTY_META[viewedDifficulty].shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
              ) : quizSubMode === 'mcq' ? (
                displayedMcqs.length === 0 ? (
                  <div className="p-8 text-center rounded-2xl border border-stone-200 dark:border-slate-800 bg-[#faf9f5] dark:bg-[#0f1520] text-xs text-slate-500 space-y-2">
                    <p>No questions match the current filter.</p>
                    <button
                      type="button"
                      onClick={() => setQuestionFilter('all')}
                      className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-semibold cursor-pointer"
                    >
                      Show All Questions
                    </button>
                  </div>
                ) : quizLayoutMode === 'focus' ? (
                  /* TWO-ZONE CBT FOCUS ARENA: 70% Question Stage + 30% Live OMR Question Palette */
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    <div className="lg:col-span-8 space-y-4">
                      {renderMcqCard(
                        displayedMcqs[safeFocusIdx],
                        safeFocusIdx,
                        displayedMcqs.length
                      )}

                      <div className="flex items-center justify-between gap-3 bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-xl px-4 py-3 tabular-nums">
                        <button
                          type="button"
                          disabled={safeFocusIdx <= 0}
                          onClick={() => setFocusIndex((i) => Math.max(0, i - 1))}
                          className="px-3.5 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Previous</span>
                        </button>

                        <span className="text-xs font-mono font-bold text-slate-600 dark:text-slate-300">
                          Question {safeFocusIdx + 1} of {displayedMcqs.length}
                        </span>

                        <button
                          type="button"
                          disabled={safeFocusIdx >= displayedMcqs.length - 1}
                          onClick={() =>
                            setFocusIndex((i) => Math.min(displayedMcqs.length - 1, i + 1))
                          }
                          className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* OMR Live Question Palette Deck */}
                    <aside className="lg:col-span-4 bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 lg:sticky lg:top-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          OMR Question Palette
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {quizStats.answered}/{activeSetMcqs.length} Done
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1.5 max-h-[320px] overflow-y-auto pr-1">
                        {displayedMcqs.map((q, idx) => {
                          const ans = selectedAnswers[q.id];
                          const answered = ans !== undefined;
                          const showResult =
                            checkingMode === 'instant' ? answered : isCurrentSubmitted;
                          const isRight = answered && ans === q.correctIndex;
                          const isFlagged = !!flaggedQuestions[q.id];
                          const isCurrent = idx === safeFocusIdx;

                          let tileStyle =
                            'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-600 dark:text-slate-300';
                          if (showResult && answered) {
                            tileStyle = isRight
                              ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                              : 'border-rose-500 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300';
                          } else if (answered) {
                            tileStyle =
                              'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300';
                          }

                          return (
                            <button
                              key={q.id}
                              type="button"
                              onClick={() => setFocusIndex(idx)}
                              className={`relative w-8 h-8 rounded-lg border text-[11px] font-mono font-bold tabular-nums cursor-pointer hover:border-teal-500 ${tileStyle} ${
                                isCurrent ? 'ring-2 ring-teal-500 ring-offset-1 dark:ring-offset-[#0f1520]' : ''
                              }`}
                            >
                              {idx + 1}
                              {isFlagged && (
                                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-500" />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-stone-200/80 dark:border-slate-800">
                        <span>Answered: {quizStats.answered}</span>
                        <span>Remaining: {Math.max(0, quizStats.total - quizStats.answered)}</span>
                        <span>Flagged: {flaggedCount}</span>
                      </div>
                    </aside>
                  </div>
                ) : (
                  /* FULL PAPER MODE (with optional Question Grid + 20/page pagination) */
                  <div className="space-y-4">
                    {showPaperNavigator && (
                      <div className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            Jump to Question (1–{displayedMcqs.length})
                          </span>
                          <span>Green = Correct · Red = Wrong · Dot = Flagged</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {displayedMcqs.map((q, idx) => {
                            const ans = selectedAnswers[q.id];
                            const answered = ans !== undefined;
                            const showResult =
                              checkingMode === 'instant' ? answered : isCurrentSubmitted;
                            const isRight = answered && ans === q.correctIndex;
                            const isFlagged = !!flaggedQuestions[q.id];

                            let tileStyle =
                              'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-600 dark:text-slate-300';
                            if (showResult && answered) {
                              tileStyle = isRight
                                ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'border-rose-500 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300';
                            } else if (answered) {
                              tileStyle =
                                'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300';
                            }

                            return (
                              <button
                                key={q.id}
                                type="button"
                                onClick={() => jumpToQuestionIndex(idx)}
                                className={`relative w-8 h-8 rounded-lg border text-[11px] font-mono font-bold tabular-nums cursor-pointer hover:border-teal-500 ${tileStyle}`}
                              >
                                {idx + 1}
                                {isFlagged && (
                                  <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-500" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {displayedMcqs.length > PAGE_SIZE && (
                      <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 text-xs tabular-nums">
                        <span className="text-slate-600 dark:text-slate-300 font-medium">
                          Showing {(safePage - 1) * PAGE_SIZE + 1}–
                          {Math.min(safePage * PAGE_SIZE, displayedMcqs.length)} of{' '}
                          {displayedMcqs.length} questions
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={safePage <= 1}
                            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                            className="px-2.5 py-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 font-semibold cursor-pointer flex items-center gap-1"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                            <span>Prev</span>
                          </button>
                          <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                            {safePage} / {totalPages}
                          </span>
                          <button
                            type="button"
                            disabled={safePage >= totalPages}
                            onClick={() =>
                              setCurrentPage((p) => Math.min(totalPages, p + 1))
                            }
                            className="px-2.5 py-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 font-semibold cursor-pointer flex items-center gap-1"
                          >
                            <span>Next</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}

                    {paginatedMcqs.map((q, localIdx) => {
                      const globalIdx = (safePage - 1) * PAGE_SIZE + localIdx;
                      return renderMcqCard(q, globalIdx, displayedMcqs.length);
                    })}

                    {displayedMcqs.length > PAGE_SIZE && (
                      <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 text-xs tabular-nums">
                        <span className="text-slate-600 dark:text-slate-300 font-medium">
                          Page {safePage} of {totalPages}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={safePage <= 1}
                            onClick={() => {
                              setCurrentPage((p) => Math.max(1, p - 1));
                              window.scrollTo({ top: 240, behavior: 'smooth' });
                            }}
                            className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 font-semibold cursor-pointer flex items-center gap-1"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                            <span>Prev Page</span>
                          </button>
                          <button
                            type="button"
                            disabled={safePage >= totalPages}
                            onClick={() => {
                              setCurrentPage((p) => Math.min(totalPages, p + 1));
                              window.scrollTo({ top: 240, behavior: 'smooth' });
                            }}
                            className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 font-semibold cursor-pointer flex items-center gap-1"
                          >
                            <span>Next Page</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              ) : studyPack.flashcards.length === 0 ? (
                <div className="p-8 text-center rounded-2xl border border-stone-200 dark:border-slate-800 bg-[#faf9f5] dark:bg-[#0f1520] text-xs text-slate-500">
                  No flashcards generated for this pack yet. Click Regenerate Pack to create flashcards.
                </div>
              ) : (
                /* SPACED-REPETITION ACTIVE-RECALL FLASHCARDS */
                <div className="max-w-2xl mx-auto space-y-4">
                  {(() => {
                    const safeSlot = Math.min(flashIdx, effectiveCardOrder.length - 1);
                    const realIdx = effectiveCardOrder[safeSlot] ?? 0;
                    const card = studyPack.flashcards[realIdx];
                    const rating = cardRatings[realIdx];

                    return (
                      <>
                        <button
                          type="button"
                          onClick={() => setFlashFlipped((f) => !f)}
                          className="w-full min-h-[250px] rounded-2xl border border-stone-200 dark:border-slate-700 bg-[#faf9f5] dark:bg-[#0f1520] hover:border-teal-500 p-6 sm:p-8 flex flex-col justify-between text-left transition-colors cursor-pointer shadow-sm"
                        >
                          <div className="flex items-center justify-between text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                            <span>
                              Card {safeSlot + 1} / {effectiveCardOrder.length}
                              {rating ? ` · ${rating.toUpperCase()}` : ''}
                            </span>
                            <span className="text-teal-700 dark:text-teal-400 font-semibold">
                              {flashFlipped ? 'Answer Side' : 'Prompt Side — Space/Tap to Flip'}
                            </span>
                          </div>

                          <div className="my-6 text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-relaxed">
                            {flashFlipped ? card.back : card.front}
                          </div>

                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              {flashFlipped
                                ? 'Rate recall confidence below or flip back'
                                : 'Click anywhere or press Space to reveal answer'}
                            </span>
                            <span className="font-mono hidden sm:inline">← / → Navigate</span>
                          </div>
                        </button>

                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <button
                            type="button"
                            disabled={safeSlot === 0}
                            onClick={() => {
                              setFlashIdx((i) => Math.max(0, i - 1));
                              setFlashFlipped(false);
                            }}
                            className="px-3.5 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                            <span>Prev</span>
                          </button>

                          <div className="flex items-center gap-1.5">
                            {(
                              [
                                {
                                  id: 'again',
                                  label: 'Again',
                                  style:
                                    rating === 'again'
                                      ? 'bg-rose-600 border-rose-500 text-white'
                                      : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-rose-700 dark:text-rose-300 hover:border-rose-500',
                                },
                                {
                                  id: 'good',
                                  label: 'Good',
                                  style:
                                    rating === 'good'
                                      ? 'bg-sky-600 border-sky-500 text-white'
                                      : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-sky-700 dark:text-sky-300 hover:border-sky-500',
                                },
                                {
                                  id: 'mastered',
                                  label: 'Mastered',
                                  style:
                                    rating === 'mastered'
                                      ? 'bg-emerald-600 border-emerald-500 text-white'
                                      : 'bg-white dark:bg-[#111622] border-stone-200 dark:border-slate-700 text-emerald-700 dark:text-emerald-300 hover:border-emerald-500',
                                },
                              ] as const
                            ).map((btn) => (
                              <button
                                key={btn.id}
                                type="button"
                                onClick={() => {
                                  setCardRatings((prev) => ({
                                    ...prev,
                                    [realIdx]: btn.id,
                                  }));
                                  if (safeSlot < effectiveCardOrder.length - 1) {
                                    setFlashIdx((i) => i + 1);
                                    setFlashFlipped(false);
                                  }
                                }}
                                className={`px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${btn.style}`}
                              >
                                {btn.label}
                              </button>
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={safeSlot >= effectiveCardOrder.length - 1}
                            onClick={() => {
                              setFlashIdx((i) =>
                                Math.min(effectiveCardOrder.length - 1, i + 1)
                              );
                              setFlashFlipped(false);
                            }}
                            className="px-3.5 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] disabled:opacity-40 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>Next</span>
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
