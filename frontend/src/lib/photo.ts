// photo.ts — picking a profile photo: what we accept, how we frame it, what we send (Ф4 §P2).
//
// THE DIVISION OF LABOUR WITH THE SERVER. `apps/accounts/services.sanitize_avatar` is the
// authority: it re-decodes whatever arrives, crops it square, resizes it to 512 and re-encodes it
// as JPEG, and that derivative is what gets stored. Nothing here is a security control — a
// hostile client simply would not run it. What this file buys is the two things a server round
// trip cannot:
//
//   1. The person sees the exact square that will be stored, BEFORE it is stored. Hence
//      `centerSquareBox`, which is a line-for-line twin of the Python function of the same name,
//      down to which side the odd leftover pixel is dropped from. If the two ever disagree the
//      preview becomes a lie, so both are pinned by tests that assert the same numbers.
//   2. A 6 MB phone photo becomes a ~50 KB upload before it leaves the device. On a hotel
//      wifi that is the difference between "done" and "still spinning".
//
// The size and type checks are the same deal: the server rejects the same files with the same
// limits, but it can only do so after the bytes have been uploaded — which for the >5 MB case is
// precisely the wait the check exists to avoid.

/** The largest file we will even open. Mirrors `MAX_AVATAR_BYTES` on the server (5 MB). */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** The stored square. Mirrors `AVATAR_SIZE_PX`. */
export const PHOTO_SIZE_PX = 512;

/** JPEG quality for the client re-encode. Mirrors the server's 85. */
export const PHOTO_JPEG_QUALITY = 0.85;

/** Why a chosen file was refused before any upload was attempted. */
export type PhotoFileRejection = "type" | "size";

/**
 * The `(left, top, right, bottom)` box of the largest centred square in a `width`×`height` image.
 *
 * The twin of `apps.accounts.services.center_square_box`. Floor division on the offset means an
 * odd leftover pixel is dropped from the RIGHT/BOTTOM — arbitrary, but it has to be decided
 * somewhere, and both implementations decide it the same way so the preview matches the upload.
 */
export function centerSquareBox(
  width: number,
  height: number,
): [left: number, top: number, right: number, bottom: number] {
  const side = Math.min(width, height);
  const left = Math.floor((width - side) / 2);
  const top = Math.floor((height - side) / 2);
  return [left, top, left + side, top + side];
}

/**
 * Check a picked file before touching it. Returns `null` when it is fine.
 *
 * The type check reads `file.type`, which is the BROWSER'S sniff of the file the user picked, not
 * a claim from the network — a different trust level from the server's, where the equivalent
 * header would be attacker-controlled and is therefore ignored in favour of decoding the bytes.
 * Here it is exactly the right check: it is how we tell "you picked a PDF" apart from "you picked
 * a photo", which is a helpfulness question, not a security one.
 */
export function validatePhotoFile(file: File): PhotoFileRejection | null {
  if (!file.type.startsWith("image/")) return "type";
  if (file.size > MAX_PHOTO_BYTES) return "size";
  return null;
}

/** The copy for each rejection (Ф4 §P2 — "по паттерну ошибок"). */
export const PHOTO_REJECTION_TEXT: Record<PhotoFileRejection, string> = {
  type: "Это не изображение. Выберите фото — JPEG, PNG или WebP.",
  size: "Файл больше 5 МБ. Выберите фото поменьше.",
};

/**
 * Draw the centred square of `source` into a `512×512` JPEG blob.
 *
 * Split out from `cropFileToSquareJpeg` so the canvas work is testable against a stub source and
 * the file-decoding half (which needs a real image decoder) stays separate. `drawImage` with the
 * 9-argument form does the crop and the scale in one step — no intermediate canvas.
 */
export async function drawSquareJpeg(
  source: CanvasImageSource,
  width: number,
  height: number,
): Promise<Blob> {
  const [left, top, right, bottom] = centerSquareBox(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = PHOTO_SIZE_PX;
  canvas.height = PHOTO_SIZE_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.drawImage(source, left, top, right - left, bottom - top, 0, 0, PHOTO_SIZE_PX, PHOTO_SIZE_PX);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("toBlob returned null"))),
      "image/jpeg",
      PHOTO_JPEG_QUALITY,
    );
  });
}

/**
 * Decode a picked file and return its centred square as a 512×512 JPEG blob.
 *
 * `createImageBitmap` is the fast path (it decodes off the main thread, which matters for a 12 MP
 * phone photo on a phone). The `<img>` + object-URL fallback covers browsers without it; the URL
 * is revoked in `finally` either way, because an un-revoked object URL pins the whole decoded
 * image in memory for the life of the document and this screen can be used repeatedly.
 */
export async function cropFileToSquareJpeg(file: File): Promise<Blob> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    try {
      return await drawSquareJpeg(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close?.();
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    return await drawSquareJpeg(img, img.naturalWidth, img.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** `<img>`-based decode. Rejects on a file the browser cannot render (a renamed .txt). */
function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image failed to decode"));
    img.src = url;
  });
}
