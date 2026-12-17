/**
 * The student's card: a PNG with the center name, the student's name and code, and a QR code holding the code
 * (what Door Mode's camera and a USB scanner read). qrcode is loaded only when a card is made.
 */
export async function studentCardPng(o: {
  center: string;
  name: string;
  code: string;
}): Promise<Blob> {
  const QR = await import("qrcode");
  const qr = document.createElement("canvas");
  await QR.toCanvas(qr, o.code, { width: 260, margin: 1, errorCorrectionLevel: "M" });
  const W = 640;
  const H = 360;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, W, H);
  g.strokeStyle = "#d4d4d8";
  g.lineWidth = 2;
  g.strokeRect(1, 1, W - 2, H - 2);
  g.drawImage(qr, W - 300, 50);
  g.fillStyle = "#18181b";
  g.direction = "rtl";
  g.textAlign = "right";
  g.font = "600 22px system-ui, sans-serif";
  g.fillText(o.center, W - 330, 80, 290);
  g.font = "700 30px system-ui, sans-serif";
  g.fillText(o.name, W - 330, 160, 290);
  g.direction = "ltr";
  g.textAlign = "left";
  g.font = "700 40px ui-monospace, monospace";
  g.fillText(o.code, 40, 300, 290);
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make the card."))), "image/png"),
  );
}

/** Shares the card where the device can (phones), else downloads it. */
export async function shareOrDownload(blob: Blob, fileName: string) {
  const file = new File([blob], fileName, { type: "image/png" });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file] });
      return;
    } catch {
      /* cancelled: fall back to a download */
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
