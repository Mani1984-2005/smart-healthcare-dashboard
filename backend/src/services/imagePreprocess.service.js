import sharp from 'sharp';
import path from 'path';
import { logger } from '../utils/logger.js';

const MIN_IMAGE_DIM = 16;
const MAX_IMAGE_DIM = 16000;
const LOW_RES_LONG_EDGE = 600;
const TARGET_UPSCALE_LONG_EDGE = 1800;
const MAX_UPSCALE_FACTOR = 4;

/**
 * Computes grayscale image quality statistics (mean, contrast standard deviation,
 * Laplacian edge-variance sharpness proxy) from a raw single-channel pixel buffer.
 */
function analyzeGrayscaleBuffer(data, width, height) {
  const total = width * height;
  if (total === 0) {
    return { mean: 0, stdDev: 0, sharpness: 0, darkPixelRatio: 0 };
  }

  let sum = 0;
  let darkCount = 0;
  for (let i = 0; i < total; i += 1) {
    const v = data[i];
    sum += v;
    if (v < 128) darkCount += 1;
  }
  const mean = sum / total;

  let varSum = 0;
  for (let i = 0; i < total; i += 1) {
    const diff = data[i] - mean;
    varSum += diff * diff;
  }
  const stdDev = Math.sqrt(varSum / total);

  // Laplacian variance on interior pixels as a lightweight blur/sharpness metric
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  const strideY = Math.max(1, Math.floor(height / 300));
  const strideX = Math.max(1, Math.floor(width / 300));
  for (let y = 1; y < height - 1; y += strideY) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x += strideX) {
      const idx = rowOffset + x;
      const lap =
        4 * data[idx] -
        data[idx - 1] -
        data[idx + 1] -
        data[idx - width] -
        data[idx + width];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount += 1;
    }
  }
  let sharpness = 0;
  if (lapCount > 0) {
    const lapMean = lapSum / lapCount;
    sharpness = Math.sqrt(Math.max(0, lapSqSum / lapCount - lapMean * lapMean));
  }

  return {
    mean: Number(mean.toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
    sharpness: Number(sharpness.toFixed(2)),
    darkPixelRatio: Number((darkCount / total).toFixed(4)),
  };
}

/**
 * Computes Otsu's optimal global threshold on a single-channel 8-bit buffer.
 */
function computeOtsuThreshold(data) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 1) {
    hist[data[i]] += 1;
  }

  const total = data.length;
  let sumAll = 0;
  for (let t = 0; t < 256; t += 1) {
    sumAll += t * hist[t];
  }

  let sumB = 0;
  let wB = 0;
  let maxBetweenVar = -1;
  let threshold = 150;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const betweenVar = wB * wF * (mB - mF) * (mB - mF);
    if (betweenVar > maxBetweenVar) {
      maxBetweenVar = betweenVar;
      threshold = t;
    }
  }

  return Math.max(40, Math.min(220, threshold));
}

/**
 * Estimates small text-line skew angle (-8 deg to +8 deg) by maximizing the
 * variance of horizontal row projections (aligned horizontal text lines create
 * sharper peaks and valleys across rows).
 */
async function estimateDeskewAngle(grayscaleBuffer, width, height) {
  if (width < 160 || height < 160) return 0;

  // Downsample preview for fast projection scoring
  const previewMax = 360;
  const scale = Math.min(1, previewMax / Math.max(width, height));
  const pW = Math.max(64, Math.round(width * scale));
  const pH = Math.max(64, Math.round(height * scale));

  const preview = await sharp(grayscaleBuffer, {
    raw: { width, height, channels: 1 },
  })
    .resize(pW, pH, { fit: 'inside' })
    .normalize()
    .png()
    .toBuffer();

  const candidateAngles = [-8, -6, -4, -2, 0, 2, 4, 6, 8];
  let baselineScore = 0;
  let bestScore = -1;
  let bestAngle = 0;

  for (const angle of candidateAngles) {
    const { data, info } = await sharp(preview)
      .rotate(angle, { background: { r: 255, g: 255, b: 255 } })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const rw = info.width;
    const rh = info.height;
    const rowSums = new Float64Array(rh);
    for (let y = 0; y < rh; y += 1) {
      let s = 0;
      const offset = y * rw;
      for (let x = 0; x < rw; x += 1) {
        s += 255 - data[offset + x];
      }
      rowSums[y] = s / rw;
    }

    let mean = 0;
    for (let y = 0; y < rh; y += 1) mean += rowSums[y];
    mean /= rh;

    let variance = 0;
    for (let y = 0; y < rh; y += 1) {
      const d = rowSums[y] - mean;
      variance += d * d;
    }
    variance /= rh;

    if (angle === 0) baselineScore = variance;
    if (variance > bestScore) {
      bestScore = variance;
      bestAngle = angle;
    }
  }

  // Only apply deskew when improvement is meaningful (>15% variance gain)
  if (bestAngle !== 0 && baselineScore > 0 && bestScore > baselineScore * 1.15) {
    return bestAngle;
  }
  return 0;
}

/**
 * Inspects image dimensions and visual quality (blank, blurry, low-resolution)
 * without mutating the original file.
 */
export async function validateImageQuality(inputPath) {
  const oriented = sharp(inputPath).rotate();
  const metadata = await oriented.metadata();

  const width = metadata.width || 0;
  const height = metadata.height || 0;

  if (width < MIN_IMAGE_DIM || height < MIN_IMAGE_DIM) {
    throw new Error(
      `Image dimensions (${width}x${height}) are too small for prescription OCR (minimum ${MIN_IMAGE_DIM}x${MIN_IMAGE_DIM}px).`
    );
  }
  if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    throw new Error(
      `Image dimensions (${width}x${height}) exceed the maximum supported size (${MAX_IMAGE_DIM}x${MAX_IMAGE_DIM}px).`
    );
  }

  // Compute quality stats on a bounded grayscale sample for speed
  const sampleMax = 900;
  const { data, info } = await oriented
    .clone()
    .grayscale()
    .resize({
      width: Math.min(width, sampleMax),
      height: Math.min(height, sampleMax),
      fit: 'inside',
      withoutEnlargement: true,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const stats = analyzeGrayscaleBuffer(data, info.width, info.height);
  const longEdge = Math.max(width, height);
  const isBlank = stats.stdDev < 2.5;
  const isLowResolution = longEdge < LOW_RES_LONG_EDGE;
  const isBlurry = !isBlank && stats.sharpness < 14;

  const warnings = [];
  if (isBlank) {
    warnings.push(
      'Image appears blank or lacks readable contrast — OCR text may be empty or unreliable.'
    );
  }
  if (isLowResolution) {
    warnings.push(
      `Low-resolution image detected (${width}x${height}px) — upscaled for OCR; pharmacist must inspect original closely.`
    );
  }
  if (isBlurry) {
    warnings.push(
      'Image appears blurry or out of focus — verify all medicine names and strengths manually.'
    );
  }

  return {
    width,
    height,
    format: metadata.format || null,
    orientation: metadata.orientation || 1,
    isBlank,
    isBlurry,
    isLowResolution,
    contrastStdDev: stats.stdDev,
    sharpnessScore: stats.sharpness,
    warnings,
  };
}

/**
 * Preprocesses a prescription image strictly on a derived copy (preserving the
 * original uploaded image untouched):
 *  1. EXIF orientation correction
 *  2. Optional region cropping
 *  3. Grayscale conversion
 *  4. Noise reduction (median filter)
 *  5. Resolution optimization (upscaling small scans with Lanczos3)
 *  6. Deskewing (horizontal projection variance estimation)
 *  7. Contrast enhancement (histogram normalization + linear stretch)
 *  8. Illumination-compensated adaptive/Otsu binarization for uneven lighting
 *
 * Returns the path to the derived preprocessed image, dimensions, applied steps,
 * and image quality diagnostics.
 */
export async function preprocessImage(inputPath, options = {}) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  const outputPath = path.join(dir, `${base}-preprocessed.png`);

  const stepsApplied = [];
  const quality = await validateImageQuality(inputPath);

  let pipeline = sharp(inputPath).rotate(); // auto-orient via EXIF
  stepsApplied.push('exif_orientation');

  // Optional caller-requested crop region (e.g., pharmacist zooms to Rx body)
  if (
    options.cropRegion &&
    typeof options.cropRegion === 'object' &&
    options.cropRegion.width >= MIN_IMAGE_DIM &&
    options.cropRegion.height >= MIN_IMAGE_DIM
  ) {
    const left = Math.max(0, Math.min(quality.width - MIN_IMAGE_DIM, Math.round(options.cropRegion.left || 0)));
    const top = Math.max(0, Math.min(quality.height - MIN_IMAGE_DIM, Math.round(options.cropRegion.top || 0)));
    const cropWidth = Math.min(quality.width - left, Math.round(options.cropRegion.width));
    const cropHeight = Math.min(quality.height - top, Math.round(options.cropRegion.height));
    pipeline = pipeline.extract({ left, top, width: cropWidth, height: cropHeight });
    stepsApplied.push('region_crop');
  }

  pipeline = pipeline.grayscale();
  stepsApplied.push('grayscale');

  // Median noise reduction (skip on very small images to avoid erasing fine strokes)
  const longEdge = Math.max(quality.width, quality.height);
  if (longEdge >= 200) {
    pipeline = pipeline.median(3);
    stepsApplied.push('noise_reduction_median');
  }

  // Resolution optimization for low-res camera captures
  if (longEdge > 0 && longEdge < TARGET_UPSCALE_LONG_EDGE) {
    const scale = Math.min(MAX_UPSCALE_FACTOR, TARGET_UPSCALE_LONG_EDGE / longEdge);
    const targetWidth = Math.max(1, Math.round(quality.width * scale));
    const targetHeight = Math.max(1, Math.round(quality.height * scale));
    pipeline = pipeline.resize({
      width: targetWidth,
      height: targetHeight,
      fit: 'fill',
      kernel: sharp.kernel.lanczos3,
    });
    stepsApplied.push('resolution_upscale');
  }

  // Materialize grayscale intermediate buffer for deskew & adaptive binarization
  const { data: grayData, info: grayInfo } = await pipeline
    .normalize()
    .raw()
    .toBuffer({ resolveWithObject: true });
  stepsApplied.push('contrast_normalization');

  let workingData = grayData;
  let workingWidth = grayInfo.width;
  let workingHeight = grayInfo.height;
  let deskewAngleDeg = 0;

  if (!quality.isBlank && options.enableDeskew !== false) {
    deskewAngleDeg = await estimateDeskewAngle(workingData, workingWidth, workingHeight);
    if (deskewAngleDeg !== 0) {
      const rotated = await sharp(workingData, {
        raw: { width: workingWidth, height: workingHeight, channels: 1 },
      })
        .rotate(deskewAngleDeg, { background: { r: 255, g: 255, b: 255 } })
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      workingData = rotated.data;
      workingWidth = rotated.info.width;
      workingHeight = rotated.info.height;
      stepsApplied.push(`deskew_${deskewAngleDeg}deg`);
    }
  }

  let finalPipeline;
  if (!quality.isBlank && workingWidth >= 64 && workingHeight >= 64) {
    // Illumination-compensated adaptive binarization: estimate local background
    // using a wide Gaussian blur, flatten shadows/uneven lighting, then threshold
    // using Otsu's automatic threshold.
    const { data: bgData } = await sharp(workingData, {
      raw: { width: workingWidth, height: workingHeight, channels: 1 },
    })
      .blur(15)
      .raw()
      .toBuffer({ resolveWithObject: true });

    const flattened = Buffer.allocUnsafe(workingData.length);
    for (let i = 0; i < workingData.length; i += 1) {
      const bg = Math.max(1, bgData[i]);
      const normalized = Math.min(255, Math.round((workingData[i] / bg) * 240));
      flattened[i] = normalized;
    }

    const otsuThreshold = computeOtsuThreshold(flattened);
    const binarized = Buffer.allocUnsafe(flattened.length);
    for (let i = 0; i < flattened.length; i += 1) {
      binarized[i] = flattened[i] >= otsuThreshold ? 255 : 0;
    }

    stepsApplied.push('adaptive_illumination_binarization');
    finalPipeline = sharp(binarized, {
      raw: { width: workingWidth, height: workingHeight, channels: 1 },
    }).sharpen();
  } else {
    // Uniform/tiny image fallback preserves compatibility with synthetic test fixtures
    stepsApplied.push('global_threshold_fallback');
    finalPipeline = sharp(workingData, {
      raw: { width: workingWidth, height: workingHeight, channels: 1 },
    })
      .sharpen()
      .threshold(150, { grayscale: true });
  }

  const info = await finalPipeline.png({ quality: 90 }).toFile(outputPath);

  logger.info('Image preprocessed for OCR', {
    width: info.width,
    height: info.height,
    deskewAngleDeg,
    stepsCount: stepsApplied.length,
    warningCount: quality.warnings.length,
  });

  return {
    preprocessedPath: outputPath,
    width: info.width,
    height: info.height,
    originalWidth: quality.width,
    originalHeight: quality.height,
    deskewAngleDeg,
    stepsApplied,
    quality,
  };
}

export function isImageMimeType(mime) {
  return typeof mime === 'string' && mime.startsWith('image/');
}
