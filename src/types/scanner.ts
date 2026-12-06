export type ScanFilter =
  | 'original'
  | 'magic'
  | 'bw'
  | 'clear'
  | 'grayscale'
  | 'deshadow';

export type DocCategory = 'All' | 'Receipts' | 'ID Cards' | 'Contracts' | 'Notes';

export type AppLanguage = 'en' | 'bn';

export interface Point {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface SignatureOverlay {
  id: string;
  dataUrl: string;
  x: number; // normalized center X (0..1)
  y: number; // normalized center Y (0..1)
  width: number; // normalized width (0..1)
  height: number; // normalized height (0..1)
  rotation?: number; // degrees
}

export interface BrushStroke {
  id: string;
  tool: 'erase' | 'redact' | 'highlight';
  points: Point[];
  size: number; // normalized relative width (e.g., 0.025)
}

export interface TextAnnotation {
  id: string;
  text: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  fontSize: number; // relative 14..42
  color: string;
}

export interface WatermarkConfig {
  enabled: boolean;
  text: string;
  color: string;
  opacity: number; // 0.05..0.6
  fontSize: number; // relative scale 18..56
  layout: 'diagonal' | 'center';
}

export interface ScannedPage {
  id: string;
  originalUrl: string;
  croppedUrl: string;
  processedUrl: string;
  corners: [Point, Point, Point, Point]; // [NW, NE, SE, SW]
  rotation: number; // 0 | 90 | 180 | 270
  filter: ScanFilter;
  brightness: number; // -50..50
  contrast: number; // -50..50
  sharpness?: number; // 0..100
  signatures: SignatureOverlay[];
  brushStrokes?: BrushStroke[];
  textAnnotations?: TextAnnotation[];
  watermark: WatermarkConfig;
  ocrText?: string;
  width: number;
  height: number;
}

export interface StudyNoteSection {
  heading: string;
  bullets: string[];
  highlight?: string;
}

export interface StudyKeyTerm {
  term: string;
  definition: string;
}

export interface StudyFlashcard {
  front: string;
  back: string;
}

export type StudyDifficulty = 'mixed' | 'easy' | 'medium' | 'hard';

export type StudyQuestionStyle =
  | 'recall'
  | 'concept'
  | 'assertion'
  | 'exception'
  | 'scenario';

export interface StudyMcqQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  difficulty: 'easy' | 'medium' | 'hard';
  topic: string;
  questionType?: StudyQuestionStyle;
  hint?: string;
  aiDeepDive?: string;
}

export interface StudyCheatSheet {
  mnemonics: Array<{ title: string; trick: string; meaning: string }>;
  comparisonTable?: {
    title: string;
    columns: string[];
    rows: string[][];
  };
  commonTraps: string[];
  generatedAt: number;
}

export interface StudyPack {
  title: string;
  subject: string;
  language?: string;
  overview: string;
  keyTakeaways: string[];
  organizedNotes: StudyNoteSection[];
  keyTerms: StudyKeyTerm[];
  flashcards: StudyFlashcard[];
  mcqs: StudyMcqQuestion[];
  activeDifficulty?: StudyDifficulty;
  difficultySets?: Partial<Record<StudyDifficulty, StudyMcqQuestion[]>>;
  cheatSheet?: StudyCheatSheet;
  generatedAt: number;
}

export interface ScanDocument {
  id: string;
  title: string;
  category: Exclude<DocCategory, 'All'>;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
  pages: ScannedPage[];
  isIdCard?: boolean;
  receiptTotal?: string;
  cloudSynced?: boolean;
  studyPack?: StudyPack;
}

export interface SavedSignature {
  id: string;
  dataUrl: string;
  createdAt: number;
}

export interface QrScanRecord {
  id: string;
  content: string;
  createdAt: number;
}

export type ActiveView = 'documents' | 'tools' | 'ocr' | 'study' | 'id-sign' | 'trash';
