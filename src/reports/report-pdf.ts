import { readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { displayText, type CellKind, type Column, type Kpi, type ReportDocument } from "./report-layout";

const MARGIN = 32;
const FOOTER_SPACE = 50;
const ROW_HEIGHT = 14;
const HEADER_HEIGHT = 18;
const INK = "#1F1F1F";
const MUTED = "#5F5E58";
const LINE = "#E2E0D8";

type Doc = InstanceType<typeof PDFDocument>;
type Weight = "regular" | "bold";
type Script = "latin" | "devanagari";
type Run = { script: Script; text: string };
type TextStyle = { size: number; weight?: Weight; color?: string; width: number; align?: "left" | "right" };

// Noto Sans has no Devanagari and Noto Sans Devanagari has no Latin letters, so text is drawn in runs per script.
const fontDir = join(__dirname, "..", "..", "assets", "fonts");
const fontFiles: Record<Script, Record<Weight, string>> = {
  latin: { regular: "NotoSans-Regular.ttf", bold: "NotoSans-Bold.ttf" },
  devanagari: { regular: "NotoSansDevanagari-Regular.ttf", bold: "NotoSansDevanagari-Bold.ttf" },
};
let fonts: Record<string, Buffer> | null = null;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

const decimals: Record<Exclude<CellKind, "text">, [number, number]> = {
  money: [2, 2],
  qty: [0, 3],
  mrp: [2, 4],
  int: [0, 0],
};
const formatters = Object.fromEntries(
  Object.entries(decimals).map(([kind, [min, max]]) => [kind, new Intl.NumberFormat("en-IN", { minimumFractionDigits: min, maximumFractionDigits: max })]),
) as Record<Exclude<CellKind, "text">, Intl.NumberFormat>;

export function pdfReport(report: ReportDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margin: MARGIN,
      bufferPages: true,
      info: { Title: `${report.title} - ${report.company.legalName}`, Author: "mRetail" },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try {
      registerFonts(doc);
      draw(doc, report);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

function registerFonts(doc: Doc): void {
  fonts ??= Object.fromEntries(
    Object.entries(fontFiles).flatMap(([script, files]) =>
      Object.entries(files).map(([weight, file]) => [`${script}-${weight}`, readFileSync(join(fontDir, file))]),
    ),
  );
  for (const [name, data] of Object.entries(fonts)) doc.registerFont(name, data);
}

function draw(doc: Doc, report: ReportDocument): void {
  const width = doc.page.width - 2 * MARGIN;
  const company = report.company;
  let y = MARGIN;
  y = line(doc, company.legalName, y, { size: 14, weight: "bold", width });
  y = line(doc, [`GSTIN: ${company.gstin}`, company.address, company.phone].filter(Boolean).join(" | "), y, { size: 8.5, color: MUTED, width }) + 5;
  y = line(doc, report.title, y, { size: 11, weight: "bold", width });
  for (const text of report.lines) y = line(doc, text, y, { size: 8.5, color: MUTED, width });
  y = line(doc, `(All amounts in INR) | Generated ${report.generatedAt}`, y, { size: 8.5, color: MUTED, width }) + 10;

  y = kpiStrip(doc, report.kpis, report.summary, y, width) + 12;

  const columns = report.columns.filter((column) => column.pdf);
  const scale = width / columns.reduce((sum, column) => sum + (column.pdf ?? 0), 0);
  const widths = columns.map((column) => (column.pdf ?? 0) * scale);

  if (report.rows.length === 0) {
    write(doc, "No records match the selected filters.", MARGIN, y, { size: 10, color: MUTED, width });
  } else {
    y = tableHeader(doc, columns, widths, y);
    for (const row of report.rows) {
      if (y + ROW_HEIGHT > doc.page.height - FOOTER_SPACE) {
        doc.addPage();
        y = tableHeader(doc, columns, widths, MARGIN);
      }
      let x = MARGIN;
      columns.forEach((column, index) => {
        cell(doc, formatCell(row[column.key], column.kind), x, y, widths[index], column.kind);
        x += widths[index];
      });
      y += ROW_HEIGHT;
      doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.3).strokeColor(LINE).stroke();
    }
    if (y + ROW_HEIGHT + 4 > doc.page.height - FOOTER_SPACE) {
      doc.addPage();
      y = tableHeader(doc, columns, widths, MARGIN);
    }
    totalsRow(doc, report, columns, widths, y, width);
  }

  footer(doc, report, width);
}

function kpiStrip(doc: Doc, kpis: Kpi[], summary: Record<string, number | null>, y: number, width: number): number {
  const gap = 8;
  const boxWidth = (width - gap * (kpis.length - 1)) / kpis.length;
  const boxHeight = 34;
  kpis.forEach((kpi, index) => {
    const x = MARGIN + index * (boxWidth + gap);
    doc.lineWidth(0.5).strokeColor("#CFCDC4").rect(x, y, boxWidth, boxHeight).stroke();
    write(doc, kpi.label.toUpperCase(), x + 8, y + 5, { size: 7, color: MUTED, width: boxWidth - 16 });
    const amount = summary[kpi.key] ?? 0;
    const value = kpi.kind === "money" ? `₹ ${formatters.money.format(amount)}` : formatters[kpi.kind].format(amount);
    write(doc, value, x + 8, y + 15, { size: 11, weight: "bold", width: boxWidth - 16 });
  });
  return y + boxHeight;
}

function tableHeader(doc: Doc, columns: Column[], widths: number[], y: number): number {
  const width = widths.reduce((sum, value) => sum + value, 0);
  doc.rect(MARGIN, y, width, HEADER_HEIGHT).fillColor("#F3F2EE").fill();
  doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).moveTo(MARGIN, y + HEADER_HEIGHT).lineTo(MARGIN + width, y + HEADER_HEIGHT);
  doc.lineWidth(0.5).strokeColor("#BFBDB4").stroke();
  let x = MARGIN;
  columns.forEach((column, index) => {
    cell(doc, column.header, x, y + 2, widths[index], column.kind, "bold");
    x += widths[index];
  });
  return y + HEADER_HEIGHT;
}

function totalsRow(doc: Doc, report: ReportDocument, columns: Column[], widths: number[], y: number, width: number): void {
  doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.8).strokeColor(INK).stroke();
  const firstTotal = columns.findIndex((column) => column.total);
  const labelWidth = widths.slice(0, firstTotal < 0 ? 1 : Math.max(1, firstTotal)).reduce((sum, value) => sum + value, 0);
  cell(doc, report.totalLabel, MARGIN, y + 2, labelWidth, "text", "bold");
  let x = MARGIN;
  columns.forEach((column, index) => {
    if (column.total && index >= Math.max(1, firstTotal)) cell(doc, formatCell(report.summary[column.total], column.kind), x, y + 2, widths[index], column.kind, "bold");
    x += widths[index];
  });
  const bottom = y + ROW_HEIGHT + 4;
  doc.moveTo(MARGIN, bottom).lineTo(MARGIN + width, bottom).lineWidth(0.8).strokeColor(INK).stroke();
}

function footer(doc: Doc, report: ReportDocument, width: number): void {
  const range = doc.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index++) {
    doc.switchToPage(index);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 26;
    write(doc, `${report.company.legalName} | ${report.title}`, MARGIN, y, { size: 7.5, color: MUTED, width: width / 2 });
    write(doc, `Page ${index + 1} of ${range.count}`, MARGIN, y, { size: 7.5, color: MUTED, width, align: "right" });
    doc.page.margins.bottom = bottom;
  }
}

function cell(doc: Doc, value: string, x: number, y: number, width: number, kind: CellKind, weight: Weight = "regular"): void {
  write(doc, value, x + 3, y + 2, { size: 7.5, weight, width: width - 6, align: kind === "text" ? "left" : "right" });
}

function line(doc: Doc, text: string, y: number, style: TextStyle): number {
  write(doc, text, MARGIN, y, style);
  return y + style.size * 1.45;
}

function write(doc: Doc, text: string, x: number, y: number, style: TextStyle): void {
  const weight = style.weight ?? "regular";
  doc.fontSize(style.size).fillColor(style.color ?? INK);
  const runs = fit(doc, runsOf(text), weight, style.width);
  let left = x;
  if (style.align === "right") left = x + style.width - runs.reduce((sum, run) => sum + runWidth(doc, run, weight), 0);
  for (const run of runs) {
    doc.font(`${run.script}-${weight}`).text(run.text, left, y, { lineBreak: false });
    left += doc.widthOfString(run.text);
  }
}

function runsOf(text: string): Run[] {
  const runs: Run[] = [];
  for (const char of text) {
    const script = scriptOf(char) ?? runs.at(-1)?.script ?? "latin";
    const last = runs.at(-1);
    if (last && last.script === script) last.text += char;
    else runs.push({ script, text: char });
  }
  return runs;
}

function scriptOf(char: string): Script | null {
  const code = char.codePointAt(0) ?? 0;
  if ((code >= 0x0900 && code <= 0x097f) || (code >= 0xa8e0 && code <= 0xa8ff) || (code >= 0x1cd0 && code <= 0x1cff)) return "devanagari";
  if (char === " " || code === 0x200c || code === 0x200d) return null;
  return "latin";
}

function runWidth(doc: Doc, run: Run, weight: Weight): number {
  return doc.font(`${run.script}-${weight}`).widthOfString(run.text);
}

function fit(doc: Doc, runs: Run[], weight: Weight, width: number): Run[] {
  const total = (list: Run[]) => list.reduce((sum, run) => sum + runWidth(doc, run, weight), 0);
  if (total(runs) <= width) return runs;
  const graphemes = Array.from(segmenter.segment(runs.map((run) => run.text).join("")), (part) => part.segment);
  let low = 0;
  let high = graphemes.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (total(runsOf(`${graphemes.slice(0, middle).join("").trimEnd()}...`)) <= width) low = middle;
    else high = middle - 1;
  }
  return runsOf(`${graphemes.slice(0, low).join("").trimEnd()}...`);
}

function formatCell(value: unknown, kind: CellKind): string {
  if (value === null || value === undefined) return kind === "text" ? "" : "-";
  return kind === "text" ? displayText(value) : formatters[kind].format(Number(value));
}
