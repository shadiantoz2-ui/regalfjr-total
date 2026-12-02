import { useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { normalizeName } from "@/lib/arabic";
import { importAttendanceExcelApi } from "@/lib/data";
import {
  downloadAttendanceTemplateExcel,
  parseAttendanceExcelBuffer,
  type ParsedExcelSummary,
} from "@/lib/import-excel";
import type { Student } from "@/lib/types";
import { cn } from "@/lib/utils";

export function ExcelAttendanceUploadCard({ existingStudents }: { existingStudents: Student[] }) {
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedExcelSummary | null>(null);
  const [parseError, setParseError] = useState("");
  const [importResult, setImportResult] = useState<{
    studentsCreated: number;
    studentsMatched: number;
    attendanceRecorded: number;
    attendanceSkipped: number;
  } | null>(null);

  const existingNormSet = useMemo(
    () => new Set(existingStudents.map((s) => normalizeName(s.full_name))),
    [existingStudents],
  );

  const newStudentsCount = useMemo(() => {
    if (!parsed) return 0;
    return parsed.entries.filter((e) => !existingNormSet.has(normalizeName(e.fullName))).length;
  }, [existingNormSet, parsed]);

  const resetSelection = () => {
    setFileName("");
    setParsed(null);
    setParseError("");
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleFile = async (file: File) => {
    setParseError("");
    setImportResult(null);
    setParsed(null);
    setFileName(file.name);

    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".xlsx")) {
      setParseError("يرجى اختيار ملف Excel بصيغة .xlsx");
      return;
    }

    setParsing(true);
    try {
      const buf = await file.arrayBuffer();
      const summary = await parseAttendanceExcelBuffer(buf);
      setParsed(summary);
    } catch {
      setParseError("تعذّر قراءة ملف الإكسل. تأكد من أن الملف غير تالف وبصيغة .xlsx صحيحة.");
    } finally {
      setParsing(false);
    }
  };

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void handleFile(file);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  const confirmImport = async () => {
    if (!parsed || parsed.entries.length === 0) return;
    setImporting(true);
    try {
      const res = await importAttendanceExcelApi(qc, parsed.entries);
      setImportResult(res);
      toast.success(
        `تم حفظ ${res.attendanceRecorded} تسجيل حضور و${res.studentsCreated} طالب جديد في قاعدة البيانات`,
      );
      resetSelection();
    } catch (err) {
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : "تعذّر حفظ بيانات الإكسل في قاعدة البيانات",
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <section className="mt-6 rounded-[2rem] p-6 surface">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display flex items-center gap-2 text-2xl">
            <Upload className="size-6 text-primary" /> رفع ملف إكسل (استيراد الحضور)
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            ارفع ملف Excel يحتوي على أسماء الطلاب وحضورهم اليومي لإضافتهم تلقائياً إلى قاعدة البيانات
            والموقع.
          </p>
        </div>
        <Button
          type="button"
          variant="glass"
          size="sm"
          onClick={() => void downloadAttendanceTemplateExcel()}
          className="h-9 gap-1.5 rounded-xl text-xs"
        >
          <Download className="size-3.5 text-primary" /> تحميل نموذج إكسل
        </Button>
      </div>

      <input
        ref={inputRef}
        id="excel-attendance-upload"
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={onFileChange}
        className="sr-only"
      />

      {!parsed && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "mt-4 flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-5 py-7 text-center transition-colors",
            dragging ? "border-primary bg-primary/10" : "border-border bg-background/30",
          )}
        >
          <div className="grid size-12 place-items-center rounded-2xl border border-primary/30 bg-primary/10 text-primary">
            {parsing ? (
              <Loader2 className="size-6 animate-spin" />
            ) : (
              <FileSpreadsheet className="size-6" />
            )}
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">
              {parsing
                ? `جارِ قراءة الملف ${fileName}...`
                : "اسحب ملف الإكسل (.xlsx) هنا أو اضغط لاختياره"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              يدعم الملف المُصدَّر من الموقع أو أي جدول إكسل يحتوي على عمود الأسماء وأعمدة التواريخ (✓
              أو 1 أو حاضر)
            </p>
          </div>
          <Button
            type="button"
            variant="gold"
            size="lg"
            disabled={parsing}
            onClick={() => inputRef.current?.click()}
            className="rounded-xl"
          >
            <Upload className="size-4" /> اختيار ملف إكسل
          </Button>
        </div>
      )}

      {parseError && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-destructive bg-destructive/15 px-4 py-3 text-sm text-destructive"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" />
            {parseError}
          </span>
          <button
            type="button"
            onClick={resetSelection}
            aria-label="إغلاق رسالة الخطأ"
            className="cursor-pointer rounded-md p-1 hover:bg-destructive/20"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      {parsed && (
        <div className="mt-4 space-y-4 rounded-2xl border border-primary/30 bg-background/40 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <FileSpreadsheet className="size-5 shrink-0 text-primary" />
              <span className="truncate text-sm font-semibold text-foreground" dir="auto">
                {fileName}
              </span>
            </div>
            <button
              type="button"
              onClick={resetSelection}
              disabled={importing}
              aria-label="إلغاء الملف المحدد"
              className="cursor-pointer rounded-lg p-1.5 text-muted-foreground hover:text-destructive"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2.5 text-center">
            <div className="rounded-xl border border-border bg-background/40 px-3 py-2.5">
              <p className="text-xs text-muted-foreground">الطلاب في الملف</p>
              <p className="mt-1 text-xl font-bold text-foreground tabular-nums">
                {parsed.entries.length}
              </p>
              {newStudentsCount > 0 && (
                <p className="mt-0.5 text-[11px] text-primary tabular-nums">
                  {newStudentsCount} جديد
                </p>
              )}
            </div>
            <div className="rounded-xl border border-border bg-background/40 px-3 py-2.5">
              <p className="text-xs text-muted-foreground">الأيام / التواريخ</p>
              <p className="mt-1 text-xl font-bold text-foreground tabular-nums">
                {parsed.uniqueDates.length}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-background/40 px-3 py-2.5">
              <p className="text-xs text-muted-foreground">سجلات الحضور</p>
              <p className="mt-1 text-xl font-bold text-primary tabular-nums">
                {parsed.totalAttendanceMarks}
              </p>
            </div>
          </div>

          {parsed.warnings.length > 0 && (
            <div className="rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-2.5 text-xs text-foreground">
              {parsed.warnings.map((w, idx) => (
                <p key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span>{w}</span>
                </p>
              ))}
            </div>
          )}

          {parsed.entries.length > 0 && (
            <div className="rounded-xl border border-border bg-background/30 px-3.5 py-2.5">
              <p className="text-xs font-medium text-muted-foreground">
                معاينة البيانات المستخرجة:
              </p>
              <ul className="mt-2 divide-y divide-border/60 text-sm">
                {parsed.entries.slice(0, 5).map((entry) => (
                  <li
                    key={entry.fullName}
                    className="flex items-center justify-between gap-2 py-1.5"
                  >
                    <span className="truncate text-foreground">{entry.fullName}</span>
                    <span className="shrink-0 text-xs text-primary tabular-nums">
                      {entry.dates.length} يوم
                    </span>
                  </li>
                ))}
              </ul>
              {parsed.entries.length > 5 && (
                <p className="mt-2 text-center text-xs text-muted-foreground tabular-nums">
                  و {parsed.entries.length - 5} طالب آخر...
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="gold"
              size="lg"
              disabled={importing || parsed.entries.length === 0}
              onClick={() => void confirmImport()}
              className="flex-1 rounded-xl"
            >
              {importing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              حفظ واستيراد البيانات إلى قاعدة البيانات
            </Button>
            <Button
              type="button"
              variant="glass"
              size="lg"
              disabled={importing}
              onClick={resetSelection}
              className="rounded-xl"
            >
              إلغاء
            </Button>
          </div>
        </div>
      )}

      {importResult && (
        <div
          role="status"
          className="mt-4 flex items-start gap-3 rounded-2xl border border-success/40 bg-success/10 px-4 py-3 text-sm"
        >
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" />
          <div className="space-y-1">
            <p className="font-semibold text-foreground">تم استيراد بيانات الإكسل وحفظها بنجاح</p>
            <p className="text-xs text-muted-foreground tabular-nums">
              طلاب جدد: {importResult.studentsCreated} · طلاب موجودون مسبقاً:{" "}
              {importResult.studentsMatched} · سجلات حضور جديدة: {importResult.attendanceRecorded} ·
              مسجّلة مسبقاً: {importResult.attendanceSkipped}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
