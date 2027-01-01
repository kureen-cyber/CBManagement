import { inflateRawSync, inflateSync } from "zlib";

/** Parse the first worksheet (or CSV) into a grid of string cells. */
export function parseSpreadsheet(buffer: Uint8Array, filename = ""): string[][] {
  const name = filename.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt") || looksLikeCsv(buffer)) {
    return parseCsv(decodeUtf8(buffer));
  }
  return parseXlsx(buffer);
}

function looksLikeCsv(buffer: Uint8Array): boolean {
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    return false;
  }
  const sample = decodeUtf8(buffer.subarray(0, Math.min(buffer.length, 400)));
  return sample.includes(",") && sample.includes("\n");
}

function decodeUtf8(buffer: Uint8Array): string {
  return new TextDecoder("utf-8").decode(buffer);
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function parseXlsx(buffer: Uint8Array): string[][] {
  const files = unzip(buffer);
  const shared = parseSharedStrings(decodeUtf8(files.get("xl/sharedStrings.xml") || new Uint8Array()));
  const sheetPath = firstSheetPath(files);
  const xml = decodeUtf8(files.get(sheetPath) || new Uint8Array());
  if (!xml) throw new Error("Could not read the Excel worksheet");
  return parseSheetXml(xml, shared);
}

function firstSheetPath(files: Map<string, Uint8Array>): string {
  const workbook = decodeUtf8(files.get("xl/workbook.xml") || new Uint8Array());
  const rels = decodeUtf8(files.get("xl/_rels/workbook.xml.rels") || new Uint8Array());
  const sheetId = workbook.match(/<sheet\b[^>]*r:id="([^"]+)"/i)?.[1];
  if (sheetId && rels) {
    const re = new RegExp(`Id="${sheetId}"[^>]*Target="([^"]+)"`, "i");
    const target = rels.match(re)?.[1] || "";
    if (target) {
      const path = target.replace(/^\//, "");
      const full = path.startsWith("xl/") ? path : `xl/${path.replace(/^\.\.\//, "")}`;
      if (files.has(full)) return full;
    }
  }
  for (const name of files.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) return name;
  }
  throw new Error("Excel file has no worksheet");
}

function parseSharedStrings(xml: string): string[] {
  if (!xml) return [];
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml))) {
    const texts = [...m[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map((t) => decodeXml(t[1] || ""));
    out.push(texts.join(""));
  }
  return out;
}

function parseSheetXml(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(xml))) {
    const cells = rowMatch[1]!;
    const row: string[] = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(cells))) {
      const attrs = cellMatch[1] || cellMatch[3] || "";
      const inner = cellMatch[2] || "";
      const ref = attrs.match(/\br="([A-Z]+)(\d+)"/i);
      const col = ref ? colIndex(ref[1]!) : row.length;
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || "";
      let value = "";
      if (type === "inlineStr") {
        value = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map((t) => decodeXml(t[1] || "")).join("");
      } else if (type === "s") {
        const idx = Number((inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)?.[1] || "").trim());
        value = Number.isFinite(idx) ? shared[idx] || "" : "";
      } else {
        value = decodeXml((inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)?.[1] || "").trim());
      }
      while (row.length < col) row.push("");
      row[col] = value;
    }
    if (row.some((c) => String(c).trim())) rows.push(row);
  }
  return rows;
}

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function unzip(buffer: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let i = 0;
  while (i + 30 <= buffer.length) {
    const sig = view.getUint32(i, true);
    if (sig === 0x02014b50 || sig === 0x06054b50) break;
    if (sig !== 0x04034b50) break;
    const flags = view.getUint16(i + 6, true);
    const method = view.getUint16(i + 8, true);
    const compSize = view.getUint32(i + 18, true);
    const nameLen = view.getUint16(i + 26, true);
    const extraLen = view.getUint16(i + 28, true);
    const name = decodeUtf8(buffer.subarray(i + 30, i + 30 + nameLen));
    const dataStart = i + 30 + nameLen + extraLen;
    const size = compSize;
    if (flags & 8) {
      throw new Error("Excel file uses an unsupported ZIP layout. Save as .xlsx or .csv and try again.");
    }
    const compressed = buffer.subarray(dataStart, dataStart + size);
    files.set(name.replace(/\\/g, "/"), inflateZipEntry(compressed, method));
    i = dataStart + size;
  }
  if (!files.size) throw new Error("Could not read the Excel file");
  return files;
}

function inflateZipEntry(data: Uint8Array, method: number): Uint8Array {
  if (method === 0) return data;
  if (method !== 8) throw new Error("Unsupported Excel compression");
  const nodeBuf = Buffer.from(data);
  try {
    return inflateRawSync(nodeBuf);
  } catch {
    return inflateSync(nodeBuf);
  }
}
