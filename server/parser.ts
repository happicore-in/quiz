export type ExtractionStatus = 'extracted' | 'needs_review' | 'incomplete' | 'duplicate';

export interface ParsedQuestionItem {
  questionNumber: number;
  originalText: string;
  englishTranslation: string | null;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  explanation: string | null;
  difficulty: string | null;
  sectionLabel: string | null;
  pageNumber?: number | null;
  rawSourceText?: string;
  extractionProvider?: 'pdfjs' | 'tesseract' | 'gemini' | 'paste';
  extractionStatus?: ExtractionStatus;
  flaggedIssues: string[];
}

export interface ParsedAnswerItem {
  questionNumber: number;
  answer: 'A' | 'B' | 'C' | 'D' | null;
  rawAnswer: string;
  conflictNote: string | null;
  sectionLabel?: string | null;
  isDuplicate?: boolean;
  isConflicting?: boolean;
  isUnrecognized?: boolean;
}

export interface AnswerMatchRow {
  questionNumber: number;
  sectionLabel: string | null;
  parsedAnswer: 'A' | 'B' | 'C' | 'D' | null;
  rawAnswer: string | null;
  status: 'matched' | 'missing' | 'duplicate' | 'conflicting' | 'unrecognized';
  conflictNote: string | null;
  needsReview: boolean;
}

export interface AnswerMatchSummary {
  totalQuestions: number;
  totalKeyEntries: number;
  matchedCount: number;
  missingCount: number;
  extraCount: number;
  duplicateCount: number;
  conflictingCount: number;
  unrecognizedCount: number;
  extraEntries: ParsedAnswerItem[];
}

const DEVANAGARI_DIGIT_MAP: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

const DEVANAGARI_OPTION_MAP: Record<string, 'A' | 'B' | 'C' | 'D'> = {
  क: 'A',
  ख: 'B',
  ग: 'C',
  घ: 'D',
  अ: 'A',
  ब: 'B',
  स: 'C',
  द: 'D',
};

export function toAsciiDigits(input: string): string {
  return input.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGIT_MAP[ch] ?? ch);
}

/**
 * Pure Unicode-safe normalized question hash shared by SQLite (`server/db.ts`),
 * Google Docs sync (`server/googleDocs.ts`), and Firestore (`api/_lib/*`).
 */
export function normalizeQuestionHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
    .slice(0, 240);
}

const PAGE_MARKER_REGEX = /^\[\[PAGE:(\d+)\]\]$/;

const EXPLICIT_SECTION_REGEX =
  /^(?:SECTION|PART|UNIT|SUBJECT|MODULE|खंड|खण्ड|भाग|विषय)\s*[-–—:.]?\s*([A-Z0-9IVXकखगघ]{0,6})\s*(?:[-–—:.()]+\s*)?(.*)$/i;

const STANDALONE_SUBJECT_HEADER_REGEX =
  /^(?:Physics|Chemistry|Biology|Mathematics|Maths|Indian\s+Polity|Polity|History|Indian\s+History|Modern\s+History|Ancient\s+History|Geography|Indian\s+Geography|Economics|Economy|Computer\s+Science|Computer\s+Awareness|General\s+English|English(?:\s+Language)?|Hindi(?:\s+Language)?|General\s+Hindi|Reasoning|Logical\s+Reasoning|General\s+Intelligence|General\s+Knowledge|General\s+Awareness|Current\s+Affairs|General\s+Science|Quantitative\s+Aptitude|भौतिक\s*विज्ञान|रसायन\s*विज्ञान|जीव\s*विज्ञान|गणित|इतिहास|भूगोल|भारतीय\s*राजव्यवस्था|राजव्यवस्था|अर्थशास्त्र|सामान्य\s*विज्ञान|सामान्य\s*ज्ञान|हिंदी|सामान्य\s*हिंदी|अंग्रेजी|तर्कशक्ति)(?:\s*[-–—:(].{0,35})?$/i;

// Explicit prefixed question start: Q1., Q.1, Q 1., Q.No. 1, Que 1, Question 1:, प्रश्न 1., प्रश्न संख्या 1., प्र. 1., प्र.सं. 1.
const EXPLICIT_Q_START_REGEX =
  /^(?:Q(?:ue(?:stion)?)?\.?\s*(?:No\.?)?\s*[-–—]?\s*|प्रश्न\s*(?:संख्या|सं\.?)?\s*[-–—:.]?\s*|प्र\.?\s*(?:सं\.?)?\s*[-–—:.]?\s*)([0-9०-९]{1,4})\s*(?:[.):\-–—\]]\s*|\s+)(.*)$/i;

// Numeric-only question start: "1. Question", "1) Question", "1: Question", "[1] Question", "(1) Question", "१. प्रश्न", "1. प्रश्न ..."
// Strictly rejects decimal numbers like "1.5" or "2.45" by requiring whitespace or non-digit after "."
const NUMERIC_Q_START_REGEX =
  /^(?:([0-9०-९]{1,4})\s*(?:\.(?!\d)\s*|[):\-–—\]]\s*)|[(\[]([0-9०-९]{1,4})[)\]]\s+)(.*)$/;

const STATEMENT_OR_LIST_CUE_REGEX =
  /\b(?:consider\s+the\s+following|following\s+statements?|following\s+pairs?|match\s+(?:list|the\s+following|column)|list\s*[-–—]?\s*[i1]|column\s*[-–—]?\s*[i1]|statements?\s*:|arranged?\s+in|chronological\s+order|assertion\s*\(?a\)?|reason\s*\(?r\)?)\b|निम्नलिखित\s*(?:कथन|कथनों|युग्मों|सूची|जोड़े)|सुमेलित\s*कीजिए|सूची\s*[-–—]?\s*[1I१]|अभिकथन|कथन\s*\(?[Aअक]\)?/i;

const OPTION_CUE_REGEX =
  /\b(?:which\s+of\s+the\s+above|select\s+the\s+correct|choose\s+the\s+correct|correct\s+(?:code|answer|option|combination)|codes?\s*:|options?\s*:)\b|उपर्युक्त\s+में\s+से|सही\s+(?:कूट|उत्तर|विकल्प)|कूट\s*:/i;

const EXPLICIT_LETTER_OPTION_DETECT_REGEX =
  /(?:^|[\s\n|;])(?:\([A-Da-dकखगघअसदब]\)|\[[A-Da-dकखगघअसदब]\]|[A-Da-dकखगघअसदब][).:])(?:\s|\S)/;

export function detectSectionHeading(line: string): string | null {
  const trimmed = line.trim().replace(/^#+\s*/, '').replace(/^\*+|\*+$/g, '').trim();
  if (!trimmed || trimmed.length > 80) return null;
  if (EXPLICIT_Q_START_REGEX.test(trimmed)) return null;
  if (NUMERIC_Q_START_REGEX.test(trimmed)) return null;
  if (/^(?:[(\[]?[A-Da-dकखगघअसदब][)\].:\-])/.test(trimmed)) return null;
  if (trimmed.endsWith('?')) return null;

  if (EXPLICIT_SECTION_REGEX.test(trimmed)) {
    return trimmed;
  }
  if (STANDALONE_SUBJECT_HEADER_REGEX.test(trimmed)) {
    return trimmed;
  }
  return null;
}

interface OptionMarker {
  key: 'A' | 'B' | 'C' | 'D';
  style: string;
  index: number;
  end: number;
  atLineStart: boolean;
}

function isFalsePositiveOptionMarker(text: string, markerIndex: number, rawToken: string, key: 'A' | 'B' | 'C' | 'D'): boolean {
  const before = text.slice(Math.max(0, markerIndex - 32), markerIndex);
  const after = text.slice(markerIndex + rawToken.length, markerIndex + rawToken.length + 12);

  // Exclude Assertion (A): / अभिकथन (A): / कथन (A): / Reason (R)
  if (key === 'A' && /(?:assertion|अभिकथन|कथन|statement|vitamin|group|section|part|class|type|list|column|grade|option|set|block|point|vertex|angle|side|matrix|vector|force)\s*$/i.test(before)) {
    return true;
  }
  if (/(?:vitamin|group|section|part|class|type|list|column|grade|option|set|block|point|vertex|angle|side|matrix|vector)\s*$/i.test(before)) {
    return true;
  }

  // Exclude function calls like f(a), P(A), sin(a)
  if (/\([A-Da-d]\)/.test(rawToken) && /[A-Za-z0-9_]$/.test(before)) {
    return true;
  }

  // Exclude abbreviations like U.S.A., B.C., A.D., P.A., M.A., B.A. when matching "A." / "B." / "C." / "D."
  if (/^[A-Da-d]\.$/.test(rawToken.trim())) {
    if (/[A-Za-z]\.$/.test(before)) return true;
    if (/^[A-Za-z]\./.test(after.trim())) return true;
  }

  // Exclude chemical/math variables like "a:b" or "A:B" ratios when matching "A:"
  if (/^[A-Da-d]:$/.test(rawToken.trim()) && /^[A-Za-z0-9]/.test(after)) {
    return true;
  }

  return false;
}

function findLetterOptionMarkers(text: string): OptionMarker[] {
  const markers: OptionMarker[] = [];

  // Match all Latin A-D / a-d and Hindi क-घ / अ-द option markers:
  // (A), (a), [A], A), a), A., a., A:, (क), क), क., क:, (अ), अ), अ.
  // Allow optional whitespace after the marker so "(A)Volt" or "(क)मुंबई" are captured!
  const regex =
    /(?:^|[\n\r\t|;]|[ ]+|(?<=[^\sA-Za-z0-9_(]))(?:\(([A-Da-dकखगघअसदब])\)|\[([A-Da-dकखगघअसदब])\]|([A-Da-dकखगघअसदब])(\)|\.|:))(?:[ \t]*)/gm;

  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const full = m[0];
    const leadLen = full.length - full.trimStart().length;
    // Strip leading separator if matched (|, ;)
    let tokenOffset = leadLen;
    while (tokenOffset < full.length && (full[tokenOffset] === '|' || full[tokenOffset] === ';')) {
      tokenOffset++;
    }
    while (tokenOffset < full.length && (full[tokenOffset] === ' ' || full[tokenOffset] === '\t')) {
      tokenOffset++;
    }

    const markerStart = m.index + tokenOffset;
    const markerEnd = m.index + full.length;
    const rawChar = m[1] || m[2] || m[3];
    if (!rawChar) continue;

    const rawToken = text.slice(markerStart, markerEnd).trim();
    const isParen = Boolean(m[1]);
    const isBracket = Boolean(m[2]);
    const punct = m[4] || '';

    // For bare "A." / "a." / "A)" / "a)" / "A:" NOT at line start, require preceding whitespace or delimiter
    const prevChar = markerStart > 0 ? text[markerStart - 1] : '\n';
    const atLineStart =
      markerStart === 0 ||
      prevChar === '\n' ||
      prevChar === '\r' ||
      text.slice(0, markerStart).split('\n').pop()?.trim() === '';

    if (!isParen && !isBracket) {
      if (!atLineStart && !/[\s|;,]/.test(prevChar)) {
        continue;
      }
      // For "a." or "A." inline (not at line start), require at least one space after "." to avoid filenames/decimals
      if (punct === '.' && !/[ \t]/.test(text[markerStart + 2] ?? '') && !atLineStart) {
        continue;
      }
      // For lowercase a./b./c./d. or a)/b)/c)/d), avoid matching plain words if no space after "."
      if ((punct === '.' || punct === ':') && /[a-d]/.test(rawChar) && !/[ \t\n]/.test(text[markerStart + 2] ?? '')) {
        continue;
      }
    }

    const key = DEVANAGARI_OPTION_MAP[rawChar] ?? (rawChar.toUpperCase() as 'A' | 'B' | 'C' | 'D');

    if (isFalsePositiveOptionMarker(text, markerStart, rawToken, key)) {
      continue;
    }

    // Determine style family for consistency scoring
    let scriptGroup = 'latin_upper';
    if (/[a-d]/.test(rawChar)) scriptGroup = 'latin_lower';
    else if (/[कखगघ]/.test(rawChar)) scriptGroup = 'hindi_ka';
    else if (/[असदब]/.test(rawChar)) scriptGroup = 'hindi_a';

    const delimGroup = isParen ? 'paren' : isBracket ? 'bracket' : punct === ')' ? 'rparen' : punct === '.' ? 'dot' : 'colon';
    const style = `${scriptGroup}_${delimGroup}`;

    markers.push({
      key,
      style,
      index: markerStart,
      end: markerEnd,
      atLineStart,
    });
  }

  return markers;
}

function findNumericOptionMarkers(text: string): OptionMarker[] {
  const markers: OptionMarker[] = [];
  const numMap: Record<string, 'A' | 'B' | 'C' | 'D'> = {
    '1': 'A',
    '2': 'B',
    '3': 'C',
    '4': 'D',
    '१': 'A',
    '२': 'B',
    '३': 'C',
    '४': 'D',
  };

  // Match (1)-(4), (१)-(४), [1]-[4], 1)-4), १)-४), and line-start 1.-4. / १.-४.
  const regex =
    /(?:^|[\n\r\t|;]|[ ]+|(?<=[^\sA-Za-z0-9_(]))(?:\(([1-4१-४])\)|\[([1-4१-४])\]|([1-4१-४])(\)|\.|:))(?:[ \t]*)/gm;

  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const full = m[0];
    let tokenOffset = 0;
    while (tokenOffset < full.length && /[\s|;]/.test(full[tokenOffset])) {
      tokenOffset++;
    }
    const markerStart = m.index + tokenOffset;
    const markerEnd = m.index + full.length;
    const rawDigit = m[1] || m[2] || m[3];
    if (!rawDigit || !numMap[rawDigit]) continue;

    const isParen = Boolean(m[1]);
    const isBracket = Boolean(m[2]);
    const punct = m[4] || '';
    const prevChar = markerStart > 0 ? text[markerStart - 1] : '\n';
    const atLineStart =
      markerStart === 0 ||
      prevChar === '\n' ||
      prevChar === '\r' ||
      text.slice(0, markerStart).split('\n').pop()?.trim() === '';

    if (!isParen && !isBracket && !atLineStart && !/[\s|;,]/.test(prevChar)) {
      continue;
    }

    // Avoid matching decimals like "1.5" or "2.0"
    if (punct === '.' && /\d/.test(text[markerStart + 2] ?? '')) {
      continue;
    }
    // Avoid matching bare "1." or "2." inline mid-sentence (must be at line start or separated by 2+ spaces/tab)
    if (punct === '.' && !atLineStart) {
      const preRun = text.slice(Math.max(0, markerStart - 2), markerStart);
      if (!/[ \t]{2}|[|;\n]/.test(preRun)) continue;
    }

    const isDev = /[१-४]/.test(rawDigit);
    const delimGroup = isParen ? 'paren' : isBracket ? 'bracket' : punct === ')' ? 'rparen' : punct === '.' ? 'dot' : 'colon';
    markers.push({
      key: numMap[rawDigit],
      style: `${isDev ? 'devnum' : 'ascnum'}_${delimGroup}`,
      index: markerStart,
      end: markerEnd,
      atLineStart,
    });
  }

  return markers;
}

function buildBestOptionSequence(
  text: string,
  allMarkers: OptionMarker[]
): OptionMarker[] {
  if (allMarkers.length < 2) return [];

  // Find last cue phrase (e.g., "Codes:", "Select the correct", "Which of the above", "कूट:")
  let lastCuePos = -1;
  const cueGlobal = new RegExp(OPTION_CUE_REGEX.source, 'gi');
  let cm: RegExpExecArray | null;
  while ((cm = cueGlobal.exec(text)) !== null) {
    lastCuePos = Math.max(lastCuePos, cm.index);
  }

  const aMarkers = allMarkers.filter((mk) => mk.key === 'A');
  if (aMarkers.length === 0) return [];

  let bestSeq: OptionMarker[] = [];
  let bestScore = -Infinity;

  const trySequenceFrom = (startMarker: OptionMarker, strictStyle: boolean) => {
    const seq: OptionMarker[] = [startMarker];
    let lastEnd = startMarker.end;

    for (const targetKey of ['B', 'C', 'D'] as const) {
      const candidate = allMarkers.find(
        (mk) =>
          mk.key === targetKey &&
          mk.index >= lastEnd &&
          (!strictStyle || mk.style === startMarker.style)
      );
      if (candidate) {
        seq.push(candidate);
        lastEnd = candidate.end;
      } else {
        // Stop sequence if B is missing; if C is missing we can't jump to D safely unless D is clearly same style
        if (targetKey === 'B') return;
        if (targetKey === 'C') break;
      }
    }

    if (seq.length < 2) return;

    // Validate extracted option texts
    const stemBefore = text.slice(0, seq[0].index).trim();
    const values: string[] = [];
    for (let i = 0; i < seq.length; i++) {
      const cur = seq[i];
      const nextIdx = i + 1 < seq.length ? seq[i + 1].index : text.length;
      values.push(text.slice(cur.end, nextIdx).trim());
    }

    const nonEmptyValues = values.filter((v) => v.length > 0).length;
    if (nonEmptyValues < 2) return;

    let score = 0;
    if (seq.length === 4) score += 40;
    else if (seq.length === 3) score += 24;
    else score += 10;

    if (strictStyle) score += 16;
    if (nonEmptyValues === seq.length) score += 12;

    // Prefer sequences starting after a cue phrase ("Codes:", "Select the correct", "Which of the above")
    if (lastCuePos >= 0 && seq[0].index > lastCuePos) {
      score += 22;
    }

    // Prefer sequences closer to the end of the question block (avoids matching List I in Match-the-Following)
    score += Math.round((seq[0].index / Math.max(1, text.length)) * 12);

    // Penalize if stem before Option A is empty or tiny
    if (stemBefore.length < 4) score -= 30;

    // Strongly penalize if there is ANOTHER A->B->C->D sequence after seq[0] (classic Match-the-Following List I trap!)
    const laterA = aMarkers.find((mk) => mk.index > seq[seq.length - 1].end);
    if (laterA) {
      const laterB = allMarkers.find((mk) => mk.key === 'B' && mk.index > laterA.end);
      const laterC = laterB ? allMarkers.find((mk) => mk.key === 'C' && mk.index > laterB.end) : null;
      if (laterB && laterC) {
        score -= 38;
      }
    }

    // Bonus for consistent line-start layout or clean paren markers
    const lineStartCount = seq.filter((mk) => mk.atLineStart).length;
    if (lineStartCount === seq.length) score += 10;
    if (seq.every((mk) => mk.style.endsWith('_paren'))) score += 6;

    // Penalize suspiciously huge Option D (could mean something weird, though multi-line options are normal)
    const lastVal = values[values.length - 1] ?? '';
    if (lastVal.length > 600) score -= 8;

    if (score > bestScore) {
      bestScore = score;
      bestSeq = seq;
    }
  };

  for (const startMarker of aMarkers) {
    trySequenceFrom(startMarker, true);
    trySequenceFrom(startMarker, false);
  }

  return bestSeq;
}

function cleanOptionText(raw: string): string {
  return raw
    .replace(/^[ \t]+|[ \t]+$/g, '')
    .replace(/[|;]+$/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitInlineMergedQuestionStarts(text: string): string {
  // Split when an explicit question prefix ("Q2.", "Question 2:", "प्रश्न 2.", "प्रश्न संख्या 2.")
  // appears mid-line right after previous option text (e.g. "(D) Watt   Q2. What is...")
  return text.replace(
    /([^\n]{8,}?)[ \t]{2,}(?=(?:Q(?:ue(?:stion)?)?\.?\s*(?:No\.?)?\s*|प्रश्न\s*(?:संख्या|सं\.?)?\s*|प्र\.?\s*(?:सं\.?)?\s*)[0-9०-९]{1,4}\s*[.):\-–—\]])/gi,
    '$1\n'
  );
}

interface QuestionBlock {
  num: number;
  sectionLabel: string | null;
  pageNumber: number | null;
  lines: string[];
  rawLines: string[];
  hasInternalNumberedItems: boolean;
}

function blockHasLetterOptions(lines: string[]): boolean {
  const joined = lines.join('\n');
  const markers = findLetterOptionMarkers(joined);
  const seq = buildBestOptionSequence(joined, markers);
  return seq.length >= 2;
}

function blockHasCompleteOptions(lines: string[]): boolean {
  const joined = lines.join('\n');
  const letterSeq = buildBestOptionSequence(joined, findLetterOptionMarkers(joined));
  if (letterSeq.length >= 3) return true;
  const numSeq = buildBestOptionSequence(joined, findNumericOptionMarkers(joined));
  return numSeq.length >= 3;
}

function blockHasAnyOptions(lines: string[]): boolean {
  const joined = lines.join('\n');
  const letterSeq = buildBestOptionSequence(joined, findLetterOptionMarkers(joined));
  if (letterSeq.length >= 2) return true;
  const numSeq = buildBestOptionSequence(joined, findNumericOptionMarkers(joined));
  return numSeq.length >= 2;
}

function lookaheadHasOptionMarkers(lines: string[], startIdx: number): boolean {
  const buf: string[] = [];
  let checked = 0;
  for (let j = startIdx; j < lines.length && checked < 10; j++) {
    const tr = lines[j].trim();
    if (!tr) {
      if (buf.length > 0) break;
      continue;
    }
    if (PAGE_MARKER_REGEX.test(tr)) continue;
    if (EXPLICIT_Q_START_REGEX.test(tr)) break;
    buf.push(tr);
    checked++;
  }
  return buf.length > 0 && blockHasAnyOptions(buf);
}

/**
 * Look ahead from lineIdx to determine whether a numeric-only line (e.g. "1. Statement one",
 * "2. Statement two", or "(1) Option A") belongs INSIDE the current question rather than
 * starting a new question.
 */
function isInternalNumberedLine(
  lines: string[],
  lineIdx: number,
  qNum: number,
  trimmed: string,
  current: QuestionBlock
): boolean {
  const currentJoined = current.lines.join('\n');
  const hasLetterOptsNow = blockHasLetterOptions(current.lines);

  // Once current question ALREADY has letter options (A/B/C/D or क/ख/ग/घ), a new numbered line is a new question!
  if (hasLetterOptsNow) {
    return false;
  }

  const isParenthesizedNum = /^[(\[][0-9०-९]+[)\]]\s*/.test(trimmed);
  const isRightParenNum = /^[0-9०-९]+\)\s*/.test(trimmed);
  const isDotNum = /^[0-9०-९]+\.\s+/.test(trimmed);

  // If current ALREADY has numeric options (e.g. 1)..4) or (1)..(4)) and this line is the next
  // sequential question (e.g. 5. after Q4, or 2. after Q1 with (1)-(3) options), it starts a new question!
  if (current.hasInternalNumberedItems) {
    const existingNumSeq = buildBestOptionSequence(currentJoined, findNumericOptionMarkers(currentJoined));
    if (existingNumSeq.length >= 4 && (qNum === current.num + 1 || qNum > 4)) {
      return false;
    }
    if (
      existingNumSeq.length >= 2 &&
      qNum === current.num + 1 &&
      isDotNum &&
      !existingNumSeq[0].style.endsWith('_dot')
    ) {
      return false;
    }
  }

  // If current already saw internal numbered items (e.g. "1. Statement one"),
  // then consecutive "2.", "3.", "4.", "5." belong to the same statement/list!
  if (current.hasInternalNumberedItems && qNum >= 2 && qNum <= 6) {
    return true;
  }

  // Guard against OCR misreading (B) as (8) or (C) as (0) right after an existing (A) option inside this question
  if (
    /^\([80]\)\s+/.test(trimmed) &&
    /(?:^|\n)\s*\([Aa]\)/.test(currentJoined) &&
    qNum !== current.num + 1
  ) {
    return true;
  }

  // Parenthesized (1)/(2)/(3)/(4) or (१)-(४) inside a question without letter options are sub-options or statements
  if (isParenthesizedNum && qNum >= 1 && qNum <= 4) {
    return true;
  }

  // Look ahead up to 16 non-empty lines to see if letter options (A)-(D) or an option cue appear for THIS question
  let seesCueOrLetterOptionsBeforeNextExplicitQ = false;
  let lookaheadBuffer: string[] = [];
  let countChecked = 0;

  for (let j = lineIdx + 1; j < lines.length && countChecked < 16; j++) {
    const nxt = lines[j].trim();
    if (!nxt || PAGE_MARKER_REGEX.test(nxt)) continue;
    countChecked++;

    if (EXPLICIT_Q_START_REGEX.test(nxt)) break;
    if (detectSectionHeading(nxt)) break;

    lookaheadBuffer.push(nxt);
    if (OPTION_CUE_REGEX.test(nxt)) {
      seesCueOrLetterOptionsBeforeNextExplicitQ = true;
      break;
    }
    if (EXPLICIT_LETTER_OPTION_DETECT_REGEX.test(nxt)) {
      // Confirm there's at least A and B in the upcoming lines
      const preview = lookaheadBuffer.join('\n');
      const mks = findLetterOptionMarkers(preview);
      if (buildBestOptionSequence(preview, mks).length >= 2) {
        seesCueOrLetterOptionsBeforeNextExplicitQ = true;
        break;
      }
    }
  }

  // If current stem explicitly introduces statements / Match-the-Following / List I & II
  if (STATEMENT_OR_LIST_CUE_REGEX.test(currentJoined) && qNum >= 1 && qNum <= 6) {
    if (seesCueOrLetterOptionsBeforeNextExplicitQ || qNum !== current.num + 1) {
      return true;
    }
  }

  // Classic "1. Consider the following:\n1. Light...\n2. Sound...\nWhich of the above...\n(A)..."
  // Even if cue wasn't matched: if qNum === 1 and we see letter options ahead before any explicit next question,
  // and current stem has no options yet, this "1." is statement/option 1 inside current!
  if (qNum === 1 && seesCueOrLetterOptionsBeforeNextExplicitQ) {
    return true;
  }

  // Numeric options: 1) ... 2) ... 3) ... 4) ... or १) ... २) ... when current has no letter options
  if (qNum >= 1 && qNum <= 4 && isRightParenNum && qNum !== current.num + 1) {
    return true;
  }

  // If qNum === 1 and current.num >= 1, and upcoming lines have 2, 3, 4 with NO letter options (numeric options 1-4)
  if (qNum === 1 && current.num >= 1) {
    let saw2 = false;
    let saw3 = false;
    for (let j = lineIdx + 1; j < Math.min(lines.length, lineIdx + 10); j++) {
      const nxt = lines[j].trim();
      if (/^(?:\(?[2२][.)\]]|\[[2२]\])\s*/.test(nxt)) saw2 = true;
      if (/^(?:\(?[3३][.)\]]|\[[3३]\])\s*/.test(nxt)) saw3 = true;
    }
    if (saw2 && saw3) {
      return true;
    }
  }

  return false;
}

export function computeExtractionStatus(item: {
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  flaggedIssues: string[];
}): ExtractionStatus {
  const issues = item.flaggedIssues ?? [];
  const hasDuplicate = issues.some((iss) => iss.toLowerCase().includes('duplicate'));
  const isIncomplete =
    !item.originalText.trim() ||
    !item.optionA.trim() ||
    !item.optionB.trim() ||
    !item.optionC.trim() ||
    !item.optionD.trim();

  if (hasDuplicate) return 'duplicate';
  if (isIncomplete) return 'incomplete';
  if (issues.length > 0) return 'needs_review';
  return 'extracted';
}

export function parseSingleQuestionBlock(
  rawBlockText: string,
  options?: {
    questionNumberHint?: number;
    sectionLabel?: string | null;
    pageNumber?: number | null;
    provider?: 'pdfjs' | 'tesseract' | 'gemini' | 'paste';
  }
): ParsedQuestionItem {
  const cleanedRaw = rawBlockText.replace(/\r\n/g, '\n').trim();
  // Strip any leading question number prefix if present in raw block
  let workingBody = cleanedRaw;
  let detectedNum = options?.questionNumberHint ?? 1;

  const firstLineBreak = cleanedRaw.indexOf('\n');
  const firstLine = firstLineBreak >= 0 ? cleanedRaw.slice(0, firstLineBreak).trim() : cleanedRaw;
  const restOfBlock = firstLineBreak >= 0 ? cleanedRaw.slice(firstLineBreak + 1) : '';

  const expMatch = firstLine.match(EXPLICIT_Q_START_REGEX);
  if (expMatch) {
    const parsedNum = Number(toAsciiDigits(expMatch[1]));
    if (parsedNum > 0 && parsedNum <= 5000) detectedNum = parsedNum;
    workingBody = [expMatch[2], restOfBlock].filter(Boolean).join('\n').trim();
  } else {
    const numMatch = firstLine.match(NUMERIC_Q_START_REGEX);
    if (numMatch) {
      const parsedNum = Number(toAsciiDigits(numMatch[1] || numMatch[2]));
      if (parsedNum > 0 && parsedNum <= 5000) detectedNum = parsedNum;
      workingBody = [numMatch[3], restOfBlock].filter(Boolean).join('\n').trim();
    }
  }

  const flaggedIssues: string[] = [];

  // Extract explanation if printed at bottom
  let explanation: string | null = null;
  let bodyWithoutExp = workingBody;
  const explanationMatch = workingBody.match(
    /(?:^|\n)\s*(?:Explanation|Exp\.?|Solution|Sol\.?|व्याख्या|हल)\s*[:\-–—]\s*([\s\S]+)$/i
  );
  if (explanationMatch && explanationMatch.index !== undefined) {
    explanation = explanationMatch[1].trim();
    bodyWithoutExp = workingBody.slice(0, explanationMatch.index).trim();
  }

  // Primary pass: Latin (A-D / a-d) and Hindi (क-घ / अ-द) option markers
  let parseTargetBody = bodyWithoutExp;
  let letterMarkers = findLetterOptionMarkers(parseTargetBody);
  let markers = buildBestOptionSequence(parseTargetBody, letterMarkers);

  // Contextual OCR marker recovery ONLY when (A) is present and classic OCR glyph confusions
  // (8)->(B) or (0)/(O)->(C)/(D) broke the middle/end of the option sequence.
  // Never invents any option text; flags needs_review for manual confirmation.
  if (markers.length < 4 && /(?:^|\n)\s*\(A\)/i.test(parseTargetBody)) {
    const hasA = letterMarkers.some((m) => m.key === 'A');
    const hasBOrCOrD = letterMarkers.some((m) => m.key === 'B' || m.key === 'C' || m.key === 'D');
    const hasOcrMisread = /(?:^|\n)\s*\(8\)|(?:^|\n)\s*\([0O]\)/.test(parseTargetBody);
    if (hasA && hasBOrCOrD && hasOcrMisread) {
      let recovered = parseTargetBody;
      let changed = false;
      if (!letterMarkers.some((m) => m.key === 'B') && /(?:^|\n)\s*\(8\)/.test(recovered)) {
        recovered = recovered.replace(/(^|\n)([ \t]*)\(8\)/, '$1$2(B)');
        changed = true;
      }
      if (!letterMarkers.some((m) => m.key === 'C') && /(?:^|\n)\s*\([0O]\)/.test(recovered)) {
        recovered = recovered.replace(/(^|\n)([ \t]*)\([0O]\)/, '$1$2(C)');
        changed = true;
      }
      if (!letterMarkers.some((m) => m.key === 'D') && /(?:^|\n)\s*\([0O]\)/.test(recovered)) {
        recovered = recovered.replace(/(^|\n)([ \t]*)\([0O]\)/, '$1$2(D)');
        changed = true;
      }
      if (changed) {
        const recMarkers = buildBestOptionSequence(recovered, findLetterOptionMarkers(recovered));
        if (recMarkers.length > markers.length) {
          parseTargetBody = recovered;
          markers = recMarkers;
          flaggedIssues.push('OCR option marker normalized (e.g. (8)→(B) or (0)→(C)/(D)) — please verify');
        }
      }
    }
  }

  // Secondary fallback pass: Devanagari (१-४) or Arabic (1-4) numeric options ONLY when no letter options found
  if (markers.length < 2) {
    const numericMarkers = findNumericOptionMarkers(parseTargetBody);
    const numSeq = buildBestOptionSequence(parseTargetBody, numericMarkers);
    if (numSeq.length >= 2) {
      markers = numSeq;
    }
  }

  let questionStem = parseTargetBody;
  const opts: Record<'A' | 'B' | 'C' | 'D', string> = { A: '', B: '', C: '', D: '' };

  if (markers.length >= 2) {
    questionStem = parseTargetBody.slice(0, markers[0].index).trim();
    for (let i = 0; i < markers.length; i++) {
      const cur = markers[i];
      const nextIdx = i + 1 < markers.length ? markers[i + 1].index : parseTargetBody.length;
      const val = cleanOptionText(parseTargetBody.slice(cur.end, nextIdx));
      if (!opts[cur.key]) {
        opts[cur.key] = val;
      }
    }
  }

  // Clean accidental trailing "Answer: (B)" inside Option D without inventing answers
  if (opts.D) {
    const inlineAns = opts.D.match(/\n\s*(?:Ans(?:wer)?|उत्तर)\s*[:\-–—]\s*\(?[A-Da-dकखगघ1-4]\)?[\s.]*$/i);
    if (inlineAns && inlineAns.index !== undefined) {
      opts.D = opts.D.slice(0, inlineAns.index).trim();
    }
  }

  if (!questionStem) flaggedIssues.push('Missing question text');
  if (!opts.A) flaggedIssues.push('Missing Option A');
  if (!opts.B) flaggedIssues.push('Missing Option B');
  if (!opts.C) flaggedIssues.push('Missing Option C');
  if (!opts.D) flaggedIssues.push('Missing Option D');

  const item: ParsedQuestionItem = {
    questionNumber: detectedNum,
    originalText: questionStem,
    englishTranslation: null,
    optionA: opts.A,
    optionB: opts.B,
    optionC: opts.C,
    optionD: opts.D,
    explanation,
    difficulty: null,
    sectionLabel: options?.sectionLabel ?? null,
    pageNumber: options?.pageNumber ?? null,
    rawSourceText: cleanedRaw,
    extractionProvider: options?.provider ?? 'pdfjs',
    flaggedIssues,
  };

  item.extractionStatus = computeExtractionStatus(item);
  return item;
}

export function parseRawQuestionText(
  rawText: string,
  provider: 'pdfjs' | 'tesseract' | 'gemini' | 'paste' = 'pdfjs'
): ParsedQuestionItem[] {
  const normalized = splitInlineMergedQuestionStarts(rawText.replace(/\r\n/g, '\n')).trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const blocks: QuestionBlock[] = [];

  let currentSection: string | null = null;
  let currentPage: number | null = null;
  let current: QuestionBlock | null = null;
  let pendingPreambleLines: string[] = [];
  let sawBlankLine = false;

  const isExplanationOrAnswerTail = (s: string) =>
    /^(?:Explanation|Exp\.?|Solution|Sol\.?|व्याख्या|हल|Ans(?:wer)?|उत्तर)\s*[:\-–—]/i.test(s);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      sawBlankLine = true;
      if (current) {
        current.lines.push('');
        current.rawLines.push('');
      } else if (pendingPreambleLines.length > 0 && pendingPreambleLines[pendingPreambleLines.length - 1] !== '') {
        pendingPreambleLines.push('');
      }
      continue;
    }

    // Track embedded page boundary markers [[PAGE:N]] without breaking multi-page questions!
    const pageMatch = trimmed.match(PAGE_MARKER_REGEX);
    if (pageMatch) {
      currentPage = Number(pageMatch[1]) || currentPage;
      continue;
    }

    // Check for section / subject headings cleanly before/between questions
    const heading = detectSectionHeading(trimmed);
    if (heading) {
      const hasOpts = current !== null && blockHasLetterOptions(current.lines);
      if (current === null || hasOpts || EXPLICIT_SECTION_REGEX.test(heading)) {
        if (current) {
          blocks.push(current);
          current = null;
        }
        currentSection = heading;
        sawBlankLine = false;
        continue;
      }
    }

    // 1. Explicit prefixed question starter: Q1., Question 1:, प्रश्न 1., प्रश्न संख्या 1., प्र. 1.
    const explicitMatch = trimmed.match(EXPLICIT_Q_START_REGEX);
    if (explicitMatch) {
      const qNum = Number(toAsciiDigits(explicitMatch[1]));
      if (qNum > 0 && qNum <= 5000) {
        if (!current && pendingPreambleLines.length > 0 && blockHasAnyOptions(pendingPreambleLines)) {
          const cleanPre = pendingPreambleLines.filter((l, idx, arr) => l !== '' || (idx > 0 && idx < arr.length - 1));
          blocks.push({
            num: blocks.length + 1,
            sectionLabel: currentSection,
            pageNumber: currentPage,
            lines: cleanPre,
            rawLines: [...cleanPre],
            hasInternalNumberedItems: false,
          });
        }
        pendingPreambleLines = [];
        sawBlankLine = false;
        if (current) blocks.push(current);
        current = {
          num: qNum,
          sectionLabel: currentSection,
          pageNumber: currentPage,
          lines: explicitMatch[2] ? [explicitMatch[2]] : [],
          rawLines: [trimmed],
          hasInternalNumberedItems: false,
        };
        continue;
      }
    }

    // 2. Numeric-only question starter: 1. Question, 1) Question, १. प्रश्न, [1] Question
    const numericMatch = trimmed.match(NUMERIC_Q_START_REGEX);
    if (numericMatch) {
      const rawDigits = numericMatch[1] || numericMatch[2];
      const restText = (numericMatch[3] ?? '').trim();
      const qNum = Number(toAsciiDigits(rawDigits));

      // Guard against standalone years like "2024." or empty numeric noise
      const looksLikeYearOrTinyNoise = qNum >= 1900 && qNum <= 2100 && restText.length < 15;

      // Special case: user pasted an UNNUMBERED question whose options start with (1), 1), (१), १), or 1.
      if (current === null && !looksLikeYearOrTinyNoise && qNum === 1 && pendingPreambleLines.length > 0) {
        const nonEmptyPre = pendingPreambleLines.filter((l) => l.trim().length > 0);
        if (nonEmptyPre.length > 0) {
          if (blockHasAnyOptions(nonEmptyPre)) {
            blocks.push({
              num: blocks.length + 1,
              sectionLabel: currentSection,
              pageNumber: currentPage,
              lines: [...nonEmptyPre],
              rawLines: [...nonEmptyPre],
              hasInternalNumberedItems: false,
            });
            pendingPreambleLines = [];
          } else {
            const isLikelyOpt1 =
              /^(?:\([1१]\)|\[[1१]\]|[1१]\))/.test(trimmed) ||
              lookaheadHasOptionMarkers(lines, i);
            if (isLikelyOpt1) {
              current = {
                num: blocks.length + 1,
                sectionLabel: currentSection,
                pageNumber: currentPage,
                lines: [...nonEmptyPre, trimmed],
                rawLines: [...nonEmptyPre, trimmed],
                hasInternalNumberedItems: true,
              };
              pendingPreambleLines = [];
              sawBlankLine = false;
              continue;
            }
          }
        }
      }

      // Guard against match-table rows like "1. Pressure" right after "List II" inside a question
      const isInternal =
        current !== null &&
        !looksLikeYearOrTinyNoise &&
        isInternalNumberedLine(lines, i, qNum, trimmed, current);

      if (!looksLikeYearOrTinyNoise && qNum > 0 && qNum <= 5000) {
        if (isInternal && current) {
          current.hasInternalNumberedItems = true;
          current.lines.push(trimmed);
          current.rawLines.push(trimmed);
          sawBlankLine = false;
          continue;
        }

        // Also guard against accidental mid-question split if current has NO options yet
        // AND restText is clearly a short fragment rather than a real question, while qNum isn't sequential
        const currentComplete = current === null || blockHasCompleteOptions(current.lines);
        const isSequentialOrDup = current === null || qNum === current.num + 1 || qNum === current.num;
        if (current !== null && !currentComplete && !isSequentialOrDup && qNum <= 6) {
          current.hasInternalNumberedItems = true;
          current.lines.push(trimmed);
          current.rawLines.push(trimmed);
          sawBlankLine = false;
          continue;
        }

        pendingPreambleLines = [];
        sawBlankLine = false;
        if (current) blocks.push(current);
        // Strip leading "प्रश्न" when format is "1. प्रश्न भारत की राजधानी..."? Keep original wording!
        current = {
          num: qNum,
          sectionLabel: currentSection,
          pageNumber: currentPage,
          lines: restText ? [restText] : [],
          rawLines: [trimmed],
          hasInternalNumberedItems: false,
        };
        continue;
      }
    }

    if (current) {
      // Support blank-line-separated unnumbered questions (e.g. pasted Q1 + options, blank line, Q2 + options)
      if (
        sawBlankLine &&
        !isExplanationOrAnswerTail(trimmed) &&
        blockHasAnyOptions(current.lines) &&
        (blockHasAnyOptions([trimmed]) || lookaheadHasOptionMarkers(lines, i + 1))
      ) {
        blocks.push(current);
        current = {
          num: current.num + 1,
          sectionLabel: currentSection,
          pageNumber: currentPage,
          lines: [trimmed],
          rawLines: [trimmed],
          hasInternalNumberedItems: false,
        };
        sawBlankLine = false;
        continue;
      }

      current.lines.push(trimmed);
      current.rawLines.push(trimmed);
      sawBlankLine = false;
    } else {
      pendingPreambleLines.push(trimmed);
      sawBlankLine = false;
    }
  }

  if (current) blocks.push(current);

  // Fallback for unnumbered pasted questions (single or blank-line-separated multiple)
  // and scanned OCR pages where leading "1" in "1. Question..." was dropped by OCR.
  if (blocks.length === 0 && pendingPreambleLines.length > 0) {
    let firstPage: number | null = null;
    for (const rawLine of lines) {
      const pm = rawLine.trim().match(PAGE_MARKER_REGEX);
      if (pm) {
        firstPage = Number(pm[1]) || 1;
        break;
      }
    }

    // Split into blank-line-delimited chunks first
    const chunks: string[][] = [];
    let activeChunk: string[] = [];
    for (const ln of pendingPreambleLines) {
      if (!ln.trim()) {
        if (activeChunk.length > 0) {
          chunks.push(activeChunk);
          activeChunk = [];
        }
      } else {
        activeChunk.push(ln.trim());
      }
    }
    if (activeChunk.length > 0) chunks.push(activeChunk);

    const chunksWithOptions = chunks.filter((ch) => blockHasAnyOptions(ch));
    if (chunks.length >= 2 && chunksWithOptions.length >= 2) {
      chunks.forEach((ch, idx) => {
        const cleanedLines = [...ch];
        cleanedLines[0] = cleanedLines[0].replace(/^[.:)\-–—]+\s*/, '').trim();
        blocks.push({
          num: idx + 1,
          sectionLabel: currentSection,
          pageNumber: firstPage,
          lines: cleanedLines,
          rawLines: ch,
          hasInternalNumberedItems: false,
        });
      });
    } else {
      const contentLines = pendingPreambleLines.filter((l) => l.trim().length > 0);
      const joined = contentLines.join('\n').trim();
      if (joined && blockHasAnyOptions(contentLines)) {
        const cleanedLines = [...contentLines];
        cleanedLines[0] = cleanedLines[0].replace(/^[.:)\-–—]+\s*/, '').trim();
        blocks.push({
          num: 1,
          sectionLabel: currentSection,
          pageNumber: firstPage,
          lines: cleanedLines,
          rawLines: contentLines,
          hasInternalNumberedItems: false,
        });
      }
    }
  }

  const results: ParsedQuestionItem[] = blocks.map((block) => {
    const rawBlock = block.rawLines.join('\n').trim();
    const body = block.lines.join('\n').trim();
    const parsed = parseSingleQuestionBlock(body, {
      questionNumberHint: block.num,
      sectionLabel: block.sectionLabel,
      pageNumber: block.pageNumber,
      provider,
    });
    return {
      ...parsed,
      questionNumber: block.num,
      rawSourceText: rawBlock || body,
      pageNumber: block.pageNumber,
      sectionLabel: block.sectionLabel,
      extractionProvider: provider,
    };
  });

  // Flag duplicate question numbers within the same paper clearly (never silently overwrite!)
  const qNumCounts = new Map<number, number>();
  for (const item of results) {
    qNumCounts.set(item.questionNumber, (qNumCounts.get(item.questionNumber) ?? 0) + 1);
  }

  for (const item of results) {
    if ((qNumCounts.get(item.questionNumber) ?? 0) > 1) {
      const dupNote = `Duplicate question number (Q${item.questionNumber}) in source paper`;
      if (!item.flaggedIssues.includes(dupNote)) {
        item.flaggedIssues.push(dupNote);
      }
    }
    item.extractionStatus = computeExtractionStatus(item);
  }

  return results;
}

export function parseAnswerKeyText(rawText: string): ParsedAnswerItem[] {
  const cleaned = rawText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  const lines = cleaned.split('\n');
  let activeSection: string | null = null;

  // Match: "1. B", "Q1: (b)", "Q.12 - C", "14) d", "5 A", "1. 2", "1. क", "प्र. 1 - ख", "1. A/B", "1. ?", "1. X"
  const pairRegex =
    /(?:^|[\s,;|])(?:Q(?:uestion)?\.?\s*|प्र(?:श्न)?\.?\s*(?:संख्या|सं\.?)?\s*)?([0-9०-९]{1,4})\s*[.):\-–—]?\s*(?:\(([A-Za-z0-9०-९कखगघअसदब/?*,\s]{1,10})\)|([A-Za-z0-9०-९कखगघअसदब?*](?:\/[A-Za-z0-9०-९कखगघअसदब])?))(?=$|[\s,;|])/gm;
  const seen = new Map<number, ParsedAnswerItem[]>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || PAGE_MARKER_REGEX.test(trimmed)) continue;

    const heading = detectSectionHeading(trimmed);
    if (heading) {
      activeSection = heading;
      continue;
    }

    // Ignore header lines like "Answer Key - Mock Test 2025" that have a 4-digit year and no answer token
    if (/^(?:answer\s+key|उत्तर\s*कुंजी)/i.test(trimmed) && !/\b[0-9०-९]{1,3}\s*[.):\-–—]\s*[A-Da-d1-4१-४कखगघअसदब]/i.test(trimmed)) {
      continue;
    }

    pairRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pairRegex.exec(trimmed)) !== null) {
      const qNum = Number(toAsciiDigits(m[1]));
      if (qNum <= 0 || qNum > 2000) continue;
      const rawAns = (m[2] || m[3] || '').trim();
      const asciiAns = toAsciiDigits(rawAns);
      const upper = asciiAns.toUpperCase();
      let answer: 'A' | 'B' | 'C' | 'D' | null = null;
      let conflictNote: string | null = null;
      let isConflicting = false;
      let isUnrecognized = false;

      if (/^[ABCD]$/.test(upper)) {
        answer = upper as 'A' | 'B' | 'C' | 'D';
      } else if (/^[1234]$/.test(upper)) {
        const mapNum: Record<string, 'A' | 'B' | 'C' | 'D'> = { '1': 'A', '2': 'B', '3': 'C', '4': 'D' };
        answer = mapNum[upper];
        conflictNote = `Converted numeric option "${rawAns}" to ${answer}; confirm manually.`;
      } else if (DEVANAGARI_OPTION_MAP[rawAns]) {
        answer = DEVANAGARI_OPTION_MAP[rawAns];
      } else if (/^[A-D1-4कखगघअसदब]\s*[/,]\s*[A-D1-4कखगघअसदब]$/i.test(asciiAns)) {
        isConflicting = true;
        conflictNote = `Conflicting multiple answers "${rawAns}" for Q${qNum}; verify manually.`;
      } else {
        isUnrecognized = true;
        conflictNote = `Unrecognized answer symbol "${rawAns}" for Q${qNum}; select A/B/C/D manually.`;
      }

      const item: ParsedAnswerItem = {
        questionNumber: qNum,
        answer,
        rawAnswer: rawAns,
        conflictNote,
        sectionLabel: activeSection,
        isDuplicate: false,
        isConflicting,
        isUnrecognized,
      };

      const list = seen.get(qNum) ?? [];
      list.push(item);
      seen.set(qNum, list);
    }
  }

  const output: ParsedAnswerItem[] = [];
  const sortedNums = Array.from(seen.keys()).sort((a, b) => a - b);
  for (const num of sortedNums) {
    const entries = seen.get(num)!;
    if (entries.length > 1) {
      const distinctRaw = Array.from(new Set(entries.map((e) => e.rawAnswer))).join(', ');
      const distinctValidAnswers = Array.from(
        new Set(entries.map((e) => e.answer).filter((a): a is 'A' | 'B' | 'C' | 'D' => a !== null))
      );
      const isConflicting = distinctValidAnswers.length > 1 || entries.some((e) => e.isConflicting);
      output.push({
        questionNumber: num,
        answer: isConflicting ? null : (entries[0].answer ?? null),
        rawAnswer: distinctRaw,
        sectionLabel: entries[0].sectionLabel ?? null,
        isDuplicate: true,
        isConflicting,
        isUnrecognized: entries.every((e) => e.isUnrecognized),
        conflictNote: isConflicting
          ? `Conflicting duplicate entries for Q${num} (${distinctRaw}); resolve manually.`
          : `Duplicate entry for Q${num} (${distinctRaw}); verify manually.`,
      });
    } else {
      output.push(entries[0]);
    }
  }

  return output;
}

export function matchAnswerKeyToQuestions(
  questions: Array<{ questionNumber: number; sectionLabel?: string | null }>,
  parsedAnswers: ParsedAnswerItem[]
): { rows: AnswerMatchRow[]; summary: AnswerMatchSummary } {
  const answerMap = new Map<number, ParsedAnswerItem>();
  for (const item of parsedAnswers) {
    answerMap.set(item.questionNumber, item);
  }

  const questionNumSet = new Set(questions.map((q) => q.questionNumber));
  const extraEntries = parsedAnswers.filter((a) => !questionNumSet.has(a.questionNumber));

  let matchedCount = 0;
  let missingCount = 0;
  let duplicateCount = 0;
  let conflictingCount = 0;
  let unrecognizedCount = 0;

  const rows: AnswerMatchRow[] = questions.map((q) => {
    const entry = answerMap.get(q.questionNumber);
    if (!entry) {
      missingCount++;
      return {
        questionNumber: q.questionNumber,
        sectionLabel: q.sectionLabel ?? null,
        parsedAnswer: null,
        rawAnswer: null,
        status: 'missing',
        conflictNote: `No answer found in key for Q${q.questionNumber}.`,
        needsReview: true,
      };
    }

    if (entry.isConflicting) {
      conflictingCount++;
      if (entry.isDuplicate) duplicateCount++;
      return {
        questionNumber: q.questionNumber,
        sectionLabel: q.sectionLabel ?? entry.sectionLabel ?? null,
        parsedAnswer: null,
        rawAnswer: entry.rawAnswer,
        status: 'conflicting',
        conflictNote: entry.conflictNote,
        needsReview: true,
      };
    }

    if (entry.isUnrecognized || !entry.answer) {
      unrecognizedCount++;
      return {
        questionNumber: q.questionNumber,
        sectionLabel: q.sectionLabel ?? entry.sectionLabel ?? null,
        parsedAnswer: null,
        rawAnswer: entry.rawAnswer,
        status: 'unrecognized',
        conflictNote: entry.conflictNote,
        needsReview: true,
      };
    }

    if (entry.isDuplicate) {
      duplicateCount++;
      return {
        questionNumber: q.questionNumber,
        sectionLabel: q.sectionLabel ?? entry.sectionLabel ?? null,
        parsedAnswer: entry.answer,
        rawAnswer: entry.rawAnswer,
        status: 'duplicate',
        conflictNote: entry.conflictNote,
        needsReview: true,
      };
    }

    matchedCount++;
    return {
      questionNumber: q.questionNumber,
      sectionLabel: q.sectionLabel ?? entry.sectionLabel ?? null,
      parsedAnswer: entry.answer,
      rawAnswer: entry.rawAnswer,
      status: 'matched',
      conflictNote: entry.conflictNote,
      needsReview: Boolean(entry.conflictNote),
    };
  });

  return {
    rows,
    summary: {
      totalQuestions: questions.length,
      totalKeyEntries: parsedAnswers.length,
      matchedCount,
      missingCount,
      extraCount: extraEntries.length,
      duplicateCount,
      conflictingCount,
      unrecognizedCount,
      extraEntries,
    },
  };
}
