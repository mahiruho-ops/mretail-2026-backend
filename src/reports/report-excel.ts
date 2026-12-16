import ExcelJS from "exceljs";
import {
  displayText,
  PAYMENT_BREAKDOWN_TITLE,
  paymentModeLabels,
  type CellKind,
  type PaymentBreakdown,
  type ReportDocument,
} from "./report-layout";

const HEADER_ROW = 5;

const numberFormats: Partial<Record<CellKind, string>> = {
  money: "#,##0.00",
  qty: "#,##0.000",
  mrp: "#,##0.00##",
  int: "0",
};

const thin: Partial<ExcelJS.Border> = { style: "thin", color: { argb: "FFBFBDB4" } };

export async function excelReport(report: ReportDocument): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "mRetail";
  const sheet = workbook.addWorksheet(report.title, { views: [{ state: "frozen", ySplit: HEADER_ROW }] });
  const width = report.columns.length;
  sheet.columns = report.columns.map((column) => ({ width: column.width }));

  const company = report.company;
  const headerLines: Array<[string, Partial<ExcelJS.Font>]> = [
    [company.legalName, { bold: true, size: 14 }],
    [[`GSTIN: ${company.gstin}`, company.address, company.phone].filter(Boolean).join(" | "), { size: 10 }],
    [[report.title, ...report.lines, `Generated ${report.generatedAt}`].join(" | "), { bold: true, size: 11 }],
  ];
  headerLines.forEach(([value, font], index) => {
    const row = index + 1;
    sheet.mergeCells(row, 1, row, width);
    const cell = sheet.getCell(row, 1);
    cell.value = value;
    cell.font = font;
  });

  const header = sheet.getRow(HEADER_ROW);
  report.columns.forEach((column, index) => {
    const cell = header.getCell(index + 1);
    cell.value = column.header;
    cell.font = { bold: true, color: { argb: "FF1F1F1F" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECEBE5" } };
    cell.border = { top: thin, bottom: thin, left: thin, right: thin };
    cell.alignment = { vertical: "middle", horizontal: column.kind === "text" ? "left" : "right", wrapText: true };
  });

  for (const item of report.rows) {
    const row = sheet.addRow(report.columns.map((column) => cellValue(item[column.key], column.kind)));
    report.columns.forEach((column, index) => {
      const format = numberFormats[column.kind];
      if (format) row.getCell(index + 1).numFmt = format;
    });
  }

  const totals = sheet.addRow(report.columns.map((column, index) => (index === 0 ? report.totalLabel : column.total ? report.summary[column.total] : null)));
  report.columns.forEach((column, index) => {
    const cell = totals.getCell(index + 1);
    cell.font = { bold: true };
    cell.border = { top: thin, bottom: thin };
    const format = numberFormats[column.kind];
    if (format && index > 0) cell.numFmt = format;
  });

  if (report.paymentBreakdown) paymentSection(sheet, report.paymentBreakdown);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function paymentSection(sheet: ExcelJS.Worksheet, breakdown: PaymentBreakdown): void {
  sheet.addRow([]);
  sheet.addRow([PAYMENT_BREAKDOWN_TITLE]).font = { bold: true, size: 11 };
  const header = sheet.addRow(["Mode", "Receipts", "Amount"]);
  header.eachCell((cell, column) => {
    cell.font = { bold: true, color: { argb: "FF1F1F1F" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECEBE5" } };
    cell.border = { top: thin, bottom: thin, left: thin, right: thin };
    cell.alignment = { horizontal: column === 1 ? "left" : "right" };
  });
  const rows: Array<[string, number | null, number]> = [
    ...breakdown.byMode.map((row): [string, number, number] => [paymentModeLabels[row.mode], row.receiptCount, row.amount]),
    ["Credit applied", breakdown.creditAppliedCount, breakdown.creditAppliedAmount],
  ];
  for (const values of rows) {
    const row = sheet.addRow(values);
    row.getCell(2).numFmt = numberFormats.int!;
    row.getCell(3).numFmt = numberFormats.money!;
  }
  const total = sheet.addRow(["Total paid", null, breakdown.totalSettled]);
  total.font = { bold: true };
  total.getCell(3).numFmt = numberFormats.money!;
  [1, 2, 3].forEach((column) => (total.getCell(column).border = { top: thin, bottom: thin }));
}

function cellValue(value: unknown, kind: CellKind): ExcelJS.CellValue {
  if (value === null || value === undefined) return null;
  return kind === "text" ? displayText(value) : Number(value);
}
