import * as pdfjsLib from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

export interface PdfPageTextEntry {
  pageNumber: number;
  text: string;
  twoColumnDetected: boolean;
  corruptedGlyphCount?: number;
}

export interface PdfInspectionResult {
  pageCount: number;
  extractedText: string;
  pages: PdfPageTextEntry[];
  isScanned: boolean;
  hasCorruptedFontEncoding?: boolean;
  pageImages: Array<{ mimeType: string; base64Data: string; pageNumber: number }>;
  truncatedPages?: boolean;
}

export interface PdfTextToken {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

interface PositionedToken {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  xEnd: number;
  order: number;
}

interface ReconstructedLine {
  y: number;
  xMin: number;
  xMax: number;
  height: number;
  text: string;
  tokens: PositionedToken[];
}

export async function fileToBase64(
  file: File,
  pageNumber?: number
): Promise<{ mimeType: string; base64Data: string; pageNumber?: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      const base64Data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      resolve({ mimeType: file.type || 'image/png', base64Data, pageNumber });
    };
    reader.onerror = () => reject(new Error(`Failed to read file ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function joinTokensToLine(tokens: PositionedToken[]): string {
  if (tokens.length === 0) return '';
  const sorted = [...tokens].sort((a, b) => a.x - b.x || a.order - b.order);
  let out = '';
  let prev: PositionedToken | null = null;

  for (const tok of sorted) {
    const raw = tok.str;
    if (!raw) continue;
    if (!out) {
      out = raw;
      prev = tok;
      continue;
    }

    const gap = prev ? tok.x - prev.xEnd : 0;
    const avgHeight = prev ? Math.max(prev.height, tok.height, 8) : Math.max(tok.height, 8);
    const spaceThreshold = Math.max(1.4, avgHeight * 0.16);
    const wideGapThreshold = Math.max(14, avgHeight * 1.45);

    if (!out.endsWith(' ') && !raw.startsWith(' ')) {
      if (gap >= wideGapThreshold) {
        out += '   ' + raw;
      } else if (gap >= spaceThreshold) {
        out += ' ' + raw;
      } else {
        out += raw;
      }
    } else if (gap >= wideGapThreshold && !out.endsWith('   ')) {
      out += '  ' + raw.trimStart();
    } else {
      out += raw;
    }

    prev = tok;
  }

  return out.replace(/[ \t]{4,}/g, '   ').trim();
}

function groupTokensIntoLines(tokens: PositionedToken[]): ReconstructedLine[] {
  if (tokens.length === 0) return [];
  // Sort top-to-bottom (higher Y is higher on PDF page), then left-to-right
  const sorted = [...tokens].sort((a, b) => b.y - a.y || a.x - b.x || a.order - b.order);
  const lines: ReconstructedLine[] = [];

  for (const tok of sorted) {
    let targetLine: ReconstructedLine | null = null;
    let bestDy = Infinity;

    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const candidate = lines[i];
      // Generous baseline tolerance keeps superscripts/subscripts (x², H₂O) on the same line
      const tol = Math.max(4.5, Math.max(candidate.height, tok.height) * 0.52);
      const dy = Math.abs(candidate.y - tok.y);
      if (dy <= tol && dy < bestDy) {
        bestDy = dy;
        targetLine = candidate;
      }
    }

    if (targetLine) {
      targetLine.tokens.push(tok);
      targetLine.xMin = Math.min(targetLine.xMin, tok.x);
      targetLine.xMax = Math.max(targetLine.xMax, tok.xEnd);
      // Keep primary baseline weighted toward normal-height glyphs
      if (tok.height >= targetLine.height * 0.85) {
        targetLine.y = (targetLine.y * (targetLine.tokens.length - 1) + tok.y) / targetLine.tokens.length;
        targetLine.height = Math.max(targetLine.height, tok.height);
      }
    } else {
      lines.push({
        y: tok.y,
        xMin: tok.x,
        xMax: tok.xEnd,
        height: tok.height,
        text: '',
        tokens: [tok],
      });
    }
  }

  lines.sort((a, b) => b.y - a.y);
  for (const line of lines) {
    line.text = joinTokensToLine(line.tokens);
  }
  return lines.filter((l) => l.text.length > 0);
}

function looksLikePageHeaderOrFooterNoise(lineText: string): boolean {
  const t = lineText.trim();
  if (!t) return true;
  if (/^(?:page|pg\.?|पृष्ठ)\s*\d+(?:\s*(?:of|\/)\s*\d+)?$/i.test(t)) return true;
  if (/^[-–—|]\s*\d{1,3}\s*[-–—|]$/.test(t)) return true;
  if (/^\d{1,3}$/.test(t)) return true;
  return false;
}

function isOptionGridLine(leftText: string, rightText: string): boolean {
  const l = leftText.trim();
  const r = rightText.trim();
  // Detect 2x2 option grids like "(A) Volt    (B) Ampere" or "(C) Ohm    (D) Watt"
  const optA = /^(?:\([Aaक1१]\)|[Aaक1१][).:\]])/;
  const optB = /^(?:\([Bbख2२]\)|[Bbख2२][).:\]])/;
  const optC = /^(?:\([Ccग3३]\)|[Ccग3३][).:\]])/;
  const optD = /^(?:\([Ddघ4४]\)|[Ddघ4४][).:\]])/;
  return (optA.test(l) && optB.test(r)) || (optC.test(l) && optD.test(r));
}

function hasQuestionStarter(text: string): boolean {
  const t = text.trim();
  return /^(?:Q(?:ue(?:stion)?)?\.?\s*(?:No\.?)?\s*|प्रश्न\s*(?:संख्या|सं\.?)?\s*|प्र\.?\s*(?:सं\.?)?\s*)?[0-9०-९]{1,4}\s*[.):\-–—\]]/i.test(
    t
  );
}

/**
 * Coordinate-aware PDF.js line & two-column reading-order reconstructor.
 * - Keeps superscripts/subscripts on the same baseline (math expressions stay intact)
 * - Detects genuine two-column exam layouts and reads Left Column -> Right Column
 * - Avoids misclassifying 2x2 option grids as two-column pages
 * - Strips isolated page-number headers/footers that break multi-page questions
 */
export function reconstructPdfPageLinesWithLayout(
  items: PdfTextToken[],
  pageWidthHint?: number
): { text: string; twoColumnDetected: boolean } {
  const positioned: PositionedToken[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const str = typeof item.str === 'string' ? item.str : '';
    if (!str.trim()) continue;
    const transform = Array.isArray(item.transform) ? item.transform : null;
    if (!transform || transform.length < 6) {
      // Fallback token without coordinates
      positioned.push({
        str,
        x: 0,
        y: -idx * 14,
        width: str.length * 5,
        height: 11,
        xEnd: str.length * 5,
        order: idx,
      });
      continue;
    }

    const x = Number(transform[4] ?? 0);
    const y = Number(transform[5] ?? 0);
    const scaleX = Math.abs(Number(transform[0] ?? 0));
    const scaleY = Math.abs(Number(transform[3] ?? 0));
    const height = Math.max(
      6,
      typeof item.height === 'number' && item.height > 0 ? item.height : scaleY || scaleX || 11
    );
    const width =
      typeof item.width === 'number' && item.width >= 0 ? item.width : Math.max(2, str.length * height * 0.48);

    positioned.push({
      str,
      x,
      y,
      width,
      height,
      xEnd: x + width,
      order: idx,
    });

    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x + width);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  if (positioned.length === 0) {
    return { text: '', twoColumnDetected: false };
  }

  const pageWidth = Math.max(pageWidthHint ?? 0, maxX - minX, 1);
  const contentSpan = Math.max(1, maxX - minX);
  const pageHeight = Math.max(1, maxY - minY);

  const rawLines = groupTokensIntoLines(positioned);

  // Strip isolated header/footer page numbers only at extreme top/bottom 8% of page
  const filteredLines = rawLines.filter((line, idx) => {
    const isTopOrBottomEdge =
      idx === 0 ||
      idx === rawLines.length - 1 ||
      line.y > maxY - pageHeight * 0.08 ||
      line.y < minY + pageHeight * 0.08;
    if (isTopOrBottomEdge && looksLikePageHeaderOrFooterNoise(line.text)) {
      return false;
    }
    return true;
  });

  const workingLines = filteredLines.length > 0 ? filteredLines : rawLines;

  // Attempt two-column gutter detection when page is wide enough and has sufficient lines
  let bestGutterX: number | null = null;
  let bestSplitScore = 0;

  if (contentSpan >= 280 && workingLines.length >= 6) {
    const candidateMin = minX + contentSpan * 0.42;
    const candidateMax = minX + contentSpan * 0.58;
    const step = Math.max(4, contentSpan * 0.015);
    const gutterPadding = Math.max(6, contentSpan * 0.014);

    for (let gx = candidateMin; gx <= candidateMax; gx += step) {
      let splitLines = 0;
      let crossingLines = 0;
      let optionGridPairs = 0;
      let leftStarters = 0;
      let rightStarters = 0;
      let leftOnlyLines = 0;
      let rightOnlyLines = 0;

      for (const line of workingLines) {
        const leftToks = line.tokens.filter((t) => t.xEnd <= gx + gutterPadding * 0.5);
        const rightToks = line.tokens.filter((t) => t.x >= gx - gutterPadding * 0.5);
        const crossingToks = line.tokens.filter(
          (t) => t.x < gx - gutterPadding * 0.5 && t.xEnd > gx + gutterPadding * 0.5
        );

        if (crossingToks.length > 0) {
          crossingLines++;
          continue;
        }

        if (leftToks.length > 0 && rightToks.length > 0) {
          const leftMaxX = Math.max(...leftToks.map((t) => t.xEnd));
          const rightMinX = Math.min(...rightToks.map((t) => t.x));
          const gap = rightMinX - leftMaxX;
          if (gap >= Math.max(12, pageWidth * 0.02)) {
            splitLines++;
            const lt = joinTokensToLine(leftToks);
            const rt = joinTokensToLine(rightToks);
            if (isOptionGridLine(lt, rt)) optionGridPairs++;
            if (hasQuestionStarter(lt)) leftStarters++;
            if (hasQuestionStarter(rt)) rightStarters++;
          } else {
            crossingLines++;
          }
        } else if (leftToks.length > 0) {
          leftOnlyLines++;
          const lt = joinTokensToLine(leftToks);
          if (hasQuestionStarter(lt)) leftStarters++;
        } else if (rightToks.length > 0) {
          rightOnlyLines++;
          const rt = joinTokensToLine(rightToks);
          if (hasQuestionStarter(rt)) rightStarters++;
        }
      }

      const nonCrossing = splitLines + leftOnlyLines + rightOnlyLines;
      const nonOptionSplits = splitLines - optionGridPairs;
      const hasRightColumnContent = rightOnlyLines + nonOptionSplits >= 3;
      const hasLeftColumnContent = leftOnlyLines + nonOptionSplits >= 3;
      const hasBothColumnStarters = leftStarters >= 1 && rightStarters >= 1;

      const isGenuineTwoCol =
        hasLeftColumnContent &&
        hasRightColumnContent &&
        nonCrossing >= workingLines.length * 0.65 &&
        crossingLines <= Math.max(3, workingLines.length * 0.25) &&
        (hasBothColumnStarters || nonOptionSplits >= Math.max(4, workingLines.length * 0.35));

      if (isGenuineTwoCol) {
        const score = nonOptionSplits * 2 + (hasBothColumnStarters ? 10 : 0) - crossingLines * 3;
        if (score > bestSplitScore) {
          bestSplitScore = score;
          bestGutterX = gx;
        }
      }
    }
  }

  if (bestGutterX !== null) {
    const gx = bestGutterX;
    const gutterPadding = Math.max(6, contentSpan * 0.014);
    const headerLines: string[] = [];
    const leftColTokens: PositionedToken[] = [];
    const rightColTokens: PositionedToken[] = [];
    const footerLines: string[] = [];

    let enteredColumns = false;
    for (const line of workingLines) {
      const crossing = line.tokens.some(
        (t) => t.x < gx - gutterPadding * 0.5 && t.xEnd > gx + gutterPadding * 0.5
      );
      if (crossing) {
        if (!enteredColumns) {
          headerLines.push(line.text);
        } else {
          footerLines.push(line.text);
        }
        continue;
      }

      enteredColumns = true;
      for (const tok of line.tokens) {
        const midX = (tok.x + tok.xEnd) / 2;
        if (midX < gx) {
          leftColTokens.push(tok);
        } else {
          rightColTokens.push(tok);
        }
      }
    }

    const leftLines = groupTokensIntoLines(leftColTokens).map((l) => l.text);
    const rightLines = groupTokensIntoLines(rightColTokens).map((l) => l.text);

    const assembled = [...headerLines, ...leftLines, ...rightLines, ...footerLines]
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return { text: assembled, twoColumnDetected: true };
  }

  const singleColText = workingLines
    .map((l) => l.text)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text: singleColText, twoColumnDetected: false };
}

export function reconstructPdfPageLines(items: PdfTextToken[], pageWidthHint?: number): string {
  return reconstructPdfPageLinesWithLayout(items, pageWidthHint).text;
}

export async function inspectPdfWithPdfJs(
  file: File,
  forceOcr = false,
  onProgress?: (msg: string) => void
): Promise<PdfInspectionResult> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;

  const pages: PdfPageTextEntry[] = [];
  const markedChunks: string[] = [];

  let totalCorruptedGlyphs = 0;

  for (let p = 1; p <= pageCount; p++) {
    onProgress?.(`Reading PDF text: page ${p} of ${pageCount}...`);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const layout = reconstructPdfPageLinesWithLayout(
      content.items as PdfTextToken[],
      viewport.width
    );
    const corruptedMatches = layout.text.match(/[\u0000\uFFFD]/g);
    const corruptedGlyphCount = corruptedMatches ? corruptedMatches.length : 0;
    totalCorruptedGlyphs += corruptedGlyphCount;
    const sanitizedText = corruptedGlyphCount > 0 ? layout.text.replace(/\u0000/g, '') : layout.text;

    pages.push({
      pageNumber: p,
      text: sanitizedText,
      twoColumnDetected: layout.twoColumnDetected,
      corruptedGlyphCount,
    });
    if (sanitizedText) {
      markedChunks.push(`[[PAGE:${p}]]\n${sanitizedText}`);
    }
  }

  const combinedText = markedChunks.join('\n').trim();
  const plainCharCount = pages.map((p) => p.text).join('').replace(/\s+/g, '').length;
  const avgCharsPerPage = plainCharCount / Math.max(1, pageCount);
  const hasCorruptedFontEncoding =
    totalCorruptedGlyphs >= 3 && totalCorruptedGlyphs / Math.max(1, plainCharCount) >= 0.004;
  const isScanned = forceOcr || avgCharsPerPage < 45 || hasCorruptedFontEncoding;

  const pageImages: Array<{ mimeType: string; base64Data: string; pageNumber: number }> = [];
  const pagesToRender = isScanned ? Math.min(pageCount, 25) : 0;

  if (isScanned) {
    for (let p = 1; p <= pagesToRender; p++) {
      onProgress?.(
        hasCorruptedFontEncoding
          ? `Detected broken PDF font encoding on page ${p} of ${pagesToRender}; rendering for OCR...`
          : `Rendering scanned page ${p} of ${pagesToRender} for OCR...`
      );
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 2.5 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const dataUrl = canvas.toDataURL('image/png');
      const base64Data = dataUrl.split(',')[1] || '';
      if (base64Data) {
        pageImages.push({ mimeType: 'image/png', base64Data, pageNumber: p });
      }
    }
  }

  return {
    pageCount,
    extractedText: combinedText,
    pages,
    isScanned,
    hasCorruptedFontEncoding,
    pageImages,
    truncatedPages: isScanned && pageCount > pagesToRender,
  };
}

/**
 * Renders a specific page of a PDF Blob to a PNG data URL for side-by-side verification
 * ("View Original PDF Page") or single-question visual reprocessing.
 */
export async function renderPdfPageToDataUrl(
  pdfBlob: Blob,
  pageNumber = 1,
  scale = 2.0
): Promise<{ dataUrl: string; base64Data: string; pageCount: number; actualPage: number }> {
  const arrayBuffer = await pdfBlob.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;
  const actualPage = Math.max(1, Math.min(pageCount, Math.round(pageNumber || 1)));
  const page = await pdf.getPage(actualPage);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize canvas context to render PDF page.');
  }
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const dataUrl = canvas.toDataURL('image/png');
  const base64Data = dataUrl.split(',')[1] || '';
  return { dataUrl, base64Data, pageCount, actualPage };
}
