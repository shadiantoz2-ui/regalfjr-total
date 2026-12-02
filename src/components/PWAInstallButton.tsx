import { useState } from "react";
import { Download, Share, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePWAInstall } from "@/hooks/usePWAInstall";
import { cn } from "@/lib/utils";

export function PWAInstallButton({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      try {
        const result = await install();
        if (result === "accepted") {
          toast.success("تم تثبيت التطبيق بنجاح");
          return;
        }
        if (result === "dismissed") {
          return;
        }
      } catch {
        // Fall through to manual guide dialog if native prompt throws
      }
    }
    setGuideOpen(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        aria-label="تثبيت الموقع كتطبيق"
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary/35 bg-primary/15 px-3 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/25 whitespace-nowrap shrink-0",
          className,
        )}
      >
        <Download className="size-3.5 shrink-0" />
        <span className={compact ? "hidden sm:inline" : ""}>تثبيت التطبيق</span>
        {compact && <span className="sm:hidden">تثبيت</span>}
      </button>

      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent dir="rtl" className="rounded-[2rem] border-border surface sm:max-w-md">
          <DialogHeader className="pe-8 text-right sm:text-right">
            <DialogTitle className="font-display flex items-center gap-2 text-2xl text-gradient-gold">
              <Smartphone className="size-5 text-primary" /> تثبيت تطبيق رجال الفجر
            </DialogTitle>
            <DialogDescription>
              يمكنك تثبيت الموقع على جهازك للوصول السريع مثل التطبيقات الأصلية
            </DialogDescription>
          </DialogHeader>

          {isIOS ? (
            <ol className="space-y-2.5 rounded-2xl border border-border bg-background/40 p-4 text-sm text-foreground">
              <li className="flex items-start gap-2">
                <span className="font-bold text-primary">1.</span>
                <span>
                  اضغط على زر المشاركة{" "}
                  <Share className="mx-0.5 inline size-4 align-text-bottom text-primary" /> في شريط
                  متصفح Safari.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-primary">2.</span>
                <span>مرّر للأسفل واختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-primary">3.</span>
                <span>اضغط «إضافة» في الزاوية العلوية ليظهر التطبيق على شاشتك.</span>
              </li>
            </ol>
          ) : (
            <ol className="space-y-2.5 rounded-2xl border border-border bg-background/40 p-4 text-sm text-foreground">
              <li className="flex items-start gap-2">
                <span className="font-bold text-primary">1.</span>
                <span>
                  افتح قائمة المتصفح (⋮ في الجوال أو أيقونة التثبيت في شريط العنوان على الكمبيوتر).
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-primary">2.</span>
                <span>اختر «تثبيت التطبيق» (Install App) أو «إضافة إلى الشاشة الرئيسية».</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-primary">3.</span>
                <span>
                  إذا كنت تفتح الموقع داخل نافذة معاينة، افتحه في تبويب متصفح مستقل ليظهر خيار
                  التثبيت المباشر.
                </span>
              </li>
            </ol>
          )}

          <DialogFooter className="gap-2 sm:justify-start">
            {isInstallable && (
              <Button
                type="button"
                variant="gold"
                onClick={async () => {
                  const outcome = await install();
                  if (outcome === "accepted") {
                    setGuideOpen(false);
                    toast.success("تم تثبيت التطبيق بنجاح");
                  }
                }}
              >
                <Download className="size-4" /> تثبيت الآن
              </Button>
            )}
            <Button type="button" variant="glass" onClick={() => setGuideOpen(false)}>
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
