import { toEnglishDigits } from "./arabic";
import { STAFF_LIMITS, validateStudentDisplayName } from "./firebase/domain";

export type ParsedExcelAttendanceEntry = {
  fullName: string;
  dates: string[];
};

export type ParsedExcelSummary = {
  entries: ParsedExcelAttendanceEntry[];
  totalAttendanceMarks: number;
  uniqueDates: string[];
  skippedRows: number;
  warnings: string[];
};

const NAME_HEADER_PATTERNS = [
  "الاسم والكنية",
  "الاسم الكامل",
  "اسم الطالب",
  "الاسم",
  "الطالب",
  "student name",
  "full name",
  "name",
  "student",
];

const SINGLE_DATE_HEADER_PATTERNS = ["التاريخ", "تاريخ الحضور", "اليوم", "date", "day"];
const MULTI_DATE_HEADER_PATTERNS = [
  "الأيام التي حضر بها",
  "ايام الحضور",
  "أيام الحضور",
  "التواريخ",
  "dates",
];
const STATUS_HEADER_PATTERNS = ["الحالة", "الحضور", "status", "present", "attended"];

const COUNT_OR_INDEX_HEADER_PATTERNS = [
  "#",
  "م",
  "الرقم",
  "التسلسل",
  "عدد أيام الحضور",
  "عدد الأيام",
  "عدد ايام الحضور",
  "عدد الايام",
  "المجموع",
  "الإجمالي",
  "total",
  "count",
];

const IGNORED_NON_DATE_HEADER_PATTERNS = [
  ...COUNT_OR_INDEX_HEADER_PATTERNS,
  ...NAME_HEADER_PATTERNS,
  ...MULTI_DATE_HEADER_PATTERNS,
  ...STATUS_HEADER_PATTERNS,
];

const PRESENT_STRINGS = new Set([
  "✓",
  "✔",
  "☑",
  "✅",
  "√",
  "1",
  "صح",
  "حاضر",
  "ح",
  "نعم",
  "x",
  "yes",
  "y",
  "true",
  "p",
  "present",
  "attended",
]);

const ABSENT_STRINGS = new Set([
  "",
  "-",
  "—",
  "–",
  "0",
  "✗",
  "✘",
  "×",
  "غ",
  "غائب",
  "لا",
  "no",
  "n",
  "false",
  "absent",
]);

export function unwrapExcelCellValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value !== "object") return value;

  const obj = value as Record<string, unknown>;
  if ("result" in obj && obj["result"] !== undefined) {
    return unwrapExcelCellValue(obj["result"]);
  }
  if (Array.isArray(obj["richText"])) {
    return obj["richText"]
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join("");
  }
  if ("text" in obj && typeof obj["text"] === "string") {
    return obj["text"];
  }
  return String(value);
}

function isValidYmd(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseExcelDateValue(raw: unknown): string | null {
  const val = unwrapExcelCellValue(raw);
  if (val === null || val === undefined) return null;

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return isValidYmd(val.getUTCFullYear(), val.getUTCMonth() + 1, val.getUTCDate());
  }

  if (typeof val === "number" && Number.isFinite(val) && val >= 36526 && val <= 73050) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(val) * 86_400_000;
    const d = new Date(ms);
    return isValidYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  if (typeof val !== "string") return null;
  const text = toEnglishDigits(val).trim();
  if (!text) return null;

  const isoMatch = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    return isValidYmd(year, month, day);
  }

  const dmyMatch = text.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (second > 12 && first <= 12) {
      return isValidYmd(year, first, second);
    }
    return isValidYmd(year, second, first);
  }

  return null;
}

export function isAttendancePresentCell(raw: unknown): boolean {
  const val = unwrapExcelCellValue(raw);
  if (val === null || val === undefined) return false;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return Number.isFinite(val) && val > 0;
  if (val instanceof Date) return true;

  const text = toEnglishDigits(String(val)).trim().toLowerCase();
  if (ABSENT_STRINGS.has(text)) return false;
  if (PRESENT_STRINGS.has(text)) return true;
  return false;
}

function normalizeHeaderLabel(raw: unknown): string {
  const val = unwrapExcelCellValue(raw);
  if (val === null || val === undefined) return "";
  return toEnglishDigits(String(val)).replace(/\s+/g, " ").trim().toLowerCase();
}

function matchesAnyPattern(label: string, patterns: readonly string[]): boolean {
  if (!label) return false;
  return patterns.some((p) => (p.length <= 2 ? label === p : label === p || label.includes(p)));
}

function looksLikeStudentName(val: unknown): boolean {
  const unwrapped = unwrapExcelCellValue(val);
  if (typeof unwrapped !== "string") return false;
  const trimmed = unwrapped.trim();
  if (!trimmed || /^\d+$/.test(toEnglishDigits(trimmed))) return false;
  const check = validateStudentDisplayName(trimmed);
  return check.valid && /[\u0621-\u064Aa-zA-Z]/.test(check.full_name);
}

type SheetRowArray = Array<{ colIndex: number; value: unknown }>;

function extractSheetRows(worksheet: {
  eachRow: (
    opt: { includeEmpty: boolean },
    cb: (
      row: {
        eachCell: (
          opt: { includeEmpty: boolean },
          cb: (cell: { value: unknown }, colNumber: number) => void,
        ) => void;
      },
      rowNumber: number,
    ) => void,
  ) => void;
}): SheetRowArray[] {
  const rows: SheetRowArray[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: SheetRowArray = [];
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      cells.push({ colIndex: colNumber, value: unwrapExcelCellValue(cell.value) });
    });
    if (cells.length > 0) rows.push(cells);
  });
  return rows;
}

function rowToMap(cells: SheetRowArray): Map<number, unknown> {
  const map = new Map<number, unknown>();
  for (const c of cells) {
    map.set(c.colIndex, c.value);
  }
  return map;
}

function parseMultipleDatesFromCell(raw: unknown): string[] {
  const val = unwrapExcelCellValue(raw);
  if (val === null || val === undefined) return [];
  if (val instanceof Date) {
    const parsed = parseExcelDateValue(val);
    return parsed ? [parsed] : [];
  }
  const text = toEnglishDigits(String(val));
  const tokens = text
    .split(/[،,\n;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const token of tokens) {
    const parsed = parseExcelDateValue(token);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function parseAttendanceWorkbookData(
  sheets: Array<{ name: string; rows: SheetRowArray[] }>,
): ParsedExcelSummary {
  const studentEntries = new Map<string, { fullName: string; dates: Set<string> }>();
  const allDates = new Set<string>();
  const warnings: string[] = [];
  let skippedRows = 0;

  const upsertStudent = (rawName: unknown): { fullName: string; dates: Set<string> } | null => {
    if (typeof rawName !== "string") return null;
    const { valid, full_name, normalized_name } = validateStudentDisplayName(rawName);
    if (!valid || !/[\u0621-\u064Aa-zA-Z]/.test(full_name)) return null;
    let entry = studentEntries.get(normalized_name);
    if (!entry) {
      entry = { fullName: full_name, dates: new Set<string>() };
      studentEntries.set(normalized_name, entry);
    }
    return entry;
  };

  let parsedPrimarySheet = false;

  // Pass 1: Grid / Matrix sheets or Long (name + single date) sheets
  for (const sheet of sheets) {
    if (sheet.rows.length < 2) continue;

    let headerIdx = -1;
    let nameCol = -1;
    let dateCols: Array<{ colIndex: number; date: string }> = [];
    let singleDateCol = -1;
    let statusCol = -1;

    const searchLimit = Math.min(sheet.rows.length, 10);
    for (let r = 0; r < searchLimit; r++) {
      const cells = sheet.rows[r] ?? [];
      let foundNameCol = -1;
      const foundDateCols: Array<{ colIndex: number; date: string }> = [];
      let foundSingleDateCol = -1;
      let foundStatusCol = -1;

      for (const cell of cells) {
        const label = normalizeHeaderLabel(cell.value);
        if (matchesAnyPattern(label, COUNT_OR_INDEX_HEADER_PATTERNS)) {
          continue;
        }
        if (foundNameCol === -1 && matchesAnyPattern(label, NAME_HEADER_PATTERNS)) {
          foundNameCol = cell.colIndex;
          continue;
        }
        if (foundStatusCol === -1 && matchesAnyPattern(label, STATUS_HEADER_PATTERNS)) {
          foundStatusCol = cell.colIndex;
          continue;
        }
        if (foundSingleDateCol === -1 && matchesAnyPattern(label, SINGLE_DATE_HEADER_PATTERNS)) {
          const parsedHeaderDate = parseExcelDateValue(cell.value);
          if (!parsedHeaderDate) {
            foundSingleDateCol = cell.colIndex;
            continue;
          }
        }
        if (!matchesAnyPattern(label, IGNORED_NON_DATE_HEADER_PATTERNS)) {
          const parsedDate = parseExcelDateValue(cell.value);
          if (parsedDate) {
            foundDateCols.push({ colIndex: cell.colIndex, date: parsedDate });
          }
        }
      }

      if (foundDateCols.length > 0 || (foundNameCol !== -1 && foundSingleDateCol !== -1)) {
        headerIdx = r;
        nameCol = foundNameCol;
        dateCols = foundDateCols;
        singleDateCol = foundSingleDateCol;
        statusCol = foundStatusCol;
        break;
      }
    }

    if (headerIdx === -1) continue;

    // Infer name column if header didn't match an explicit keyword
    if (nameCol === -1) {
      const dateColSet = new Set(dateCols.map((d) => d.colIndex));
      for (let r = headerIdx + 1; r < Math.min(sheet.rows.length, headerIdx + 6); r++) {
        for (const cell of sheet.rows[r] ?? []) {
          if (dateColSet.has(cell.colIndex)) continue;
          if (looksLikeStudentName(cell.value)) {
            nameCol = cell.colIndex;
            break;
          }
        }
        if (nameCol !== -1) break;
      }
    }

    if (nameCol === -1) continue;

    if (dateCols.length > 0) {
      parsedPrimarySheet = true;
      for (let r = headerIdx + 1; r < sheet.rows.length; r++) {
        const map = rowToMap(sheet.rows[r] ?? []);
        const rawName = map.get(nameCol);
        const entry = upsertStudent(rawName);
        if (!entry) {
          if (rawName !== null && rawName !== undefined && String(rawName).trim() !== "") {
            skippedRows += 1;
          }
          continue;
        }
        for (const dc of dateCols) {
          if (isAttendancePresentCell(map.get(dc.colIndex))) {
            entry.dates.add(dc.date);
            allDates.add(dc.date);
          }
        }
      }
    } else if (singleDateCol !== -1) {
      parsedPrimarySheet = true;
      for (let r = headerIdx + 1; r < sheet.rows.length; r++) {
        const map = rowToMap(sheet.rows[r] ?? []);
        const rawName = map.get(nameCol);
        const entry = upsertStudent(rawName);
        if (!entry) {
          skippedRows += 1;
          continue;
        }
        const dateVal = parseExcelDateValue(map.get(singleDateCol));
        if (!dateVal) {
          skippedRows += 1;
          continue;
        }
        if (statusCol !== -1 && !isAttendancePresentCell(map.get(statusCol))) {
          continue;
        }
        entry.dates.add(dateVal);
        allDates.add(dateVal);
      }
    }
  }

  // Pass 2: Fallback to per-student comma-separated dates sheet (Sheet 2 format) only if Pass 1 didn't match
  if (!parsedPrimarySheet) {
    for (const sheet of sheets) {
      if (sheet.rows.length < 2) continue;
      let headerIdx = -1;
      let nameCol = -1;
      let datesListCol = -1;

      const searchLimit = Math.min(sheet.rows.length, 10);
      for (let r = 0; r < searchLimit; r++) {
        const cells = sheet.rows[r] ?? [];
        let foundName = -1;
        let foundList = -1;
        for (const cell of cells) {
          const label = normalizeHeaderLabel(cell.value);
          if (matchesAnyPattern(label, COUNT_OR_INDEX_HEADER_PATTERNS)) {
            continue;
          }
          if (foundName === -1 && matchesAnyPattern(label, NAME_HEADER_PATTERNS)) {
            foundName = cell.colIndex;
          } else if (foundList === -1 && matchesAnyPattern(label, MULTI_DATE_HEADER_PATTERNS)) {
            foundList = cell.colIndex;
          }
        }
        if (foundName !== -1 && foundList !== -1) {
          headerIdx = r;
          nameCol = foundName;
          datesListCol = foundList;
          break;
        }
      }

      if (headerIdx === -1) continue;
      for (let r = headerIdx + 1; r < sheet.rows.length; r++) {
        const map = rowToMap(sheet.rows[r] ?? []);
        const entry = upsertStudent(map.get(nameCol));
        if (!entry) {
          skippedRows += 1;
          continue;
        }
        const parsedDates = parseMultipleDatesFromCell(map.get(datesListCol));
        for (const d of parsedDates) {
          entry.dates.add(d);
          allDates.add(d);
        }
      }
    }
  }

  const entries: ParsedExcelAttendanceEntry[] = Array.from(studentEntries.values()).map((e) => ({
    fullName: e.fullName,
    dates: Array.from(e.dates)
      .filter((d) => STAFF_LIMITS.DATE_PATTERN.test(d))
      .sort(),
  }));

  const uniqueDates = Array.from(allDates).sort();
  const totalAttendanceMarks = entries.reduce((sum, e) => sum + e.dates.length, 0);

  if (entries.length === 0) {
    warnings.push(
      "لم يتم العثور على جدول يحتوي على عمود أسماء الطلاب وأعمدة التواريخ (مثال: YYYY-MM-DD أو DD/MM/YYYY).",
    );
  } else if (totalAttendanceMarks === 0) {
    warnings.push(
      "تم العثور على أسماء الطلاب، لكن لم تُرصد علامات حضور (مثل ✓ أو 1 أو حاضر) في أعمدة التواريخ.",
    );
  }

  return {
    entries,
    totalAttendanceMarks,
    uniqueDates,
    skippedRows,
    warnings,
  };
}

export async function parseAttendanceExcelBuffer(
  buffer: ArrayBuffer | Uint8Array,
): Promise<ParsedExcelSummary> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const loadInput =
    buffer instanceof Uint8Array
      ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
      : buffer;
  await wb.xlsx.load(loadInput as ArrayBuffer);

  const sheets: Array<{ name: string; rows: SheetRowArray[] }> = [];
  wb.eachSheet((ws) => {
    sheets.push({
      name: ws.name,
      rows: extractSheetRows(ws),
    });
  });

  return parseAttendanceWorkbookData(sheets);
}

export async function downloadAttendanceTemplateExcel() {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "رجال الفجر";

  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const d1 = fmt(y);
  const d2 = fmt(today);

  const ws = wb.addWorksheet("جدول الحضور", {
    views: [{ rightToLeft: true, state: "frozen", xSplit: 2, ySplit: 1 }],
  });
  ws.columns = [
    { header: "#", key: "n", width: 6 },
    { header: "الاسم والكنية", key: "name", width: 32 },
    { header: d1, key: d1, width: 16 },
    { header: d2, key: d2, width: 16 },
  ];

  ws.addRow({ n: 1, name: "أحمد محمد العلي", [d1]: "✓", [d2]: "✓" });
  ws.addRow({ n: 2, name: "عمر خالد الحسن", [d1]: "", [d2]: "✓" });

  const header = ws.getRow(1);
  header.height = 30;
  header.font = { bold: true, color: { argb: "FF141A2E" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFC89B3C" } };

  ws.eachRow((row) => {
    row.alignment = { horizontal: "center", vertical: "middle" };
    row.getCell(2).alignment = { horizontal: "right", vertical: "middle" };
  });

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "نموذج-استيراد-حضور-رجال-الفجر.xlsx";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
