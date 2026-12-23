import { createChromaVideoRenderer } from "./lib/chroma-video-renderer.js?v=6";

const asset = (path) => new URL(path, import.meta.url).href;

const stage = document.querySelector(".motion-stage");
const hint = document.querySelector(".motion-hint") ?? { textContent: "" };
const introCanvas = stage?.querySelector(".canvas-intro");
const sleepCanvas = stage?.querySelector(".canvas-sleep");
const wakeCanvas = stage?.querySelector(".canvas-wake");
const gazeCanvas = stage?.querySelector(".canvas-gaze");
const fallback = stage?.querySelector(".motion-fallback");

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const setLayer = (layer) => {
  stage.dataset.layer = layer;
};

const showFallback = (posterPath, message) => {
  if (fallback && posterPath) fallback.src = asset(posterPath);
  stage.dataset.mode = "fallback";
  stage.dataset.state = "awake";
  if (message) hint.textContent = message;
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
};

const sampleCornerKeyColor = (video) => {
  try {
    const w = 64;
    const h = 64;
    const offscreen = document.createElement("canvas");
    offscreen.width = w;
    offscreen.height = h;
    const ctx = offscreen.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const points = [
      [4, 4],
      [w - 5, 4],
      [4, h - 5],
      [w - 5, h - 5],
    ];
    const samples = [];
    for (const [x, y] of points) {
      const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
      if (g - Math.max(r, b) > 35) samples.push([r, g, b]);
    }
    if (samples.length < 2) return null;
    return [
      median(samples.map((p) => p[0])),
      median(samples.map((p) => p[1])),
      median(samples.map((p) => p[2])),
    ];
  } catch {
    return null;
  }
};

// 静态家具区域（y ∈ [54%, 93%]：咖啡杯、粉书、木桌、桌腿、椅腿、帆布鞋）像素级特征提取与 2D 模板配准
const PROBE_W = 120;
const PROBE_H = 214;
const PROBE_Y0 = Math.floor(PROBE_H * 0.54);
const PROBE_Y1 = Math.floor(PROBE_H * 0.93);
const PROBE_ANCHOR_X = 0.5;
const PROBE_ANCHOR_Y = 0.74;
const PROBE_ANCHOR_V = 1 - PROBE_ANCHOR_Y;

const probeCanvas = document.createElement("canvas");
probeCanvas.width = PROBE_W;
probeCanvas.height = PROBE_H;
const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });

const captureProbeFeatures = (source) => {
  if (!probeCtx || !source) return null;
  try {
    probeCtx.drawImage(source, 0, 0, PROBE_W, PROBE_H);
    const data = probeCtx.getImageData(0, 0, PROBE_W, PROBE_H).data;
    const total = PROBE_W * PROBE_H;
    const fg = new Uint8Array(total);
    const luma = new Uint8Array(total);
    for (let i = 0, p = 0; p < total; i += 4, p += 1) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const isGreen = g - Math.max(r, b) > 25 && g > 75;
      fg[p] = isGreen ? 0 : 255;
      luma[p] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    }
    return { w: PROBE_W, h: PROBE_H, fg, luma };
  } catch {
    return null;
  }
};

const sampleBilinear = (arr, w, h, x, y) => {
  const cx = clamp(x, 0, w - 1.001);
  const cy = clamp(y, 0, h - 1.001);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const idx = y0 * w + x0;
  const top = arr[idx] + (arr[idx + 1] - arr[idx]) * fx;
  const bot = arr[idx + w] + (arr[idx + w + 1] - arr[idx + w]) * fx;
  return top + (bot - top) * fy;
};

const blurFeatures = (arr, w, h, radius) => {
  if (radius <= 0) return arr;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      let count = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      for (let k = x0; k <= x1; k += 1) {
        sum += arr[row + k];
        count += 1;
      }
      tmp[row + x] = sum / count;
    }
  }
  for (let x = 0; x < w; x += 1) {
    for (let y = 0; y < h; y += 1) {
      let sum = 0;
      let count = 0;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(h - 1, y + radius);
      for (let k = y0; k <= y1; k += 1) {
        sum += tmp[k * w + x];
        count += 1;
      }
      out[y * w + x] = sum / count;
    }
  }
  return out;
};

const computeFgMoments = (fg, w, h) => {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumYY = 0;
  for (let y = PROBE_Y0; y <= PROBE_Y1; y += 1) {
    const row = y * w;
    const yn = (y + 0.5) / h;
    for (let x = 2; x < w - 2; x += 1) {
      if (fg[row + x] > 127) {
        const xn = (x + 0.5) / w;
        count += 1;
        sumX += xn;
        sumY += yn;
        sumXX += xn * xn;
        sumYY += yn * yn;
      }
    }
  }
  if (count < 20) return null;
  const cx = sumX / count;
  const cy = sumY / count;
  const stdX = Math.sqrt(Math.max(1e-6, sumXX / count - cx * cx));
  const stdY = Math.sqrt(Math.max(1e-6, sumYY / count - cy * cy));
  return { cx, cy, stdX, stdY };
};

const registerStaticFurniture = (refFeat, curFeat, bounds = {}) => {
  const identity = { scaleX: 1, scaleY: 1, shiftX: 0, shiftY: 0, beforeErr: 0, afterErr: 0 };
  if (!refFeat || !curFeat) return identity;

  const w = refFeat.w;
  const h = refFeat.h;
  const scaleMin = bounds.scaleMin ?? 0.94;
  const scaleMax = bounds.scaleMax ?? 1.06;
  const shiftMax = bounds.shiftMax ?? 0.04;
  const shiftSearchMax = shiftMax + 0.02;

  // 以参考静态家具真实质心为搜索中心，使 scale 与 shift 正交解耦
  const refM = computeFgMoments(refFeat.fg, w, h);
  const curM = computeFgMoments(curFeat.fg, w, h);
  const cxRef = refM ? refM.cx : PROBE_ANCHOR_X;
  const cyRef = refM ? refM.cy : PROBE_ANCHOR_Y;

  const sampleX = [];
  const sampleY = [];
  const sampleFgSharp = [];
  const sampleLumaSharp = [];
  for (let y = PROBE_Y0; y <= PROBE_Y1; y += 2) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += 2) {
      const idx = row + x;
      sampleX.push((x + 0.5) / w);
      sampleY.push((y + 0.5) / h);
      sampleFgSharp.push(refFeat.fg[idx]);
      sampleLumaSharp.push(refFeat.luma[idx]);
    }
  }
  const n = sampleX.length;
  if (!n) return identity;

  const refFgBlur = blurFeatures(refFeat.fg, w, h, 2);
  const refLumaBlur = blurFeatures(refFeat.luma, w, h, 2);
  const curFgBlur = blurFeatures(curFeat.fg, w, h, 2);
  const curLumaBlur = blurFeatures(curFeat.luma, w, h, 2);
  const sampleFgBlur = [];
  const sampleLumaBlur = [];
  for (let y = PROBE_Y0; y <= PROBE_Y1; y += 2) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += 2) {
      const idx = row + x;
      sampleFgBlur.push(refFgBlur[idx]);
      sampleLumaBlur.push(refLumaBlur[idx]);
    }
  }

  const evalErrAt = (sx, sy, dxC, dyC, cFg, cLuma, sFg, sLuma) => {
    let total = 0;
    for (let i = 0; i < n; i += 1) {
      const cx = (sampleX[i] - cxRef) / sx + cxRef + dxC;
      const cy = (sampleY[i] - cyRef) / sy + cyRef + dyC;
      const px = cx * w - 0.5;
      const py = cy * h - 0.5;
      const cfg = sampleBilinear(cFg, w, h, px, py);
      const cluma = sampleBilinear(cLuma, w, h, px, py);
      total += 1.5 * Math.abs(cfg - sFg[i]) + Math.abs(cluma - sLuma[i]);
    }
    return total / n;
  };

  const beforeErr = evalErrAt(
    1,
    1,
    0,
    0,
    curFeat.fg,
    curFeat.luma,
    sampleFgSharp,
    sampleLumaSharp,
  );

  // 质心/标准差初值与单位变换择优起点
  let bestSX = 1;
  let bestSY = 1;
  let bestDXC = 0;
  let bestDYC = 0;
  let bestErrBlur = evalErrAt(1, 1, 0, 0, curFgBlur, curLumaBlur, sampleFgBlur, sampleLumaBlur);

  if (refM && curM) {
    const sx0 = clamp(refM.stdX / curM.stdX, scaleMin, scaleMax);
    const sy0 = clamp(refM.stdY / curM.stdY, scaleMin, scaleMax);
    const dxC0 = clamp(curM.cx - refM.cx, -shiftSearchMax, shiftSearchMax);
    const dyC0 = clamp(curM.cy - refM.cy, -shiftSearchMax, shiftSearchMax);
    const candErr = evalErrAt(
      sx0,
      sy0,
      dxC0,
      dyC0,
      curFgBlur,
      curLumaBlur,
      sampleFgBlur,
      sampleLumaBlur,
    );
    if (candErr < bestErrBlur) {
      bestErrBlur = candErr;
      bestSX = sx0;
      bestSY = sy0;
      bestDXC = dxC0;
      bestDYC = dyC0;
    }
  }

  const optimizeLevel = (stages, cFg, cLuma, sFg, sLuma) => {
    let best = evalErrAt(bestSX, bestSY, bestDXC, bestDYC, cFg, cLuma, sFg, sLuma);
    for (const { dScale, dShift } of stages) {
      let improved = true;
      let guard = 0;
      while (improved && guard < 20) {
        improved = false;
        guard += 1;
        for (const dir of [-1, 1]) {
          const ndx = clamp(bestDXC + dir * dShift, -shiftSearchMax, shiftSearchMax);
          const e = evalErrAt(bestSX, bestSY, ndx, bestDYC, cFg, cLuma, sFg, sLuma);
          if (e < best - 1e-4) {
            best = e;
            bestDXC = ndx;
            improved = true;
          }
        }
        for (const dir of [-1, 1]) {
          const ndy = clamp(bestDYC + dir * dShift, -shiftSearchMax, shiftSearchMax);
          const e = evalErrAt(bestSX, bestSY, bestDXC, ndy, cFg, cLuma, sFg, sLuma);
          if (e < best - 1e-4) {
            best = e;
            bestDYC = ndy;
            improved = true;
          }
        }
        for (const dir of [-1, 1]) {
          const nsx = clamp(bestSX + dir * dScale, scaleMin, scaleMax);
          const e = evalErrAt(nsx, bestSY, bestDXC, bestDYC, cFg, cLuma, sFg, sLuma);
          if (e < best - 1e-4) {
            best = e;
            bestSX = nsx;
            improved = true;
          }
        }
        for (const dir of [-1, 1]) {
          const nsy = clamp(bestSY + dir * dScale, scaleMin, scaleMax);
          const e = evalErrAt(bestSX, nsy, bestDXC, bestDYC, cFg, cLuma, sFg, sLuma);
          if (e < best - 1e-4) {
            best = e;
            bestSY = nsy;
            improved = true;
          }
        }
      }
    }
    return best;
  };

  // 粗阶段（radius=2 模糊特征）落入全局最优谷底
  optimizeLevel(
    [
      { dScale: 0.015, dShift: 0.01 },
      { dScale: 0.006, dShift: 0.004 },
    ],
    curFgBlur,
    curLumaBlur,
    sampleFgBlur,
    sampleLumaBlur,
  );

  // 精阶段（原始锐利特征）亚像素收敛
  optimizeLevel(
    [
      { dScale: 0.003, dShift: 0.002 },
      { dScale: 0.001, dShift: 0.0006 },
    ],
    curFeat.fg,
    curFeat.luma,
    sampleFgSharp,
    sampleLumaSharp,
  );

  // 精确换算回固定锚点 (PROBE_ANCHOR_X, PROBE_ANCHOR_Y)
  const shiftX = clamp(
    bestDXC + (cxRef - PROBE_ANCHOR_X) * (1 - 1 / bestSX),
    -shiftMax,
    shiftMax,
  );
  const shiftY = clamp(
    bestDYC + (cyRef - PROBE_ANCHOR_Y) * (1 - 1 / bestSY),
    -shiftMax,
    shiftMax,
  );

  // 用最终换算回锚点空间的原始锐利误差复核
  let afterSum = 0;
  for (let i = 0; i < n; i += 1) {
    const cx = (sampleX[i] - PROBE_ANCHOR_X) / bestSX + PROBE_ANCHOR_X + shiftX;
    const cy = (sampleY[i] - PROBE_ANCHOR_Y) / bestSY + PROBE_ANCHOR_Y + shiftY;
    const px = cx * w - 0.5;
    const py = cy * h - 0.5;
    const cfg = sampleBilinear(curFeat.fg, w, h, px, py);
    const cluma = sampleBilinear(curFeat.luma, w, h, px, py);
    afterSum += 1.5 * Math.abs(cfg - sampleFgSharp[i]) + Math.abs(cluma - sampleLumaSharp[i]);
  }
  const afterErr = afterSum / n;

  // 仅当误差显著下降（> 2%）时才应用补偿，避免把本来对齐的画面改歪
  if (afterErr >= beforeErr * 0.98) {
    return { scaleX: 1, scaleY: 1, shiftX: 0, shiftY: 0, beforeErr, afterErr: beforeErr };
  }
  return {
    scaleX: bestSX,
    scaleY: bestSY,
    shiftX,
    shiftY,
    beforeErr,
    afterErr,
  };
};

const loadBlobUrl = async (src) => {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`加载视频失败：${src} (${response.status})`);
  return URL.createObjectURL(await response.blob());
};

const waitForVideoReady = (video) =>
  video.readyState >= video.HAVE_CURRENT_DATA
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
        const onReady = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("视频解码失败"));
        };
        const cleanup = () => {
          video.removeEventListener("loadeddata", onReady);
          video.removeEventListener("error", onError);
        };
        video.addEventListener("loadeddata", onReady, { once: true });
        video.addEventListener("error", onError, { once: true });
      });

const waitForSeeked = (video, targetTime) =>
  new Promise((resolve) => {
    if (Math.abs(video.currentTime - targetTime) < 0.02) {
      resolve();
      return;
    }
    const onSeeked = () => resolve();
    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = targetTime;
  });

const makeVideo = (src) => {
  const video = document.createElement("video");
  video.className = "motion-source";
  video.src = src;
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute("muted", "");
  video.setAttribute("playsinline", "");
  video.preload = "auto";
  stage.append(video);
  return video;
};

async function init() {
  if (!stage || !introCanvas || !sleepCanvas || !wakeCanvas) return;

  let manifest;
  try {
    const res = await fetch(asset("motion.json?v=10"));
    if (!res.ok) throw new Error(`加载 motion.json 失败 (${res.status})`);
    manifest = await res.json();
  } catch {
    showFallback("../../img/outfits/sunny-working.jpg", "专注工作中");
    return;
  }

  const { fps, framing, clips, posters, gaze } = manifest;
  const keying = { ...manifest.keying, keyColor: [...manifest.keying.keyColor] };

  if (reducedMotion) {
    showFallback(posters.fallback, "专注工作中（已开启减少动态效果）");
    return;
  }

  let introSrc;
  let sleepSrc;
  let wakeSrc;
  try {
    [introSrc, sleepSrc, wakeSrc] = await Promise.all([
      loadBlobUrl(asset(clips.intro.src)),
      loadBlobUrl(asset(clips.sleep.src)),
      loadBlobUrl(asset(clips.wakeWork.src)),
    ]);
  } catch {
    showFallback(posters.fallback, "专注工作中");
    return;
  }

  const introVideo = makeVideo(introSrc);
  const sleepVideo = makeVideo(sleepSrc);
  const wakeVideo = makeVideo(wakeSrc);

  try {
    await Promise.all([
      waitForVideoReady(introVideo),
      waitForVideoReady(sleepVideo),
      waitForVideoReady(wakeVideo),
    ]);
  } catch {
    showFallback(posters.fallback, "专注工作中");
    return;
  }

  const calibratedKey = sampleCornerKeyColor(introVideo);
  if (calibratedKey) keying.keyColor = calibratedKey;

  // 仅保存 wakeVideo 静态桌椅特征快照用于像素级模板配准
  let wakeFeat = captureProbeFeatures(wakeVideo);

  let introRenderer;
  let sleepRenderer;
  let wakeRenderer;
  let gazeRenderer = null;
  try {
    introRenderer = createChromaVideoRenderer({
      video: introVideo,
      canvas: introCanvas,
      frameCount: clips.intro.frameCount,
      fps,
      keying,
      framing,
    });
    sleepRenderer = createChromaVideoRenderer({
      video: sleepVideo,
      canvas: sleepCanvas,
      frameCount: clips.sleep.frameCount,
      fps,
      keying,
      framing,
    });
    wakeRenderer = createChromaVideoRenderer({
      video: wakeVideo,
      canvas: wakeCanvas,
      frameCount: clips.wakeWork.frameCount,
      fps,
      keying,
      framing,
    });
    if (gaze && gazeCanvas) {
      gazeRenderer = createChromaVideoRenderer({
        canvas: gazeCanvas,
        frameCount: gaze.ringSlots,
        fps,
        keying,
        framing,
      });
    }
  } catch {
    showFallback(posters.fallback, "专注工作中");
    return;
  }

  const allVideos = [introVideo, sleepVideo, wakeVideo];
  const allRenderers = [introRenderer, sleepRenderer, wakeRenderer];

  for (const video of allVideos) {
    video.addEventListener("error", () => showFallback(posters.fallback, "专注工作中"), {
      once: true,
    });
  }

  let mode = "intro"; // intro | sleep | waking | awake
  let drowsyShown = false;
  let watchRaf = 0;
  let autoplayBlocked = false;

  // ---- 鼠标跟随（原画直传 GPU 纹理池 + 静态家具像素级 2D 配准闭环） ----
  const N = gaze?.ringSlots ?? 64;
  const ringSpan = gaze ? Math.max(0.1, gaze.ringEndSec - gaze.ringStartSec) : 1;
  const restSlotIdx = (gaze?.restSlot ?? 31) % N;
  const slotBestDist = new Float64Array(N).fill(Infinity);
  const slotCaptured = new Uint8Array(N);
  const slotMap = new Int16Array(N);
  const slotStabs = new Array(N).fill(null);
  let slot0Feat = null;
  let slotMidFeat = null;
  let slotEndFeat = null;
  let firstCapturedIdx = N;
  let firstCapturedFeat = null;
  let lastCapturedIdx = -1;
  let lastCapturedFeat = null;
  let lastRenderedSlot = -1;
  let lastSeamMix = -1;

  let gazeReady = false;
  let gazeCaptureStarted = false;
  let gazeCapturePending = false;
  let gazeCaptureActive = false;
  let gazeCaptureVideo = null;
  let gazeCaptureSrc = null;
  let gazeCaptureHandle = 0;

  let gazeActive = false;
  let returningToWork = false;
  let gazePos = gaze?.restSlot ?? 31;
  let gazeTarget = gaze?.restSlot ?? 31;
  let gazeRaf = 0;
  let gazeLastTime = 0;
  let idleLookBackTimer = 0;

  const angleKeys = gaze?.angleKeys ?? [[0, 90], [N, -270]];
  const lowAngle = angleKeys[angleKeys.length - 1][1];
  const angleToSlot = (deg) => {
    let a = deg;
    while (a <= lowAngle) a += 360;
    while (a > lowAngle + 360) a -= 360;
    for (let i = 0; i < angleKeys.length - 1; i += 1) {
      const [s0, a0] = angleKeys[i];
      const [s1, a1] = angleKeys[i + 1];
      if (a <= a0 && a >= a1) {
        return (((s0 + ((a0 - a) / (a0 - a1 || 1)) * (s1 - s0)) % N) + N) % N;
      }
    }
    return gaze?.restSlot ?? 31;
  };

  const ringDelta = (from, to) => {
    let d = (((to - from) % N) + N) % N;
    if (d > N / 2) d -= N;
    return d;
  };

  const stopGazeLoop = () => {
    if (gazeRaf) cancelAnimationFrame(gazeRaf);
    gazeRaf = 0;
    gazeLastTime = 0;
  };

  const clearLookBackTimer = () => {
    if (idleLookBackTimer) clearTimeout(idleLookBackTimer);
    idleLookBackTimer = 0;
  };

  const armLookBackTimer = () => {
    clearLookBackTimer();
    idleLookBackTimer = setTimeout(() => {
      if (mode !== "awake" || !gazeActive) return;
      gazeTarget = gaze.restSlot;
      returningToWork = true;
    }, gaze?.idleLookBackMs ?? 2500);
  };

  const cancelCaptureTick = () => {
    if (!gazeCaptureHandle) return;
    if (gazeCaptureVideo?.cancelVideoFrameCallback) {
      gazeCaptureVideo.cancelVideoFrameCallback(gazeCaptureHandle);
    } else {
      cancelAnimationFrame(gazeCaptureHandle);
    }
    gazeCaptureHandle = 0;
  };

  const buildStabilization = () => {
    // 补齐缺失槽位映射到最近的已采集 GPU 槽位
    let anyValid = false;
    for (let i = 0; i < N; i += 1) {
      if (slotCaptured[i]) {
        anyValid = true;
        slotMap[i] = i;
      }
    }
    if (!anyValid) return false;

    for (let i = 0; i < N; i += 1) {
      if (slotCaptured[i]) continue;
      let bestIdx = -1;
      let bestDist = N + 1;
      for (let step = 1; step < N; step += 1) {
        const prev = (i - step + N) % N;
        if (slotCaptured[prev]) {
          bestIdx = prev;
          bestDist = step;
          break;
        }
        const next = (i + step) % N;
        if (slotCaptured[next]) {
          bestIdx = next;
          bestDist = step;
          break;
        }
      }
      if (bestIdx >= 0 && bestDist <= N) {
        slotMap[i] = bestIdx;
      }
    }

    const s0 = slot0Feat ?? firstCapturedFeat;
    const sEnd = slotEndFeat ?? lastCapturedFeat;
    const sMid = slotMidFeat ?? s0;

    // 1. 静态家具像素级 2D 配准：闭环消除 slot 0 与 slot N-1 的首尾累积漂移
    const seamAlign =
      s0 && sEnd
        ? registerStaticFurniture(s0, sEnd, {
            scaleMin: 0.94,
            scaleMax: 1.06,
            shiftMax: 0.04,
          })
        : { scaleX: 1, scaleY: 1, shiftX: 0, shiftY: 0, beforeErr: 0, afterErr: 0 };

    // 2. 静态家具像素级 2D 配准：将 gaze.mp4 整体尺寸与落点精确对齐到 wake-work.mp4
    const globalAlign =
      wakeFeat && sMid
        ? registerStaticFurniture(wakeFeat, sMid, {
            scaleMin: 0.92,
            scaleMax: 1.15,
            shiftMax: 0.05,
          })
        : { scaleX: 1, scaleY: 1, shiftX: 0, shiftY: 0, beforeErr: 0, afterErr: 0 };

    // 3. 严格单调仿射组合：沿全环 64 槽位均摊首尾差，锚点 (0.5, 0.26)
    const denom = Math.max(1, N - 1);
    for (let i = 0; i < N; i += 1) {
      const u = i / denom - 0.5;
      const dSX = Math.pow(seamAlign.scaleX, u);
      const dSY = Math.pow(seamAlign.scaleY, u);
      const dShiftX = u * seamAlign.shiftX;
      const dShiftY = u * seamAlign.shiftY;
      slotStabs[i] = {
        scaleX: globalAlign.scaleX * dSX,
        scaleY: globalAlign.scaleY * dSY,
        refCenterX: PROBE_ANCHOR_X,
        refBottomV: PROBE_ANCHOR_V,
        curCenterX: PROBE_ANCHOR_X + globalAlign.shiftX / dSX + dShiftX,
        curBottomV: PROBE_ANCHOR_V - (globalAlign.shiftY / dSY + dShiftY),
      };
    }

    window.__sunnyGazeDebug = {
      globalAlign: {
        scaleX: Number(globalAlign.scaleX.toFixed(4)),
        scaleY: Number(globalAlign.scaleY.toFixed(4)),
        shiftX: Number(globalAlign.shiftX.toFixed(4)),
        shiftY: Number(globalAlign.shiftY.toFixed(4)),
      },
      seamAlign: {
        scaleX: Number(seamAlign.scaleX.toFixed(4)),
        scaleY: Number(seamAlign.scaleY.toFixed(4)),
        shiftX: Number(seamAlign.shiftX.toFixed(4)),
        shiftY: Number(seamAlign.shiftY.toFixed(4)),
      },
      globalBeforeErr: Number(globalAlign.beforeErr.toFixed(2)),
      globalAfterErr: Number(globalAlign.afterErr.toFixed(2)),
      seamBeforeErr: Number(seamAlign.beforeErr.toFixed(2)),
      seamAfterErr: Number(seamAlign.afterErr.toFixed(2)),
      capturedCount: Array.from(slotCaptured).reduce((s, v) => s + v, 0),
    };

    // 配准完成立即释放临时特征快照
    wakeFeat = null;
    slot0Feat = null;
    slotMidFeat = null;
    slotEndFeat = null;
    firstCapturedFeat = null;
    lastCapturedFeat = null;
    return true;
  };

  const finishGazeCapture = () => {
    cancelCaptureTick();
    gazeCaptureActive = false;
    gazeCapturePending = false;

    const ok = buildStabilization();

    if (gazeCaptureVideo) {
      gazeCaptureVideo.pause();
      gazeCaptureVideo.removeAttribute("src");
      gazeCaptureVideo.load();
      gazeCaptureVideo.remove();
      gazeCaptureVideo = null;
    }
    if (gazeCaptureSrc) {
      URL.revokeObjectURL(gazeCaptureSrc);
      gazeCaptureSrc = null;
    }
    if (!ok) return;

    gazeReady = true;
    const restIdx = gaze.restSlot % N;
    if (gazeRenderer) {
      gazeRenderer.renderTextureSlot(slotMap[restIdx], slotStabs[restIdx]);
      lastRenderedSlot = restIdx;
    }
  };

  const startCapturePlayLoop = () => {
    if (!gazeCaptureVideo || gazeReady || gazeCaptureActive) return;
    const video = gazeCaptureVideo;
    const isMobile = window.innerWidth < 640;
    let scratchCanvas = null;
    let scratchCtx = null;
    const cw = isMobile ? (gaze.mobileCaptureWidth ?? 540) : (gaze.captureWidth ?? 720);
    const ch = isMobile ? (gaze.mobileCaptureHeight ?? 960) : (gaze.captureHeight ?? 1280);
    if (isMobile) {
      scratchCanvas = document.createElement("canvas");
      scratchCanvas.width = cw;
      scratchCanvas.height = ch;
      scratchCtx = scratchCanvas.getContext("2d");
    }

    const captureCurrentFrame = () => {
      if (!video || gazeReady) return;
      const t = video.currentTime;
      if (t >= gaze.ringStartSec && t <= gaze.ringEndSec + 0.12) {
        const progress = clamp((t - gaze.ringStartSec) / ringSpan, 0, 0.9999);
        const slot = Math.floor(progress * N);
        const slotCenter = gaze.ringStartSec + ((slot + 0.5) / N) * ringSpan;
        const err = Math.abs(t - slotCenter);
        if (!slotCaptured[slot] || err < slotBestDist[slot]) {
          let featSource = video;
          if (isMobile && scratchCtx && scratchCanvas) {
            scratchCtx.drawImage(video, 0, 0, cw, ch);
            gazeRenderer.setTextureSlot(slot, scratchCanvas);
            featSource = scratchCanvas;
          } else {
            // 桌面端零降采样，直接将原画 720×1280 视频帧上传至 GPU 纹理池
            gazeRenderer.setTextureSlot(slot, video);
          }
          const needKeyFeat =
            slot === 0 ||
            slot === restSlotIdx ||
            slot === N - 1 ||
            slot <= firstCapturedIdx ||
            slot >= lastCapturedIdx;
          if (needKeyFeat) {
            const snap = captureProbeFeatures(featSource);
            if (snap) {
              if (slot === 0) slot0Feat = snap;
              if (slot === restSlotIdx) slotMidFeat = snap;
              if (slot === N - 1) slotEndFeat = snap;
              if (slot <= firstCapturedIdx) {
                firstCapturedIdx = slot;
                firstCapturedFeat = snap;
              }
              if (slot >= lastCapturedIdx) {
                lastCapturedIdx = slot;
                lastCapturedFeat = snap;
              }
            }
          }
          slotBestDist[slot] = err;
          slotCaptured[slot] = 1;
        }
      }
      if (t >= gaze.ringEndSec - 0.03) {
        finishGazeCapture();
        return;
      }
      scheduleNext();
    };

    const scheduleNext = () => {
      if (gazeReady || !gazeCaptureActive) return;
      if (video.requestVideoFrameCallback) {
        gazeCaptureHandle = video.requestVideoFrameCallback(captureCurrentFrame);
      } else {
        gazeCaptureHandle = requestAnimationFrame(captureCurrentFrame);
      }
    };

    gazeCaptureActive = true;
    video.playbackRate = gaze.capturePlaybackRate ?? 1.25;
    const p = video.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        gazeCapturePending = false;
        scheduleNext();
      }).catch(() => {
        gazeCaptureActive = false;
        gazeCapturePending = true;
      });
    } else {
      scheduleNext();
    }
  };

  async function initGazeCapture() {
    if (!gaze || !gazeRenderer || gazeCaptureStarted) return;
    gazeCaptureStarted = true;
    try {
      gazeCaptureSrc = await loadBlobUrl(asset(gaze.src));
      gazeCaptureVideo = makeVideo(gazeCaptureSrc);
      await waitForVideoReady(gazeCaptureVideo);
      await waitForSeeked(gazeCaptureVideo, gaze.ringStartSec);
      gazeCaptureVideo.addEventListener(
        "ended",
        () => {
          if (!gazeReady) finishGazeCapture();
        },
        { once: true },
      );
      startCapturePlayLoop();
    } catch {
      gazeCapturePending = false;
      if (gazeCaptureSrc) {
        URL.revokeObjectURL(gazeCaptureSrc);
        gazeCaptureSrc = null;
      }
    }
  }

  const stopWatch = () => {
    if (watchRaf) cancelAnimationFrame(watchRaf);
    watchRaf = 0;
  };

  const stopAll = () => {
    stopWatch();
    stopGazeLoop();
    clearLookBackTimer();
    for (const video of allVideos) video.pause();
    for (const renderer of allRenderers) renderer.stopLive();
  };

  const watchIntro = () => {
    stopWatch();
    const step = () => {
      watchRaf = 0;
      if (mode !== "intro") return;
      if (!drowsyShown && introVideo.currentTime >= clips.intro.drowsyAtSec) {
        drowsyShown = true;
        stage.dataset.state = "dozing";
        hint.textContent = "好像有点困了…";
      }
      if (
        Number.isFinite(introVideo.duration) &&
        introVideo.duration > 0 &&
        introVideo.currentTime >= introVideo.duration - 0.05
      ) {
        startSleep();
        return;
      }
      watchRaf = requestAnimationFrame(step);
    };
    watchRaf = requestAnimationFrame(step);
  };

  const watchWakeWork = () => {
    stopWatch();
    const step = () => {
      watchRaf = 0;
      if ((mode !== "waking" && mode !== "awake") || gazeActive) return;
      if (mode === "waking" && wakeVideo.currentTime >= clips.wakeWork.wakePhaseEndSec) {
        mode = "awake";
        stage.dataset.state = "awake";
        hint.textContent = "马上进入专注工作模式！";
      }
      if (
        Number.isFinite(wakeVideo.duration) &&
        wakeVideo.duration > 0 &&
        wakeVideo.currentTime >= wakeVideo.duration - clips.wakeWork.workLoopEndMarginSec
      ) {
        mode = "awake";
        stage.dataset.state = "awake";
        hint.textContent = "马上进入专注工作模式！";
        wakeVideo.currentTime = clips.wakeWork.workLoopStartSec;
        if (wakeVideo.paused) wakeVideo.play().catch(() => {});
      }
      watchRaf = requestAnimationFrame(step);
    };
    watchRaf = requestAnimationFrame(step);
  };

  const returnToWakeWork = () => {
    stopGazeLoop();
    clearLookBackTimer();
    gazeActive = false;
    returningToWork = false;
    if (mode !== "awake") return;
    setLayer("wake");
    hint.textContent = "马上进入专注工作模式！";
    if (
      !Number.isFinite(wakeVideo.currentTime) ||
      wakeVideo.currentTime < clips.wakeWork.workLoopStartSec
    ) {
      wakeVideo.currentTime = clips.wakeWork.workLoopStartSec;
    }
    wakeRenderer.startLive();
    safePlay(wakeVideo);
    watchWakeWork();
  };

  const gazeTick = (now) => {
    if (!gazeActive || mode !== "awake" || !gazeReady || !gazeRenderer) {
      stopGazeLoop();
      return;
    }
    gazeRaf = requestAnimationFrame(gazeTick);
    const dt = gazeLastTime ? Math.min(0.05, (now - gazeLastTime) / 1000) : 1 / 60;
    gazeLastTime = now;

    const delta = ringDelta(gazePos, gazeTarget);
    const maxStep = 38 * dt;
    const eased = delta * (1 - Math.exp(-11 * dt));
    const step = Math.abs(eased) > maxStep ? Math.sign(eased) * maxStep : eased;
    gazePos = (((gazePos + step) % N) + N) % N;

    if (returningToWork && Math.abs(ringDelta(gazePos, gaze.restSlot)) < 0.35) {
      returnToWakeWork();
      return;
    }

    // 正上方 90° 相邻 1 槽位接缝（[N-1, N)）：直接像素级配准融合 slot 63 → slot 0（不跳过 slot 0）
    if (gazePos >= N - 1) {
      const rawT = clamp(gazePos - (N - 1), 0, 1);
      const mix = rawT * rawT * (3 - 2 * rawT);
      if (Math.abs(mix - lastSeamMix) > 0.005 || lastRenderedSlot !== -2) {
        gazeRenderer.renderTexturePair(
          slotMap[N - 1],
          slotStabs[N - 1],
          slotMap[0],
          slotStabs[0],
          mix,
        );
        lastRenderedSlot = -2;
        lastSeamMix = mix;
      }
      return;
    }

    const idx = ((Math.round(gazePos) % N) + N) % N;
    if (idx !== lastRenderedSlot) {
      gazeRenderer.renderTextureSlot(slotMap[idx], slotStabs[idx]);
      lastRenderedSlot = idx;
      lastSeamMix = -1;
    }
  };

  const enterGaze = () => {
    if (gazeActive || !gazeReady || !gazeRenderer || mode !== "awake") return;
    gazeActive = true;
    returningToWork = false;
    stopWatch();
    wakeVideo.pause();
    wakeRenderer.stopLive();
    gazePos = gaze.restSlot;
    const restIdx = gaze.restSlot % N;
    lastRenderedSlot = -1;
    lastSeamMix = -1;
    gazeRenderer.renderTextureSlot(slotMap[restIdx], slotStabs[restIdx]);
    lastRenderedSlot = restIdx;
    setLayer("gaze");
    hint.textContent = "嘿！我在盯着你哦！";
    gazeLastTime = 0;
    if (!gazeRaf) gazeRaf = requestAnimationFrame(gazeTick);
  };

  const safePlay = (video, onBlocked) => {
    const promise = video.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch(() => {
        autoplayBlocked = true;
        onBlocked?.();
      });
    }
  };

  function startIntro() {
    stopAll();
    mode = "intro";
    drowsyShown = false;
    gazeActive = false;
    returningToWork = false;
    introVideo.loop = false;
    introVideo.currentTime = 0;
    setLayer("intro");
    stage.dataset.state = "intro";
    hint.textContent = "认真赶方案中…";
    introRenderer.startLive();
    safePlay(introVideo);
    watchIntro();
  }

  function startSleep() {
    if (mode !== "intro") return;
    stopAll();
    mode = "sleep";
    gazeActive = false;
    returningToWork = false;
    sleepVideo.loop = true;
    sleepVideo.currentTime = 0;
    setLayer("sleep");
    stage.dataset.state = "sleep";
    hint.textContent = "我就眯一会，不会被发现吧";
    sleepRenderer.startLive();
    safePlay(sleepVideo);
  }

  function startWakeWork() {
    if (gazeCapturePending && !gazeReady) startCapturePlayLoop();
    if (mode === "waking" || mode === "awake") return;
    autoplayBlocked = false;
    stopAll();
    mode = "waking";
    gazeActive = false;
    returningToWork = false;
    wakeVideo.loop = false;
    wakeVideo.currentTime = 0;
    setLayer("wake");
    stage.dataset.state = "waking";
    hint.textContent = "呀！被发现了！";
    wakeRenderer.startLive();
    safePlay(wakeVideo);
    watchWakeWork();
  }

  introVideo.addEventListener("ended", () => {
    if (mode === "intro") startSleep();
  });

  wakeVideo.addEventListener("ended", () => {
    if ((mode !== "waking" && mode !== "awake") || gazeActive) return;
    mode = "awake";
    stage.dataset.state = "awake";
    hint.textContent = "马上进入专注工作模式！";
    wakeVideo.currentTime = clips.wakeWork.workLoopStartSec;
    safePlay(wakeVideo);
    watchWakeWork();
  });

  let pointerRaf = 0;
  let lastPointer = null;
  window.addEventListener(
    "pointermove",
    (event) => {
      if (gazeCapturePending && !gazeReady) startCapturePlayLoop();
      lastPointer = { x: event.clientX, y: event.clientY };
      if (mode !== "awake" || !gazeReady || !gazeCanvas || pointerRaf) return;
      pointerRaf = requestAnimationFrame(() => {
        pointerRaf = 0;
        if (mode !== "awake" || !gazeReady || !lastPointer) return;
        const rect = gazeCanvas.getBoundingClientRect();
        const hx = rect.left + rect.width * (gaze.head?.[0] ?? 0.55);
        const hy = rect.top + rect.height * (gaze.head?.[1] ?? 0.35);
        if (Math.hypot(lastPointer.x - hx, lastPointer.y - hy) < (gaze.deadZonePx ?? 60)) {
          return;
        }
        const deg = (Math.atan2(hy - lastPointer.y, lastPointer.x - hx) * 180) / Math.PI;
        gazeTarget = angleToSlot(deg);
        returningToWork = false;
        if (!gazeActive) enterGaze();
        armLookBackTimer();
      });
    },
    { passive: true },
  );

  document.documentElement.addEventListener("pointerleave", () => {
    if (mode === "awake" && gazeActive) armLookBackTimer();
  });

  // 极端情况下自动播放被拦截时，页面任意首次点击恢复当前播放
  window.addEventListener(
    "pointerdown",
    () => {
      if (gazeCapturePending && !gazeReady) startCapturePlayLoop();
      if (!autoplayBlocked) return;
      autoplayBlocked = false;
      if (mode === "intro") {
        safePlay(introVideo);
        watchIntro();
      } else if (mode === "sleep") {
        safePlay(sleepVideo);
      }
    },
    { passive: true },
  );

  stage.addEventListener("click", startWakeWork);
  stage.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      startWakeWork();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopAll();
      return;
    }
    if (mode === "intro") {
      introRenderer.startLive();
      safePlay(introVideo);
      watchIntro();
    } else if (mode === "sleep") {
      sleepRenderer.startLive();
      safePlay(sleepVideo);
    } else if (gazeActive && gazeReady) {
      gazeLastTime = 0;
      if (!gazeRaf) gazeRaf = requestAnimationFrame(gazeTick);
      armLookBackTimer();
    } else {
      wakeRenderer.startLive();
      safePlay(wakeVideo);
      watchWakeWork();
    }
  });

  // 预热三块视频画布的首帧纹理，切层时零闪白
  introRenderer.render(0);
  sleepRenderer.render(0);
  wakeRenderer.render(0);

  delete stage.dataset.mode;
  startIntro();

  // 后台静默采集 72 槽位 GPU 纹理池，不阻塞首屏动画播放
  initGazeCapture();
}

init();
