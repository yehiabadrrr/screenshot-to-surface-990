import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window {
    BarcodeDetector?: new (o: { formats: string[] }) => Detector;
  }
}

/**
 * Camera scanning of a student card's QR code. Uses the browser's BarcodeDetector where it exists; otherwise
 * jsqr, loaded only now that the camera is open (owner's change 6). A USB scanner needs none of this: it types
 * into the search box.
 */
export function Scanner({
  onClose,
  onCode,
}: {
  onClose: () => void;
  onCode: (code: string) => void;
}) {
  const { t } = useI18n();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(onCode);
  done.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let frame = 0;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
      } catch {
        setError("Allow the camera to scan, or type the code.");
        return;
      }
      if (stopped || !video.current) return stream.getTracks().forEach((tr) => tr.stop());
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      const native = window.BarcodeDetector
        ? new window.BarcodeDetector({ formats: ["qr_code"] })
        : null;
      const jsQR = native ? null : (await import("jsqr")).default;
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const tick = async () => {
        if (stopped || !video.current) return;
        const v = video.current;
        if (v.readyState >= 2 && v.videoWidth) {
          let text: string | undefined;
          if (native) {
            text = (await native.detect(v).catch(() => []))[0]?.rawValue;
          } else if (jsQR && ctx) {
            const w = Math.min(640, v.videoWidth);
            const h = Math.round((v.videoHeight / v.videoWidth) * w);
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            text = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data;
          }
          if (text && !stopped) {
            stopped = true;
            done.current(text.trim());
            return;
          }
        }
        frame = requestAnimationFrame(() => void tick());
      };
      void tick();
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md p-3">
        <DialogTitle>{t("Scan a card")}</DialogTitle>
        <DialogDescription>
          {t("Point the camera at the QR code on the student's card.")}
        </DialogDescription>
        {error ? (
          <p className="rounded-lg bg-warning-soft p-3 text-ui">{t(error)}</p>
        ) : (
          <video
            ref={video}
            muted
            playsInline
            className="aspect-square w-full rounded-lg bg-black object-cover"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
