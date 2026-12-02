import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  isAttendancePresentCell,
  parseAttendanceExcelBuffer,
  parseExcelDateValue,
} from "./import-excel";

describe("Excel attendance importer", () => {
  it("parses ISO, DMY, Arabic-digit, and Date cell values cleanly", () => {
    expect(parseExcelDateValue("2026-11-27")).toBe("2026-11-27");
    expect(parseExcelDateValue("الجمعة، 27 نوفمبر\n2026-11-27")).toBe("2026-11-27");
    expect(parseExcelDateValue("26/11/2026")).toBe("2026-11-26");
    expect(parseExcelDateValue("٢٥-١١-٢٠٢٦")).toBe("2026-11-25");
    expect(parseExcelDateValue(new Date(Date.UTC(2026, 10, 24)))).toBe("2026-11-24");
    expect(parseExcelDateValue("عدد أيام الحضور")).toBeNull();
  });

  it("recognizes Arabic and symbol attendance markers", () => {
    expect(isAttendancePresentCell("✓")).toBe(true);
    expect(isAttendancePresentCell("حاضر")).toBe(true);
    expect(isAttendancePresentCell("1")).toBe(true);
    expect(isAttendancePresentCell(1)).toBe(true);
    expect(isAttendancePresentCell(true)).toBe(true);
    expect(isAttendancePresentCell("نعم")).toBe(true);
    expect(isAttendancePresentCell("")).toBe(false);
    expect(isAttendancePresentCell(0)).toBe(false);
    expect(isAttendancePresentCell("غائب")).toBe(false);
    expect(isAttendancePresentCell("-")).toBe(false);
  });

  it("parses an exported two-sheet workbook using the editable grid sheet without double-counting", async () => {
    const wb = new ExcelJS.Workbook();
    const grid = wb.addWorksheet("جدول الحضور");
    grid.addRow([
      "#",
      "الاسم والكنية",
      "عدد أيام الحضور",
      "26 نوفمبر\n2026-11-26",
      "27 نوفمبر\n2026-11-27",
    ]);
    grid.addRow([1, "أحمد محمد العلي", 2, "✓", "✓"]);
    grid.addRow([2, "عمر خالد الحسن", 1, "", "حاضر"]);
    grid.addRow([3, "يوسف علي المحمد", 0, "", ""]);

    const summary = wb.addWorksheet("أيام حضور كل طالب");
    summary.addRow(["#", "الاسم والكنية", "عدد الأيام", "الأيام التي حضر بها"]);
    summary.addRow([1, "أحمد محمد العلي", 1, "2026-11-24"]);

    const buf = await wb.xlsx.writeBuffer();
    const parsed = await parseAttendanceExcelBuffer(new Uint8Array(buf as ArrayBuffer));

    expect(parsed.warnings).toEqual([]);
    expect(parsed.uniqueDates).toEqual(["2026-11-26", "2026-11-27"]);
    expect(parsed.totalAttendanceMarks).toBe(3);
    expect(parsed.entries).toEqual([
      { fullName: "أحمد محمد العلي", dates: ["2026-11-26", "2026-11-27"] },
      { fullName: "عمر خالد الحسن", dates: ["2026-11-27"] },
      { fullName: "يوسف علي المحمد", dates: [] },
    ]);
  });

  it("parses a long-format sheet (student name + single date column) and merges duplicate student names", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("الحضور");
    ws.addRow(["اسم الطالب", "التاريخ", "الحالة"]);
    ws.addRow(["عبد الله السالم", "2026-11-25", "حاضر"]);
    ws.addRow(["عبدالله السالم", "26/11/2026", "✓"]);
    ws.addRow(["عبدالله السالم", "27/11/2026", "غائب"]);

    const buf = await wb.xlsx.writeBuffer();
    const parsed = await parseAttendanceExcelBuffer(new Uint8Array(buf as ArrayBuffer));

    expect(parsed.entries).toEqual([
      { fullName: "عبد الله السالم", dates: ["2026-11-25", "2026-11-26"] },
    ]);
    expect(parsed.totalAttendanceMarks).toBe(2);
  });

  it("parses a per-student summary list sheet when no grid sheet exists", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("أيام حضور كل طالب");
    ws.addRow(["#", "الاسم والكنية", "عدد الأيام", "الأيام التي حضر بها"]);
    ws.addRow([1, "طارق زياد العلي", 2, "2026-11-25   ،   2026-11-27"]);

    const buf = await wb.xlsx.writeBuffer();
    const parsed = await parseAttendanceExcelBuffer(new Uint8Array(buf as ArrayBuffer));

    expect(parsed.entries).toEqual([
      { fullName: "طارق زياد العلي", dates: ["2026-11-25", "2026-11-27"] },
    ]);
    expect(parsed.totalAttendanceMarks).toBe(2);
  });
});
