const SIZE = 64;
const SOURCE_SIZE = 192;
const OPENCV_URL = "https://docs.opencv.org/4.12.0/opencv.js";
let runtime;
let scratch;

export function loadScoring() {
  runtime ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error("OpenCV couldn’t load. Check your connection and try again."));
    };
    const timeout = setTimeout(fail, 40_000);
    script.src = OPENCV_URL;
    script.async = true;
    script.onerror = fail;
    script.onload = () => {
      const ready = (cv) => {
        if (!cv?.Mat || !cv?.distanceTransform) {
          fail();
          return;
        }
        clearTimeout(timeout);
        // This build's thenable resolves to itself, so keep it inside an ordinary object.
        resolve({ cv });
      };
      try {
        if (typeof window.cv?.then === "function") window.cv.then(ready, fail);
        else ready(window.cv);
      } catch {
        fail();
      }
    };
    document.head.append(script);
  }).catch((error) => {
    runtime = undefined;
    throw error;
  });
  return runtime;
}

export function squareImage(source, size = 512) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, size, size);
  const scale = size / Math.max(source.width, source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  context.drawImage(source, (size - width) / 2, (size - height) / 2, width, height);
  return canvas;
}

export function extractFeatures(cv, imageData) {
  const input = cv.matFromImageData(imageData);
  const gray = new cv.Mat();
  const binary = new cv.Mat();
  const resized = new cv.Mat();
  const fitted = new cv.Mat(SIZE, SIZE, cv.CV_8UC1, [0, 0, 0, 0]);
  const outline = new cv.Mat();
  const inverted = new cv.Mat();
  const distance = new cv.Mat();
  let crop;
  let target;
  try {
    cv.cvtColor(input, gray, cv.COLOR_RGBA2GRAY);
    cv.threshold(gray, binary, 211, 255, cv.THRESH_BINARY_INV);
    const bounds = cv.boundingRect(binary);
    if (!bounds.width || !bounds.height) return null;
    const scale = (SIZE - 8) / Math.max(bounds.width, bounds.height);
    const width = Math.max(1, Math.round(bounds.width * scale));
    const height = Math.max(1, Math.round(bounds.height * scale));
    crop = binary.roi(bounds);
    cv.resize(crop, resized, new cv.Size(width, height), 0, 0, cv.INTER_AREA);
    target = fitted.roi(new cv.Rect(Math.floor((SIZE - width) / 2), Math.floor((SIZE - height) / 2), width, height));
    resized.copyTo(target);
    cv.Canny(fitted, outline, 45, 100);
    if (!cv.countNonZero(outline)) return null;
    cv.bitwise_not(outline, inverted);
    cv.distanceTransform(inverted, distance, cv.DIST_L2, cv.DIST_MASK_3);
    return {
      outline: outline.data.slice(),
      distances: Uint8Array.from(distance.data32F, (value) => Math.min(255, Math.round(value * 8))),
      aspect: Math.max(1 / SIZE, Math.min(SIZE, bounds.width / bounds.height)),
    };
  } finally {
    crop?.delete();
    target?.delete();
    for (const mat of [input, gray, binary, resized, fitted, outline, inverted, distance]) mat.delete();
  }
}

export function drawingFeatures(cv, source) {
  if (!scratch) {
    scratch = document.createElement("canvas");
    scratch.width = scratch.height = SOURCE_SIZE;
  }
  const context = scratch.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "white";
  context.fillRect(0, 0, SOURCE_SIZE, SOURCE_SIZE);
  context.drawImage(source, 0, 0, SOURCE_SIZE, SOURCE_SIZE);
  return extractFeatures(cv, context.getImageData(0, 0, SOURCE_SIZE, SOURCE_SIZE));
}

export function packFeatures(features) {
  return {
    outline: btoa(String.fromCharCode(...features.outline)),
    distances: btoa(String.fromCharCode(...features.distances)),
    aspect: features.aspect,
  };
}

export function unpackFeatures(features) {
  return {
    outline: Uint8Array.from(atob(features.outline), (byte) => byte.charCodeAt(0)),
    distances: Uint8Array.from(atob(features.distances), (byte) => byte.charCodeAt(0)),
    aspect: features.aspect,
  };
}

function closestOutlines(outline, distances) {
  let total = 0;
  let count = 0;
  for (let index = 0; index < outline.length; index += 1) {
    if (outline[index] === 0) continue;
    const gap = distances[index] / 28;
    total += Math.exp(-gap * gap / 2);
    count += 1;
  }
  return count ? total / count : 0;
}

export function similarity(drawing, template) {
  if (!drawing) return 0;
  const precision = closestOutlines(drawing.outline, template.distances);
  const coverage = closestOutlines(template.outline, drawing.distances);
  const shape = precision + coverage ? 2 * precision * coverage / (precision + coverage) : 0;
  const proportions = Math.exp(-Math.abs(Math.log(drawing.aspect / template.aspect)));
  return Math.round(100 * shape * (0.8 + proportions * 0.2));
}
