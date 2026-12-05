import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const ARTICLE_SPEC = Object.freeze({
  width: 1584,
  height: 672,
  maxBytes: 120_000, // Strictly <= 120 KB in both decimal (120,000 B) and binary (122,880 B)
});

export const WECHAT_COVER_SPEC = Object.freeze({
  width: 900,
  height: 383,
  maxBytes: 2_000_000,
});

/**
 * Pure-Node WebP header parser supporting VP8, VP8L, and VP8X chunks.
 */
export function inspectWebp(input) {
  const buf = Buffer.isBuffer(input) ? input : readFileSync(input);
  if (buf.length < 30) {
    throw new Error("无效 WebP：文件过小");
  }
  if (
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WEBP"
  ) {
    throw new Error("无效 WebP：缺少 RIFF/WEBP 头标识");
  }
  const chunk = buf.toString("ascii", 12, 16);
  let width = 0;
  let height = 0;

  if (chunk === "VP8 ") {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      throw new Error("无效 WebP VP8 关键帧头");
    }
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else if (chunk === "VP8L") {
    if (buf[20] !== 0x2f) {
      throw new Error("无效 WebP VP8L 签名");
    }
    const bits = buf.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunk === "VP8X") {
    width = buf.readUIntLE(24, 3) + 1;
    height = buf.readUIntLE(27, 3) + 1;
  } else {
    throw new Error(`不支持的 WebP chunk 类型：${chunk}`);
  }

  return { format: "webp", width, height, bytes: buf.length };
}

/**
 * Pure-Node JPEG SOF parser returning exact width, height, and byte length.
 */
export function inspectJpeg(input) {
  const buf = Buffer.isBuffer(input) ? input : readFileSync(input);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error("无效 JPEG：缺少 SOI 魔数");
  }
  let pos = 2;
  while (pos + 4 < buf.length) {
    if (buf[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) break;
    const marker = buf[pos];
    pos += 1;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (pos + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(pos);
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && pos + 7 < buf.length) {
      const height = buf.readUInt16BE(pos + 3);
      const width = buf.readUInt16BE(pos + 5);
      return { format: "jpg", width, height, bytes: buf.length };
    }
    if (segLen < 2) break;
    pos += segLen;
  }
  throw new Error("无效 JPEG：未找到 SOF 尺寸段");
}

export function inspectPng(input) {
  const buf = Buffer.isBuffer(input) ? input : readFileSync(input);
  if (
    buf.length < 24 ||
    buf[0] !== 0x89 ||
    buf.toString("ascii", 1, 4) !== "PNG" ||
    buf.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error("无效 PNG：缺少 PNG/IHDR 头");
  }
  return {
    format: "png",
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length,
  };
}

function defaultExec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
}

export function detectLocalImageCapabilities(execImpl = defaultExec) {
  let hasPillow = false;
  let hasCwebp = false;
  let hasFfmpeg = false;
  try {
    execImpl("python3", ["-c", "import PIL.Image"]);
    hasPillow = true;
  } catch {
    hasPillow = false;
  }
  try {
    execImpl("cwebp", ["-version"]);
    hasCwebp = true;
  } catch {
    hasCwebp = false;
  }
  try {
    execImpl("ffmpeg", ["-version"]);
    hasFfmpeg = true;
  } catch {
    hasFfmpeg = false;
  }
  return { hasPillow, hasCwebp, hasFfmpeg };
}

function centerCropResizeWithPillow(inputPath, outPngOrJpg, width, height, format, quality, execImpl) {
  const pyScript = `
import sys
from PIL import Image
src, dst, w, h, fmt, q = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5], int(sys.argv[6])
with Image.open(src) as im:
    im = im.convert("RGB")
    sw, sh = im.size
    target_ratio = w / h
    cur_ratio = sw / sh
    if cur_ratio > target_ratio:
        new_w = max(1, int(round(sh * target_ratio)))
        left = (sw - new_w) // 2
        im = im.crop((left, 0, left + new_w, sh))
    elif cur_ratio < target_ratio:
        new_h = max(1, int(round(sw / target_ratio)))
        top = (sh - new_h) // 2
        im = im.crop((0, top, sw, top + new_h))
    im = im.resize((w, h), Image.Resampling.LANCZOS)
    if fmt == "JPEG":
        im.save(dst, format="JPEG", quality=q, optimize=True)
    elif fmt == "WEBP":
        im.save(dst, format="WEBP", quality=q, method=6)
    else:
        im.save(dst, format="PNG")
`;
  execImpl("python3", ["-c", pyScript, inputPath, outPngOrJpg, String(width), String(height), format, String(quality)]);
}

function centerCropResizeWithFfmpeg(inputPath, outPath, width, height, quality, execImpl) {
  const vf = `crop='min(iw,ih*${width}/${height})':'min(ih,iw*${height}/${width})',scale=${width}:${height}:flags=lanczos`;
  execImpl("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-vf",
    vf,
    ...(outPath.endsWith(".jpg") || outPath.endsWith(".jpeg") ? ["-q:v", String(Math.max(2, Math.round((100 - quality) / 3)))] : []),
    outPath,
  ]);
}

/**
 * Center-crops and resizes any input image into a strict 21:9 (1584x672) WebP <= 120 KB.
 */
export function processArticleIllustration({
  inputPath,
  outputPath,
  width = ARTICLE_SPEC.width,
  height = ARTICLE_SPEC.height,
  maxBytes = ARTICLE_SPEC.maxBytes,
  execImpl = defaultExec,
} = {}) {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  mkdirSync(path.dirname(absOut), { recursive: true });

  const caps = detectLocalImageCapabilities(execImpl);
  if (!caps.hasPillow && !caps.hasFfmpeg) {
    throw new Error("缺少本地图像处理工具（需要 python3 Pillow 或 ffmpeg + cwebp）");
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-img-"));
  try {
    const croppedPng = path.join(tmpDir, "cropped.png");
    if (caps.hasPillow) {
      centerCropResizeWithPillow(absIn, croppedPng, width, height, "PNG", 95, execImpl);
    } else {
      centerCropResizeWithFfmpeg(absIn, croppedPng, width, height, 95, execImpl);
    }

    const qualities = [42, 32, 26, 20, 14, 10];
    let encodedOk = false;
    for (const q of qualities) {
      if (caps.hasCwebp) {
        execImpl("cwebp", ["-quiet", "-q", String(q), "-m", "6", "-pass", "6", "-af", croppedPng, "-o", absOut]);
      } else if (caps.hasPillow) {
        centerCropResizeWithPillow(croppedPng, absOut, width, height, "WEBP", q, execImpl);
      } else {
        throw new Error("无法编码 WebP：需要 cwebp 或 Pillow");
      }
      const size = statSync(absOut).size;
      if (size <= maxBytes) {
        encodedOk = true;
        break;
      }
    }

    const meta = inspectWebp(absOut);
    if (!encodedOk || meta.bytes > maxBytes) {
      throw new Error(`WebP 体积超限：${meta.bytes} B > ${maxBytes} B`);
    }
    if (meta.width !== width || meta.height !== height) {
      throw new Error(`WebP 尺寸不符：${meta.width}x${meta.height} !== ${width}x${height}`);
    }
    return { outputPath: absOut, ...meta };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Center-crops and resizes a lead/cover image into 900x383 (2.35:1) JPEG for WeChat Draft Box.
 */
export function processWechatCover({
  inputPath,
  outputPath,
  width = WECHAT_COVER_SPEC.width,
  height = WECHAT_COVER_SPEC.height,
  maxBytes = WECHAT_COVER_SPEC.maxBytes,
  execImpl = defaultExec,
} = {}) {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  mkdirSync(path.dirname(absOut), { recursive: true });

  const caps = detectLocalImageCapabilities(execImpl);
  if (!caps.hasPillow && !caps.hasFfmpeg) {
    throw new Error("缺少本地图像处理工具（需要 python3 Pillow 或 ffmpeg）");
  }

  for (const q of [88, 76, 64, 50]) {
    if (caps.hasPillow) {
      centerCropResizeWithPillow(absIn, absOut, width, height, "JPEG", q, execImpl);
    } else {
      centerCropResizeWithFfmpeg(absIn, absOut, width, height, q, execImpl);
    }
    const size = statSync(absOut).size;
    if (size <= maxBytes) break;
  }

  const meta = inspectJpeg(absOut);
  if (meta.bytes > maxBytes) {
    throw new Error(`封面图体积超限：${meta.bytes} B > ${maxBytes} B`);
  }
  if (meta.width !== width || meta.height !== height) {
    throw new Error(`封面图尺寸不符：${meta.width}x${meta.height} !== ${width}x${height}`);
  }
  return { outputPath: absOut, ...meta };
}

/**
 * Converts a local .webp/.png/.jpg image to a WeChat-accepted JPEG file at outputPath.
 */
export function convertToJpegForWechat({ inputPath, outputPath, execImpl = defaultExec } = {}) {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  mkdirSync(path.dirname(absOut), { recursive: true });
  const ext = path.extname(absIn).toLowerCase();

  if (ext === ".jpg" || ext === ".jpeg") {
    copyFileSync(absIn, absOut);
    return { outputPath: absOut, mimeType: "image/jpeg", bytes: statSync(absOut).size };
  }

  const caps = detectLocalImageCapabilities(execImpl);
  if (caps.hasPillow) {
    execImpl("python3", [
      "-c",
      'import sys; from PIL import Image; im = Image.open(sys.argv[1]).convert("RGB"); im.save(sys.argv[2], format="JPEG", quality=88, optimize=True)',
      absIn,
      absOut,
    ]);
  } else if (caps.hasFfmpeg) {
    execImpl("ffmpeg", ["-y", "-i", absIn, "-q:v", "4", absOut]);
  } else {
    throw new Error(`无法将 ${ext} 转为 WeChat 兼容 JPEG：缺少 Pillow 或 ffmpeg`);
  }

  const meta = inspectJpeg(absOut);
  return { outputPath: absOut, mimeType: "image/jpeg", ...meta };
}
