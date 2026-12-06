/**
 * Center logos are stored in the center row as a small embedded image (centers.logo_data, at most 60,000
 * characters), so no storage bucket or storage policy is needed. The browser scales the picked file to fit
 * 256 × 256 and encodes it as WebP (PNG where WebP is unsupported), lowering quality until it fits.
 */
export const LOGO_MAX_CHARS = 60_000;
const SIDE = 256;

const load = (file: File) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This file is not an image."));
    };
    img.src = url;
  });

export async function resizeLogo(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("This file is not an image.");
  const img = await load(file);
  const scale = Math.min(1, SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  for (const side of [1, 0.75, 0.5]) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * side));
    canvas.height = Math.max(1, Math.round(h * side));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot resize images.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.9, 0.75, 0.6, 0.45]) {
      let data = canvas.toDataURL("image/webp", q);
      if (!data.startsWith("data:image/webp")) data = canvas.toDataURL("image/png");
      if (data.length <= LOGO_MAX_CHARS) return data;
    }
  }
  throw new Error("This image is too detailed. Try a simpler logo.");
}
