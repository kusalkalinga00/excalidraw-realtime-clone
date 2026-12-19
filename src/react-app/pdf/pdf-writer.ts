/**
 * Dependency-free minimal PDF 1.4 writer.
 *
 * Each page embeds one baseline JPEG (DCTDecode / DeviceRGB / 8 bits per
 * component) and draws it stretched across the full MediaBox. Callers choose
 * the page size (points) to match the image aspect ratio, so no clipping or
 * letterboxing happens here.
 *
 * The output is deterministic for the same inputs and is fully self-contained:
 * header, catalog, page tree, per-page objects (page, content stream, image
 * XObject), Info dictionary, cross-reference table, trailer and `%%EOF`.
 */

export interface PdfJpegImage {
  kind: "jpeg";
  /** Raw JPEG file bytes (including SOI/EOI markers). */
  bytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

export interface PdfPage {
  /** Page width in PDF points (1/72 inch). */
  widthPt: number;
  /** Page height in PDF points (1/72 inch). */
  heightPt: number;
  image: PdfJpegImage;
}

export interface PdfMetadata {
  title?: string;
  author?: string;
  creationDate?: Date;
}

export const PDF_VERSION = "1.4";
export const PDF_PRODUCER = "excalidraw-realtime-clone";

const textEncoder = new TextEncoder();

/** `%` + four high-bit bytes, marking the file as binary for transfer tools. */
const BINARY_COMMENT_BYTES = new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);

const assertPositiveFinite = (value: number, label: string): void => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
};

const assertPositiveInteger = (value: number, label: string): void => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    !Number.isInteger(value)
  ) {
    throw new RangeError(`${label} must be a positive integer.`);
  }
};

/** Format a PDF real number without exponent notation or trailing zeros. */
export const formatPdfNumber = (value: number): string => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError("PDF numbers must be finite.");
  }
  const rounded = Math.round(value * 10000) / 10000;
  if (Object.is(rounded, -0) || rounded === 0) {
    return "0";
  }
  return String(rounded);
};

const isPrintableAscii = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) {
      return false;
    }
  }
  return true;
};

/**
 * Encode a PDF text string. Printable ASCII becomes a literal string with
 * `(`, `)` and `\` escaped; anything else (including control characters and
 * all non-ASCII, e.g. accents, CJK, emoji) becomes a UTF-16BE hex string with
 * a leading BOM so every reader decodes it the same way.
 */
export const encodePdfTextString = (value: string): string => {
  if (isPrintableAscii(value)) {
    const escaped = value.replace(/[\\()]/g, (character) => `\\${character}`);
    return `(${escaped})`;
  }
  let hex = "FEFF";
  for (let index = 0; index < value.length; index += 1) {
    hex += value.charCodeAt(index).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
};

/** Format a Date as a PDF date string (`D:YYYYMMDDHHmmSSZ`, UTC). */
export const formatPdfDate = (date: Date): string => {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError("PDF creation date must be a valid Date.");
  }
  const iso = date.toISOString();
  const [datePart, timePart] = iso.split("T");
  const compactDate = datePart.replace(/-/g, "");
  const compactTime = timePart.slice(0, 8).replace(/:/g, "");
  return `D:${compactDate}${compactTime}Z`;
};

const validatePage = (page: PdfPage, index: number): void => {
  const label = `pages[${index}]`;
  if (!page || typeof page !== "object") {
    throw new TypeError(`${label} must be an object.`);
  }
  assertPositiveFinite(page.widthPt, `${label}.widthPt`);
  assertPositiveFinite(page.heightPt, `${label}.heightPt`);
  const { image } = page;
  if (!image || typeof image !== "object") {
    throw new TypeError(`${label}.image must be an object.`);
  }
  if (image.kind !== "jpeg") {
    throw new TypeError(`${label}.image.kind must be "jpeg".`);
  }
  if (!(image.bytes instanceof Uint8Array) || image.bytes.length === 0) {
    throw new RangeError(`${label}.image.bytes must be a non-empty Uint8Array.`);
  }
  assertPositiveInteger(image.widthPx, `${label}.image.widthPx`);
  assertPositiveInteger(image.heightPx, `${label}.image.heightPx`);
};

const validateMetadata = (meta: PdfMetadata): void => {
  if (meta.title !== undefined && typeof meta.title !== "string") {
    throw new TypeError("meta.title must be a string.");
  }
  if (meta.author !== undefined && typeof meta.author !== "string") {
    throw new TypeError("meta.author must be a string.");
  }
};

/**
 * Serialize pages into a complete PDF 1.4 document.
 *
 * Object layout:
 *   1                 catalog
 *   2                 page tree
 *   3 + i * 3         page i
 *   4 + i * 3         page i content stream (draws image to fill the page)
 *   5 + i * 3         page i image XObject
 *   3 + pages.length  Info dictionary
 */
export const createPdf = (pages: PdfPage[], meta: PdfMetadata = {}): Uint8Array => {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error("A PDF must contain at least one page.");
  }
  pages.forEach(validatePage);
  validateMetadata(meta);

  const catalogId = 1;
  const pagesId = 2;
  const firstPageId = 3;
  const infoId = firstPageId + pages.length * 3;
  const totalObjects = infoId;

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const offsets = new Array<number>(totalObjects + 1).fill(0);

  const push = (data: string | Uint8Array): void => {
    const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
    chunks.push(bytes);
    byteLength += bytes.length;
  };

  const beginObject = (id: number): void => {
    offsets[id] = byteLength;
    push(`${id} 0 obj\n`);
  };

  const endObject = (): void => {
    push("\nendobj\n");
  };

  push(`%PDF-${PDF_VERSION}\n`);
  push(BINARY_COMMENT_BYTES);

  beginObject(catalogId);
  push(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  endObject();

  const kids = pages
    .map((_, index) => `${firstPageId + index * 3} 0 R`)
    .join(" ");
  beginObject(pagesId);
  push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  endObject();

  pages.forEach((page, index) => {
    const pageId = firstPageId + index * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const width = formatPdfNumber(page.widthPt);
    const height = formatPdfNumber(page.heightPt);

    beginObject(pageId);
    push(
      `<< /Type /Page /Parent ${pagesId} 0 R ` +
        `/MediaBox [0 0 ${width} ${height}] ` +
        `/Resources << /ProcSet [/PDF /ImageC] /XObject << /Im0 ${imageId} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`
    );
    endObject();

    // Unit square scaled to the full page: [width 0 0 height 0 0] cm.
    const content = `q\n${width} 0 0 ${height} 0 0 cm\n/Im0 Do\nQ`;
    const contentBytes = textEncoder.encode(content);
    beginObject(contentId);
    push(`<< /Length ${contentBytes.length} >>\nstream\n`);
    push(contentBytes);
    push("\nendstream");
    endObject();

    const { image } = page;
    beginObject(imageId);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${image.widthPx} /Height ${image.heightPx} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
        `/Length ${image.bytes.length} >>\nstream\n`
    );
    push(image.bytes);
    push("\nendstream");
    endObject();
  });

  const infoEntries = [`/Producer ${encodePdfTextString(PDF_PRODUCER)}`];
  if (meta.title !== undefined) {
    infoEntries.push(`/Title ${encodePdfTextString(meta.title)}`);
  }
  if (meta.author !== undefined) {
    infoEntries.push(`/Author ${encodePdfTextString(meta.author)}`);
  }
  if (meta.creationDate !== undefined) {
    infoEntries.push(
      `/CreationDate ${encodePdfTextString(formatPdfDate(meta.creationDate))}`
    );
  }
  beginObject(infoId);
  push(`<< ${infoEntries.join(" ")} >>`);
  endObject();

  const xrefOffset = byteLength;
  if (xrefOffset > 9_999_999_999) {
    throw new RangeError("PDF is too large for a 10-digit xref offset.");
  }
  let xref = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= totalObjects; id += 1) {
    if (offsets[id] > 9_999_999_999) {
      throw new RangeError("PDF is too large for a 10-digit xref offset.");
    }
    xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(
    `trailer\n<< /Size ${totalObjects + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\n` +
      `startxref\n${xrefOffset}\n%%EOF\n`
  );

  const result = new Uint8Array(byteLength);
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
};
