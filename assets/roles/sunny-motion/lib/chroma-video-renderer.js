// WebGL dominance-v2 chroma-key video renderer.
// Adapted from Oil Motion (MIT License) with framing and key-color calibration support.

const VERTEX_SHADER = `
attribute vec2 aPosition;
varying vec2 vTextureCoordinate;
varying vec2 vPrevTextureCoordinate;
uniform vec2 uUvScale;
uniform vec2 uUvOffset;
uniform vec2 uPrevUvScale;
uniform vec2 uPrevUvOffset;

void main() {
  vec2 normalized = (aPosition + 1.0) * 0.5;
  vTextureCoordinate = normalized * uUvScale + uUvOffset;
  vPrevTextureCoordinate = normalized * uPrevUvScale + uPrevUvOffset;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
varying vec2 vTextureCoordinate;
varying vec2 vPrevTextureCoordinate;
uniform sampler2D uTexture;
uniform sampler2D uPrevTexture;
uniform float uMix;
uniform vec3 uKeyColor;
uniform float uSimilarity;
uniform float uSmoothness;
uniform float uKeyMode;
uniform float uDominanceStart;
uniform float uDominanceEnd;
uniform float uSpillStart;
uniform float uSpillEnd;
uniform float uSpill;

vec2 chroma(vec3 color) {
  float luminance = dot(color, vec3(0.299, 0.587, 0.114));
  return vec2(color.b - luminance, color.r - luminance);
}

vec4 keyed(vec4 sampleColor) {
  float distanceFromKey = distance(chroma(sampleColor.rgb), chroma(uKeyColor));
  float distanceAlpha = smoothstep(
    uSimilarity,
    uSimilarity + max(0.0001, uSmoothness),
    distanceFromKey
  );

  vec3 color = sampleColor.rgb;
  float greenDominance = color.g - max(color.r, color.b);
  float magentaDominance = min(color.r, color.b) - color.g;
  float keyDominance = mix(greenDominance, magentaDominance, uKeyMode);
  float dominanceMask = smoothstep(
    uDominanceStart,
    uDominanceEnd,
    keyDominance
  );
  float alpha = min(distanceAlpha, 1.0 - dominanceMask);
  float dominanceSpill = smoothstep(uSpillStart, uSpillEnd, keyDominance);
  float spillMask = clamp(
    max(dominanceSpill, (1.0 - alpha) * uSpill),
    0.0,
    1.0
  );
  if (uKeyMode < 0.5) {
    color.g = mix(color.g, max(color.r, color.b), spillMask);
  } else {
    color.r = mix(color.r, color.g, spillMask);
    color.b = mix(color.b, color.g, spillMask);
  }

  return vec4(color * alpha, alpha);
}

vec4 sampleKeyed(sampler2D tex, vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(0.0);
  }
  return keyed(texture2D(tex, uv));
}

void main() {
  vec4 current = sampleKeyed(uTexture, vTextureCoordinate);
  if (uMix >= 0.999) {
    gl_FragColor = current;
    return;
  }
  vec4 previous = sampleKeyed(uPrevTexture, vPrevTextureCoordinate);
  gl_FragColor = mix(previous, current, uMix);
}
`;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("无法创建 WebGL Shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) ?? "未知 Shader 编译错误";
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram(gl) {
  const program = gl.createProgram();
  if (!program) throw new Error("无法创建 WebGL Program");
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? "未知 WebGL 链接错误";
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
}

function requiredLocation(value, name) {
  if (value === null) throw new Error(`缺少 WebGL 变量：${name}`);
  return value;
}

export function createChromaVideoRenderer(options) {
  const { video, canvas } = options;
  const frameCount = Math.max(1, Math.floor(options.frameCount));
  const fps = Math.max(1, options.fps);
  const framing = options.framing ?? { fit: "cover", zoom: 1, offsetX: 0, offsetY: 0 };
  const legacyKeyColor = options.keyColor ?? [0, 255, 0];
  const keying = {
    ...(options.keying ?? {
      algorithm: "dominance-v2",
      mode:
        legacyKeyColor[0] >= legacyKeyColor[1] + 40 &&
        legacyKeyColor[2] >= legacyKeyColor[1] + 40
          ? "magenta"
          : "green",
      keyColor: legacyKeyColor,
      similarity: options.similarity ?? 0.12,
      smoothness: options.smoothness ?? 0.06,
      dominanceStart: 0,
      dominanceEnd: 0.12,
      spillStart: -0.005,
      spillEnd: 0.06,
      spill: options.spill ?? 1,
    }),
  };
  if (options.keying?.keyColor) {
    keying.keyColor = [...options.keying.keyColor];
  }
  if (keying.algorithm !== "dominance-v2") {
    throw new Error(`不支持的色键算法：${keying.algorithm}`);
  }
  const maxDpr = options.maxDpr ?? 2;
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error("当前浏览器无法创建 WebGL 绿幕渲染器");

  const program = createProgram(gl);
  const positionLocation = gl.getAttribLocation(program, "aPosition");
  if (positionLocation < 0) throw new Error("缺少 WebGL 顶点位置变量");
  const uvScaleLocation = requiredLocation(
    gl.getUniformLocation(program, "uUvScale"),
    "uUvScale",
  );
  const uvOffsetLocation = requiredLocation(
    gl.getUniformLocation(program, "uUvOffset"),
    "uUvOffset",
  );
  const prevUvScaleLocation = requiredLocation(
    gl.getUniformLocation(program, "uPrevUvScale"),
    "uPrevUvScale",
  );
  const prevUvOffsetLocation = requiredLocation(
    gl.getUniformLocation(program, "uPrevUvOffset"),
    "uPrevUvOffset",
  );
  const keyColorLocation = requiredLocation(
    gl.getUniformLocation(program, "uKeyColor"),
    "uKeyColor",
  );
  const similarityLocation = requiredLocation(
    gl.getUniformLocation(program, "uSimilarity"),
    "uSimilarity",
  );
  const smoothnessLocation = requiredLocation(
    gl.getUniformLocation(program, "uSmoothness"),
    "uSmoothness",
  );
  const keyModeLocation = requiredLocation(
    gl.getUniformLocation(program, "uKeyMode"),
    "uKeyMode",
  );
  const dominanceStartLocation = requiredLocation(
    gl.getUniformLocation(program, "uDominanceStart"),
    "uDominanceStart",
  );
  const dominanceEndLocation = requiredLocation(
    gl.getUniformLocation(program, "uDominanceEnd"),
    "uDominanceEnd",
  );
  const spillStartLocation = requiredLocation(
    gl.getUniformLocation(program, "uSpillStart"),
    "uSpillStart",
  );
  const spillEndLocation = requiredLocation(
    gl.getUniformLocation(program, "uSpillEnd"),
    "uSpillEnd",
  );
  const spillLocation = requiredLocation(
    gl.getUniformLocation(program, "uSpill"),
    "uSpill",
  );
  const textureLocation = requiredLocation(
    gl.getUniformLocation(program, "uTexture"),
    "uTexture",
  );
  const prevTextureLocation = requiredLocation(
    gl.getUniformLocation(program, "uPrevTexture"),
    "uPrevTexture",
  );
  const mixLocation = requiredLocation(
    gl.getUniformLocation(program, "uMix"),
    "uMix",
  );

  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  const prevTexture = gl.createTexture();
  if (!buffer || !texture || !prevTexture) throw new Error("无法创建 WebGL 缓冲区");
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  for (const tex of [texture, prevTexture]) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);

  const crossfadeMs = Math.max(0, options.crossfadeMs ?? 0);
  let currentTexture = texture;
  let previousTexture = prevTexture;
  const slotTextures = new Map();
  let activeSlotTexture = null;
  let activePrevSlotTexture = null;
  let lastStab = null;
  let lastPrevStab = null;
  let hasFrame = false;
  let sized = false;
  let lastSourceWidth = 0;
  let lastSourceHeight = 0;
  let lastMix = 1;
  let lastSourceA = null;
  let lastSourceB = null;
  let fadeStart = 0;
  let fadeRaf = 0;

  let destroyed = false;
  let seeking = false;
  let pendingFrame = 0;
  let requestedFrame = 0;
  let seekStartedAt = 0;
  let live = false;
  let liveHandle = 0;

  const resize = () => {
    if (destroyed) return;
    const cssWidth = canvas.clientWidth || Math.round(canvas.getBoundingClientRect().width);
    const cssHeight = canvas.clientHeight || Math.round(canvas.getBoundingClientRect().height);
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    sized = width > 1 && height > 1;
  };

  const computeUvTransform = (srcWidth, srcHeight, stab = null) => {
    const width = srcWidth || video?.videoWidth || lastSourceWidth || 1;
    const height = srcHeight || video?.videoHeight || lastSourceHeight || 1;
    const sourceAspect = width / Math.max(1, height);
    const canvasAspect = canvas.width / Math.max(1, canvas.height);
    let scaleX = 1;
    let scaleY = 1;
    if (framing.fit === "contain") {
      const baseScaleX = sourceAspect < canvasAspect ? canvasAspect / sourceAspect : 1;
      const baseScaleY = sourceAspect > canvasAspect ? sourceAspect / canvasAspect : 1;
      const zoom = Math.max(0.5, framing.zoom ?? 1);
      const zoomX = Math.max(0.5, framing.zoomX ?? 1);
      const zoomY = Math.max(0.5, framing.zoomY ?? 1);
      scaleX = baseScaleX / (zoom * zoomX);
      scaleY = baseScaleY / (zoom * zoomY);
    } else if (sourceAspect > canvasAspect) {
      scaleX = canvasAspect / sourceAspect;
    } else {
      scaleY = sourceAspect / canvasAspect;
    }
    let offsetX = (1 - scaleX) / 2 + (framing.offsetX ?? 0);
    let offsetY = (1 - scaleY) / 2 + (framing.offsetY ?? 0);
    if (stab) {
      const sx = Math.max(0.5, stab.scaleX ?? stab.scale ?? 1);
      const sy = Math.max(0.5, stab.scaleY ?? stab.scale ?? 1);
      scaleX = scaleX / sx;
      scaleY = scaleY / sy;
      offsetX = (offsetX - stab.refCenterX) / sx + stab.curCenterX;
      offsetY = (offsetY - stab.refBottomV) / sy + stab.curBottomV;
    }
    return { scaleX, scaleY, offsetX, offsetY };
  };

  let contextLost = false;

  const upload = () => {
    if (!video) return;
    activeSlotTexture = null;
    activePrevSlotTexture = null;
    lastStab = null;
    lastPrevStab = null;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, currentTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      video,
    );
    lastSourceWidth = video.videoWidth || lastSourceWidth;
    lastSourceHeight = video.videoHeight || lastSourceHeight;
    lastSourceB = null;
    hasFrame = true;
  };

  const composite = (mix) => {
    if (destroyed || contextLost || !hasFrame) return;
    lastMix = mix;
    if (!sized || canvas.width <= 1 || canvas.height <= 1) resize();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, activeSlotTexture ?? currentTexture);
    gl.uniform1i(textureLocation, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, activePrevSlotTexture ?? activeSlotTexture ?? previousTexture);
    gl.uniform1i(prevTextureLocation, 1);
    gl.uniform1f(mixLocation, mix);
    const curUv = computeUvTransform(lastSourceWidth, lastSourceHeight, lastStab);
    const prevUv = computeUvTransform(lastSourceWidth, lastSourceHeight, lastPrevStab ?? lastStab);
    gl.uniform2f(uvScaleLocation, curUv.scaleX, curUv.scaleY);
    gl.uniform2f(uvOffsetLocation, curUv.offsetX, curUv.offsetY);
    gl.uniform2f(prevUvScaleLocation, prevUv.scaleX, prevUv.scaleY);
    gl.uniform2f(prevUvOffsetLocation, prevUv.offsetX, prevUv.offsetY);
    gl.uniform3f(
      keyColorLocation,
      keying.keyColor[0] / 255,
      keying.keyColor[1] / 255,
      keying.keyColor[2] / 255,
    );
    gl.uniform1f(similarityLocation, keying.similarity);
    gl.uniform1f(smoothnessLocation, keying.smoothness);
    gl.uniform1f(keyModeLocation, keying.mode === "magenta" ? 1 : 0);
    gl.uniform1f(dominanceStartLocation, keying.dominanceStart);
    gl.uniform1f(dominanceEndLocation, keying.dominanceEnd);
    gl.uniform1f(spillStartLocation, keying.spillStart);
    gl.uniform1f(spillEndLocation, keying.spillEnd);
    gl.uniform1f(spillLocation, keying.spill);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  const stopFade = () => {
    if (fadeRaf) cancelAnimationFrame(fadeRaf);
    fadeRaf = 0;
  };

  const draw = () => {
    if (!video || destroyed || contextLost || video.readyState < video.HAVE_CURRENT_DATA) return;
    stopFade();
    upload();
    composite(1);
  };

  const showNewFrame = () => {
    if (!video || destroyed || contextLost || video.readyState < video.HAVE_CURRENT_DATA) return;
    if (!crossfadeMs || !hasFrame) {
      draw();
      return;
    }
    stopFade();
    [previousTexture, currentTexture] = [currentTexture, previousTexture];
    upload();
    fadeStart = performance.now();
    const step = (now) => {
      fadeRaf = 0;
      const t = Math.min(1, (now - fadeStart) / crossfadeMs);
      composite(t);
      if (t < 1) fadeRaf = requestAnimationFrame(step);
    };
    composite(0);
    fadeRaf = requestAnimationFrame(step);
  };

  const cancelLiveFrame = () => {
    if (!liveHandle) return;
    if (video?.cancelVideoFrameCallback) {
      video.cancelVideoFrameCallback(liveHandle);
    } else {
      cancelAnimationFrame(liveHandle);
    }
    liveHandle = 0;
  };

  const scheduleLiveFrame = () => {
    cancelLiveFrame();
    if (!video || !live || destroyed) return;
    const callback = () => {
      liveHandle = 0;
      if (!live || destroyed) return;
      draw();
      scheduleLiveFrame();
    };
    if (video.requestVideoFrameCallback) {
      liveHandle = video.requestVideoFrameCallback(callback);
    } else {
      liveHandle = requestAnimationFrame(callback);
    }
  };

  const flush = () => {
    if (
      !video ||
      destroyed ||
      seeking ||
      pendingFrame === null ||
      !Number.isFinite(video.duration) ||
      video.duration <= 0
    ) return;
    const nextFrame = pendingFrame;
    pendingFrame = null;
    const nextTime = Math.min(
      nextFrame / fps,
      Math.max(0, video.duration - 1 / fps),
    );
    if (Math.abs(video.currentTime - nextTime) <= 1 / (fps * 2)) {
      draw();
      options.onFrame?.(nextFrame, 0);
      return;
    }
    requestedFrame = nextFrame;
    seeking = true;
    seekStartedAt = performance.now();
    video.currentTime = nextTime;
  };

  const handleSeeked = () => {
    seeking = false;
    if (pendingFrame !== null) {
      if (pendingFrame !== requestedFrame) {
        flush();
        return;
      }
      pendingFrame = null;
    }
    showNewFrame();
    options.onFrame?.(requestedFrame, performance.now() - seekStartedAt);
    flush();
  };
  const handleLoaded = () => {
    video.pause();
    draw();
    flush();
  };
  const handleVideoError = () => {
    seeking = false;
    pendingFrame = null;
  };
  const handleContextLost = (event) => {
    event.preventDefault();
    contextLost = true;
    cancelLiveFrame();
  };
  const handleContextRestored = () => {
    contextLost = false;
    hasFrame = false;
    draw();
  };
  const resizeObserver = new ResizeObserver(() => {
    resize();
    if (!fadeRaf) composite(lastMix);
  });
  resizeObserver.observe(canvas);
  if (video) {
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.addEventListener("loadeddata", handleLoaded);
    video.addEventListener("seeked", handleSeeked);
    video.addEventListener("error", handleVideoError);
  }
  canvas.addEventListener("webglcontextlost", handleContextLost);
  canvas.addEventListener("webglcontextrestored", handleContextRestored);
  if (video && video.readyState >= video.HAVE_CURRENT_DATA) handleLoaded();

  return {
    render(frame) {
      pendingFrame = Math.round(clamp(frame, 0, frameCount - 1));
      flush();
    },
    setTextureSlot(index, source) {
      if (destroyed || contextLost || !source) return;
      let tex = slotTextures.get(index);
      if (!tex) {
        tex = gl.createTexture();
        if (!tex) return;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        slotTextures.set(index, tex);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, tex);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      lastSourceWidth = source.videoWidth || source.width || lastSourceWidth || 720;
      lastSourceHeight = source.videoHeight || source.height || lastSourceHeight || 1280;
    },
    renderTextureSlot(index, stab = null) {
      if (destroyed || contextLost) return;
      const tex = slotTextures.get(index);
      if (!tex) return;
      stopFade();
      activeSlotTexture = tex;
      activePrevSlotTexture = null;
      lastStab = stab;
      lastPrevStab = null;
      hasFrame = true;
      composite(1);
    },
    renderTexturePair(indexA, stabA, indexB, stabB, mix = 1) {
      if (destroyed || contextLost) return;
      const texA = slotTextures.get(indexA);
      const texB = slotTextures.get(indexB);
      if (!texA || !texB) return;
      stopFade();
      activePrevSlotTexture = texA;
      activeSlotTexture = texB;
      lastPrevStab = stabA;
      lastStab = stabB;
      hasFrame = true;
      composite(clamp(mix, 0, 1));
    },
    renderPair(sourceA, sourceB, mix = 1) {
      if (destroyed || contextLost || !sourceA) return;
      stopFade();
      activeSlotTexture = null;
      activePrevSlotTexture = null;
      lastStab = null;
      lastPrevStab = null;
      const targetB = sourceB ?? sourceA;
      if (sourceA !== lastSourceA) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, previousTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceA);
        lastSourceA = sourceA;
      }
      if (targetB !== lastSourceB) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, currentTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, targetB);
        lastSourceB = targetB;
      }
      lastSourceWidth = sourceA.width || lastSourceWidth || 360;
      lastSourceHeight = sourceA.height || lastSourceHeight || 640;
      hasFrame = true;
      composite(clamp(mix, 0, 1));
    },
    startLive() {
      if (!video) return;
      live = true;
      draw();
      scheduleLiveFrame();
    },
    stopLive() {
      live = false;
      cancelLiveFrame();
    },
    setKeyColor(rgb) {
      if (!Array.isArray(rgb) || rgb.length !== 3) return;
      keying.keyColor = [rgb[0], rgb[1], rgb[2]];
      if (hasFrame) composite(lastMix);
    },
    resize,
    destroy() {
      destroyed = true;
      live = false;
      cancelLiveFrame();
      stopFade();
      resizeObserver.disconnect();
      if (video) {
        video.removeEventListener("loadeddata", handleLoaded);
        video.removeEventListener("seeked", handleSeeked);
        video.removeEventListener("error", handleVideoError);
      }
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored);
      for (const tex of slotTextures.values()) gl.deleteTexture(tex);
      slotTextures.clear();
      gl.deleteTexture(texture);
      gl.deleteTexture(prevTexture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
