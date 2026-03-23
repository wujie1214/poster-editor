/* eslint-disable no-console */

const el = (id) => document.getElementById(id);

const statusText = el('statusText');

const canvas = new fabric.Canvas('c', {
  selection: false,
  preserveObjectStacking: true,
});

// App state
const state = {
  hasTemplate: false,
  naturalW: 0,
  naturalH: 0,
  canvasW: 900,
  canvasH: 600,
  // OCR scale mapping: OCR pixels -> canvas pixels
  ocrScale: 1,
  bgObj: null,
  lastOcrLines: [],
  // OCR & styling helpers
  bgSamplerFn: null,
  addrLabelColIndex: null,
  addrLabelColLocked: false,
};

// Selection state
let selectedObj = null;
let selectedCandidate = null;

function setCandidateHint(count) {
  const hint = el('candidateHint');
  if (!hint) return;
  hint.textContent = `候选框：${count}（先完成 OCR，再生成候选框；选中一个候选框后点确认）`;
}

function getImageStyleFromUI() {
  return {
    cornerRadius: Number(el('imageRadius')?.value ?? 0),
    cropMode: el('imageCropMode')?.value ?? 'cover',
    borderColor: el('imageBorderColor')?.value ?? '#8ab3ff',
    borderWidth: Number(el('imageBorderWidth')?.value ?? 2),
  };
}

function setImageStyleUIValue(style) {
  const r = Number(style.cornerRadius ?? 0);
  const bw = Number(style.borderWidth ?? 2);
  if (el('imageRadius')) {
    el('imageRadius').value = String(r);
    el('imageRadiusVal').textContent = `${Math.round(r)}`;
  }
  if (el('imageCropMode')) el('imageCropMode').value = style.cropMode ?? 'cover';
  if (el('imageBorderColor')) el('imageBorderColor').value = style.borderColor ?? '#8ab3ff';
  if (el('imageBorderWidth')) {
    el('imageBorderWidth').value = String(bw);
    el('imageBorderWidthVal').textContent = `${Number(bw).toFixed(1).replace(/\.0$/, '')}`;
  }
}

function updateImageStyleUIFromRect(rect) {
  if (!rect) return;
  const cornerRadius = Number(rect.rx ?? rect.data?.cornerRadius ?? 0);
  const cropMode = rect.data?.cropMode ?? 'cover';
  const borderColor = rect.stroke ?? rect.data?.borderColor ?? '#8ab3ff';
  const borderWidth = Number(rect.strokeWidth ?? rect.data?.borderWidth ?? 2);

  setImageStyleUIValue({
    cornerRadius,
    cropMode,
    borderColor,
    borderWidth,
  });
}

function applyImageStyleToSelected() {
  if (!selectedObj || selectedObj.data?.kind !== 'imageBox') return;

  const style = getImageStyleFromUI();
  selectedObj.rx = style.cornerRadius;
  selectedObj.ry = style.cornerRadius;
  selectedObj.stroke = style.borderColor;
  selectedObj.strokeWidth = style.borderWidth;
  selectedObj.data = {
    ...(selectedObj.data || {}),
    kind: 'imageBox',
    cornerRadius: style.cornerRadius,
    cropMode: style.cropMode,
    borderColor: style.borderColor,
    borderWidth: style.borderWidth,
  };

  if (selectedObj.data?.fill) updateImageBoxFillClip(selectedObj);
  canvas.requestRenderAll();
}

// Image-box drawing mode
let drawImageBoxMode = {
  active: false,
  start: null,
  rectPreview: null,
};

function setStatus(msg, isError = false) {
  statusText.textContent = msg;
  statusText.style.color = isError ? '#ff4d4f' : '';
}

function clearCanvasObjects() {
  canvas.clear();
  state.bgObj = null;
  state.hasTemplate = false;
  state.naturalW = 0;
  state.naturalH = 0;
  selectedObj = null;
  selectedCandidate = null;
  state.lastOcrLines = [];
  state.bgSamplerFn = null;
  state.addrLabelColIndex = null;
  state.addrLabelColLocked = false;
  el('btnOCR').disabled = true;
  el('btnAddImageBox').disabled = true;
  el('btnRemoveImageBox').disabled = true;
  el('btnExport').disabled = true;
  el('btnGenCandidates').disabled = true;
  el('btnConfirmCandidate').disabled = true;
  setCandidateHint(0);
  el('btnApplyImageStyleAll').disabled = true;
  el('btnSetAddrLabelCol')?.setAttribute('disabled', 'true');
  el('btnApplyAddrLabelBorder')?.setAttribute('disabled', 'true');
  updateTextUI(null);
  setStatus('等待模板...');
}

function updateTextUI(obj) {
  const textControls = el('textControls');
  const textEmptyHint = el('textEmptyHint');

  if (!obj || obj.data?.kind !== 'ocrText') {
    textControls.style.display = 'none';
    textEmptyHint.style.display = 'block';
    selectedObj = null;
    el('btnRemoveImageBox').disabled = true;
    el('btnExport').disabled = !state.hasTemplate ? true : false;
    el('btnSetAddrLabelCol')?.setAttribute('disabled', 'true');
    el('btnApplyAddrLabelBorder')?.setAttribute('disabled', 'true');
    return;
  }

  textEmptyHint.style.display = 'none';
  textControls.style.display = 'block';
  selectedObj = obj;

  el('txtContent').value = obj.text || '';
  el('fontFamily').value = obj.fontFamily || 'Arial';
  el('fontSize').value = Math.round(obj.fontSize || 28);
  el('fontSizeVal').textContent = `${Math.round(obj.fontSize || 28)}`;
  el('fillColor').value = rgbToHex(obj.fill || '#ffffff');
  el('textAlign').value = obj.textAlign || 'left';

  const enableBg = Boolean(obj.data?.bgEnabled);
  el('enableBg').checked = enableBg;
  el('bgColor').disabled = !enableBg;
  el('bgColor').value = rgbToHex(obj.textBackgroundColor || '#000000');

  const enableStroke = Boolean(obj.data?.strokeEnabled);
  el('enableStroke').checked = enableStroke;
  el('strokeWidth').disabled = !enableStroke;
  el('strokeColor').disabled = !enableStroke;
  el('strokeWidth').value = Math.round(obj.strokeWidth || 2);
  el('strokeWidthVal').textContent = `${Math.round(obj.strokeWidth || 2)}`;
  el('strokeColor').value = rgbToHex(obj.stroke || '#000000');

  // Keep auto-fit checkbox as global UI preference
  el('autoFit').checked = obj.data?.autoFit ?? true;

  // Address label column buttons
  if (el('btnSetAddrLabelCol')) el('btnSetAddrLabelCol').disabled = false;
  if (el('btnApplyAddrLabelBorder')) {
    el('btnApplyAddrLabelBorder').disabled = state.addrLabelColIndex === null || state.addrLabelColIndex === undefined;
  }
}

function rgbToHex(v) {
  if (!v) return '#000000';
  if (typeof v !== 'string') return '#000000';
  if (v.startsWith('#')) return v;
  const m = v.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return '#000000';
  const r = Number(m[1]).toString(16).padStart(2, '0');
  const g = Number(m[2]).toString(16).padStart(2, '0');
  const b = Number(m[3]).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function hexToRgb(hex) {
  const m = hex.replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return { r: 0, g: 0, b: 0 };
  return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
}

function applyTextToSelected() {
  if (!selectedObj || selectedObj.data?.kind !== 'ocrText') return;

  const text = el('txtContent').value ?? '';
  const fontFamily = el('fontFamily').value;
  const fontSize = Number(el('fontSize').value);
  const fill = el('fillColor').value;
  const textAlign = el('textAlign').value;

  const enableBg = el('enableBg').checked;
  const bg = el('bgColor').value;

  const enableStroke = el('enableStroke').checked;
  const strokeWidth = Number(el('strokeWidth').value);
  const strokeColor = el('strokeColor').value;

  selectedObj.set({
    text,
    fontFamily,
    fill,
    textAlign,
    fontSize,
    textBackgroundColor: enableBg ? bg : '',
    stroke: enableStroke ? strokeColor : '',
    strokeWidth: enableStroke ? strokeWidth : 0,
    data: {
      ...(selectedObj.data || {}),
      bgEnabled: enableBg,
      strokeEnabled: enableStroke,
      autoFit: el('autoFit').checked,
    },
  });

  // Store original box for auto-fit
  if (selectedObj.data?.box) {
    selectedObj.set({ width: selectedObj.data.box.width, height: selectedObj.data.box.height });
    selectedObj.setCoords();
    if (el('autoFit').checked) {
      autoFitText(selectedObj);
    }
  }

  canvas.requestRenderAll();
}

function autoFitText(textbox) {
  const box = textbox.data?.box;
  if (!box) return;

  textbox.set({ width: box.width, height: box.height });

  let lo = 6;
  let hi = Math.max(12, Math.round(box.height * 2.2));
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    textbox.set({ fontSize: mid });
    textbox.initDimensions();
    // getScaledHeight includes line height
    const w = textbox.getScaledWidth();
    const h = textbox.getScaledHeight();

    if (w <= box.width + 2 && h <= box.height + 2) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  textbox.set({ fontSize: lo });
  textbox.initDimensions();
  textbox.setCoords();
  // Keep stable position
  textbox.set({ left: box.left, top: box.top });
}

function assignTextColumns() {
  const texts = canvas.getObjects().filter((o) => o?.data?.kind === 'ocrText');
  if (!texts.length) return { colCount: 0 };

  const items = texts
    .map((o) => ({
      obj: o,
      cx: Number(o.left) + Number(o.width) / 2,
    }))
    .sort((a, b) => a.cx - b.cx);

  const gapThresh = Math.max(40, state.canvasW * 0.12);
  let col = 0;
  let lastCenter = items[0].cx;

  for (const it of items) {
    if (it.cx - lastCenter > gapThresh) {
      col += 1;
      lastCenter = it.cx;
    }
    it.obj.data = {
      ...(it.obj.data || {}),
      colIndex: col,
    };
  }

  const colCount = col + 1;
  if (!state.addrLabelColLocked) {
    state.addrLabelColIndex = colCount >= 2 ? 1 : 0;
  }

  return { colCount };
}

function clearTagBorders() {
  const objs = canvas.getObjects();
  for (const o of objs) {
    if (o?.data?.kind === 'tagBorderRect') canvas.remove(o);
  }
}

function ensureTagBorderRectForText(tb) {
  if (!tb?.data || tb.data.kind !== 'ocrText') return;
  const styleColor = el('tagAddrBorderColor')?.value ?? '#f6b85c';
  const styleWidth = Number(el('tagAddrBorderWidth')?.value ?? 2);

  const pad = Math.max(3, Math.round((tb.fontSize || 24) * 0.18));
  const x = tb.left - pad;
  const y = tb.top - pad;
  const w = tb.width + pad * 2;
  const h = tb.height + pad * 2;

  const rx = Math.max(0, Math.round(pad * 0.65));
  const ry = rx;

  const bgSampler = state.bgSamplerFn;
  let fill = 'rgba(0,0,0,0)';
  if (bgSampler) {
    const rgb = bgSampler({ left: tb.left, top: tb.top, width: tb.width, height: tb.height });
    fill = `rgba(${rgb.r},${rgb.g},${rgb.b},0.8)`;
  }

  const existing = tb.data.tagBorderRect;
  if (existing) {
    existing.set({
      left: x,
      top: y,
      width: w,
      height: h,
      rx,
      ry,
      stroke: styleColor,
      strokeWidth: styleWidth,
      fill,
    });
    existing.setCoords();
    return;
  }

  const rect = new fabric.Rect({
    left: x,
    top: y,
    width: w,
    height: h,
    rx,
    ry,
    fill,
    stroke: styleColor,
    strokeWidth: styleWidth,
    selectable: false,
    evented: false,
    hasControls: false,
  });

  rect.data = { kind: 'tagBorderRect', forTextId: tb.__uid };

  const tbIndex = canvas.getObjects().indexOf(tb);
  canvas.add(rect);
  // place the rect just below the text object so stroke is visible but doesn't block selection
  if (tbIndex >= 0 && rect.moveTo) {
    rect.moveTo(tbIndex);
  } else {
    rect.sendToBack();
  }

  tb.data.tagBorderRect = rect;

  tb.on('modified', () => {
    ensureTagBorderRectForText(tb);
  });
}

function applyTagBorderToAddrLabelCol() {
  if (state.addrLabelColIndex === null || state.addrLabelColIndex === undefined) return;
  const objs = canvas.getObjects().filter((o) => o?.data?.kind === 'ocrText' && o.data?.colIndex === state.addrLabelColIndex);
  for (const tb of objs) ensureTagBorderRectForText(tb);
  canvas.requestRenderAll();
}

function setSelectedForImageUI(obj) {
  // Only enable deletion when a placeholder is selected
  const can = obj && obj.data?.kind === 'imageBox';
  el('btnRemoveImageBox').disabled = !can;
  if (!can) return;
}

function setCursorForMode(active) {
  canvas.defaultCursor = active ? 'crosshair' : 'default';
}

function clearCandidates() {
  const objs = canvas.getObjects();
  for (const o of objs) {
    if (o?.data?.kind === 'imageCandidate') canvas.remove(o);
  }
  selectedCandidate = null;
  el('btnConfirmCandidate').disabled = true;
  setCandidateHint(0);
  canvas.requestRenderAll();
}

function createImageBoxFromRect(rectLike) {
  const style = getImageStyleFromUI();
  const rect = new fabric.Rect({
    left: rectLike.left,
    top: rectLike.top,
    width: rectLike.width,
    height: rectLike.height,
    rx: style.cornerRadius,
    ry: style.cornerRadius,
    fill: 'rgba(255,255,255,0.06)',
    stroke: style.borderColor,
    strokeWidth: style.borderWidth,
    strokeDashArray: [6, 4],
    selectable: true,
    hasRotatingPoint: false,
    lockRotation: true,
    transparentCorners: false,
  });

  rect.data = {
    kind: 'imageBox',
    fill: null,
    naturalW: 0,
    naturalH: 0,
    cornerRadius: style.cornerRadius,
    cropMode: style.cropMode,
    borderColor: style.borderColor,
    borderWidth: style.borderWidth,
  };
  rect.on('modified', () => updateImageBoxFillClip(rect));
  canvas.add(rect);
  rect.bringToFront();
  return rect;
}

function isNearEdge(bbox, w, h, pad = 2) {
  const nearLeft = bbox.left <= pad;
  const nearTop = bbox.top <= pad;
  const nearRight = bbox.left + bbox.width >= w - pad;
  const nearBottom = bbox.top + bbox.height >= h - pad;
  return [nearLeft, nearTop, nearRight, nearBottom].filter(Boolean).length;
}

function generateCandidateBoxesFromTextMask(lines) {
  const W = state.canvasW;
  const H = state.canvasH;
  if (!W || !H) return [];

  const gridW = Math.min(220, Math.max(120, Math.round(W / 5)));
  const gridH = Math.min(220, Math.max(120, Math.round(H / 5)));

  const mask = new Uint8Array(gridW * gridH); // 1 = text-covered
  const padPx = Math.max(6, Math.round(Math.min(W, H) * 0.008));

  for (const ln of lines) {
    const b = ln?.bbox;
    if (!b) continue;
    const left = Math.max(0, b.left - padPx);
    const top = Math.max(0, b.top - padPx);
    const right = Math.min(W, b.left + b.width + padPx);
    const bottom = Math.min(H, b.top + b.height + padPx);

    const gx0 = Math.floor((left / W) * gridW);
    const gy0 = Math.floor((top / H) * gridH);
    const gx1 = Math.ceil((right / W) * gridW);
    const gy1 = Math.ceil((bottom / H) * gridH);

    for (let y = gy0; y < gy1; y++) {
      for (let x = gx0; x < gx1; x++) {
        if (x < 0 || y < 0 || x >= gridW || y >= gridH) continue;
        mask[y * gridW + x] = 1;
      }
    }
  }

  const visited = new Uint8Array(gridW * gridH);
  const comps = [];
  const minCells = Math.round(gridW * gridH * 0.01); // ~1%

  const pushIfValid = (minX, minY, maxX, maxY, cells) => {
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const area = w * h;
    if (cells < minCells) return;
    if (w < 10 || h < 10) return;

    const left = (minX / gridW) * W;
    const top = (minY / gridH) * H;
    const width = ((maxX + 1 - minX) / gridW) * W;
    const height = ((maxY + 1 - minY) / gridH) * H;

    const edgeTouches = isNearEdge({ left, top, width, height }, W, H, 4);
    const cover = (width * height) / (W * H);
    if (cover > 0.78 && edgeTouches >= 3) return; // likely whole background
    if (cover < 0.03) return;

    comps.push({ left, top, width, height, area, edgeTouches });
  };

  const qx = [];
  const qy = [];
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const idx = y * gridW + x;
      if (visited[idx]) continue;
      visited[idx] = 1;
      if (mask[idx] === 1) continue;

      qx.length = 0;
      qy.length = 0;
      qx.push(x);
      qy.push(y);
      let head = 0;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let cells = 0;

      while (head < qx.length) {
        const cx = qx[head];
        const cy = qy[head];
        head++;

        const cidx = cy * gridW + cx;
        if (mask[cidx] === 1) continue;
        cells++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (const [dx, dy] of dirs) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
          const nidx = ny * gridW + nx;
          if (visited[nidx]) continue;
          visited[nidx] = 1;
          if (mask[nidx] === 1) continue;
          qx.push(nx);
          qy.push(ny);
        }
      }

      pushIfValid(minX, minY, maxX, maxY, cells);
    }
  }

  comps.sort((a, b) => b.area - a.area || a.edgeTouches - b.edgeTouches);

  const iou = (A, B) => {
    const x0 = Math.max(A.left, B.left);
    const y0 = Math.max(A.top, B.top);
    const x1 = Math.min(A.left + A.width, B.left + B.width);
    const y1 = Math.min(A.top + A.height, B.top + B.height);
    const iw = Math.max(0, x1 - x0);
    const ih = Math.max(0, y1 - y0);
    const inter = iw * ih;
    const ua = A.width * A.height + B.width * B.height - inter;
    return ua <= 0 ? 0 : inter / ua;
  };

  const merged = [];
  for (const c of comps) {
    let ok = true;
    for (const m of merged) {
      if (iou(c, m) > 0.6) {
        ok = false;
        break;
      }
    }
    if (ok) merged.push(c);
    if (merged.length >= 8) break;
  }
  return merged;
}

function renderCandidates(boxes) {
  clearCandidates();
  if (!boxes.length) {
    setCandidateHint(0);
    setStatus('未生成候选框（可能文字太少/太满，或模板风格特殊）。', true);
    return;
  }

  for (const b of boxes) {
    const rect = new fabric.Rect({
      left: b.left,
      top: b.top,
      width: b.width,
      height: b.height,
      fill: 'rgba(110,168,254,0.08)',
      stroke: 'rgba(110,168,254,0.95)',
      strokeWidth: 2,
      strokeDashArray: [10, 6],
      selectable: true,
      hasRotatingPoint: false,
      lockRotation: true,
      transparentCorners: false,
    });
    rect.data = { kind: 'imageCandidate' };
    canvas.add(rect);
    rect.bringToFront();
  }

  setCandidateHint(boxes.length);
  canvas.requestRenderAll();
  setStatus(`已生成 ${boxes.length} 个候选框：选中一个后点“确认所选候选框”。`);
}

function addImageBoxPreview(x1, y1, x2, y2) {
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);

  const style = getImageStyleFromUI();

  if (drawImageBoxMode.rectPreview) {
    drawImageBoxMode.rectPreview.set({ left, top, width, height });
    drawImageBoxMode.rectPreview.setCoords();
    canvas.requestRenderAll();
    return;
  }

  const rect = new fabric.Rect({
    left,
    top,
    width,
    height,
    rx: style.cornerRadius,
    ry: style.cornerRadius,
    fill: 'rgba(255,255,255,0.06)',
    stroke: style.borderColor,
    strokeWidth: style.borderWidth,
    strokeDashArray: [6, 4],
    selectable: true,
    hasRotatingPoint: false,
    lockRotation: true,
    // Allow resize but keep controls minimal
    transparentCorners: false,
  });

  rect.data = {
    kind: 'imageBox',
    fill: null,
    naturalW: 0,
    naturalH: 0,
    cornerRadius: style.cornerRadius,
    cropMode: style.cropMode,
    borderColor: style.borderColor,
    borderWidth: style.borderWidth,
  };
  rect.on('modified', () => updateImageBoxFillClip(rect));
  drawImageBoxMode.rectPreview = rect;
  canvas.add(rect);
  rect.bringToFront();
}

function updateImageBoxFillClip(imageBoxRect) {
  const fillImg = imageBoxRect.data?.fill;
  if (!fillImg) return;

  const cropMode = imageBoxRect.data?.cropMode ?? 'cover';
  const cornerRadius = imageBoxRect.data?.cornerRadius ?? imageBoxRect.rx ?? 0;

  const scaleX0 = imageBoxRect.width / imageBoxRect.data.naturalW;
  const scaleY0 = imageBoxRect.height / imageBoxRect.data.naturalH;

  let usedScaleX = scaleX0;
  let usedScaleY = scaleY0;

  if (cropMode === 'contain') {
    const s = Math.min(scaleX0, scaleY0);
    usedScaleX = s;
    usedScaleY = s;
  } else if (cropMode === 'cover') {
    const s = Math.max(scaleX0, scaleY0);
    usedScaleX = s;
    usedScaleY = s;
  }

  const scaledW = imageBoxRect.data.naturalW * usedScaleX;
  const scaledH = imageBoxRect.data.naturalH * usedScaleY;

  // Center the image within the box
  fillImg.set({
    left: imageBoxRect.left + (imageBoxRect.width - scaledW) / 2,
    top: imageBoxRect.top + (imageBoxRect.height - scaledH) / 2,
    scaleX: usedScaleX,
    scaleY: usedScaleY,
  });

  // Clip to the absolute box region to guarantee neat edges
  const clipRect = new fabric.Rect({
    left: imageBoxRect.left,
    top: imageBoxRect.top,
    width: imageBoxRect.width,
    height: imageBoxRect.height,
    absolutePositioned: true,
    rx: cornerRadius,
    ry: cornerRadius,
  });
  fillImg.clipPath = clipRect;

  canvas.requestRenderAll();
}

async function loadFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => resolve(r.result);
    r.readAsDataURL(file);
  });
}

function loadImageElementFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.crossOrigin = 'anonymous';
    img.src = url;
  });
}

async function setTemplateFromFile(file) {
  clearCanvasObjects();
  const dataUrl = await loadFileAsDataUrl(file);
  setStatus('模板加载中...');

  const imgEl = await loadImageElementFromUrl(dataUrl);
  state.naturalW = imgEl.naturalWidth || imgEl.width;
  state.naturalH = imgEl.naturalHeight || imgEl.height;

  // Canvas preview size cap
  const maxW = 900;
  const maxH = 650;
  const s = Math.min(maxW / state.naturalW, maxH / state.naturalH);
  state.canvasW = Math.max(300, Math.round(state.naturalW * s));
  state.canvasH = Math.max(200, Math.round(state.naturalH * s));
  canvas.setWidth(state.canvasW);
  canvas.setHeight(state.canvasH);
  canvas.setZoom(1);
  if (el('exportWidth')) el('exportWidth').value = String(state.canvasW);
  if (el('exportHeight')) el('exportHeight').value = String(state.canvasH);

  const scaleX = state.canvasW / state.naturalW;
  const scaleY = state.canvasH / state.naturalH;

  const bg = new fabric.Image(imgEl, {
    left: 0,
    top: 0,
    selectable: false,
    evented: false,
    scaleX,
    scaleY,
  });

  state.bgObj = bg;
  canvas.add(bg);
  bg.sendToBack();

  state.hasTemplate = true;
  el('btnOCR').disabled = false;
  el('btnAddImageBox').disabled = false;
  el('btnExport').disabled = false;
  el('btnGenCandidates').disabled = true;
  el('btnConfirmCandidate').disabled = true;
  setCandidateHint(0);
  setStatus('模板就绪。点击“识别文字（OCR）”。');
}

function groupWordsIntoLines(words, yThreshPx) {
  const sorted = [...words].sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const lines = [];

  for (const w of sorted) {
    if (!w.text || !w.text.trim()) continue;
    if (!w.bbox) continue;
    const y0 = w.bbox.y0;

    let line = null;
    for (const candidate of lines) {
      if (Math.abs(candidate._y0 - y0) <= yThreshPx) {
        line = candidate;
        break;
      }
    }
    if (!line) {
      line = { words: [], _y0: y0 };
      lines.push(line);
    }
    line.words.push(w);
  }

  // Sort words and finalize line boxes/text
  const finalized = lines.map((ln) => {
    const wordsSorted = ln.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);

    const left = Math.min(...wordsSorted.map((x) => x.bbox.x0));
    const top = Math.min(...wordsSorted.map((x) => x.bbox.y0));
    const right = Math.max(...wordsSorted.map((x) => x.bbox.x1));
    const bottom = Math.max(...wordsSorted.map((x) => x.bbox.y1));

    // Build text with spacing by gap
    const heights = wordsSorted.map((x) => x.bbox.y1 - x.bbox.y0);
    const medianH = heights.slice().sort((a, b) => a - b)[Math.floor(heights.length / 2)] || 10;
    const spaceGap = medianH * 0.25;

    let lineText = '';
    let prev = null;
    for (const w of wordsSorted) {
      const t = (w.text || '').trim();
      if (!t) continue;
      if (!prev) {
        lineText += t;
      } else {
        const gap = w.bbox.x0 - prev.bbox.x1;
        if (gap > spaceGap) lineText += ' ' + t;
        else lineText += t;
      }
      prev = w;
    }

    return {
      text: lineText,
      bbox: { left, top, width: right - left, height: bottom - top },
    };
  });

  // Sort by top coordinate
  finalized.sort((a, b) => a.bbox.top - b.bbox.top);
  return finalized;
}

async function runOCROnCurrentTemplate() {
  if (!state.hasTemplate) return;

  // Remove old OCR objects only (keep image boxes)
  const objs = canvas.getObjects();
  for (const o of objs) {
    if (o?.data?.kind === 'ocrText' || o?.data?.kind === 'tagBorderRect') canvas.remove(o);
  }
  clearCandidates();
  canvas.requestRenderAll();

  el('btnOCR').disabled = true;
  el('btnExport').disabled = true;
  el('btnGenCandidates').disabled = true;
  el('btnConfirmCandidate').disabled = true;
  setStatus('OCR 识别中（可能需要一些时间）...');

  // Increase OCR resolution for better accuracy.
  const ocrMaxW = 2400;
  const s = Math.min(1, ocrMaxW / state.naturalW);
  const ocrW = Math.max(300, Math.round(state.naturalW * s));
  const ocrH = Math.max(200, Math.round(state.naturalH * s));

  // We use background image as source
  const bg = state.bgObj;
  if (!bg || !bg._element) {
    setStatus('找不到背景图元素，无法 OCR', true);
    el('btnOCR').disabled = false;
    el('btnExport').disabled = false;
    return;
  }

  // Render a scaled copy for OCR
  const off = document.createElement('canvas');
  off.width = ocrW;
  off.height = ocrH;
  const ctx = off.getContext('2d', { willReadFrequently: false });
  // Light preprocessing: grayscale + contrast to help OCR.
  ctx.imageSmoothingEnabled = true;
  ctx.filter = 'grayscale(1) contrast(1.8) brightness(1.12)';
  ctx.drawImage(bg._element, 0, 0, ocrW, ocrH);
  ctx.filter = 'none';

  const lang = el('ocrLang').value;
  let lastProgress = '';
  const result = await Tesseract.recognize(off, lang, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        const p = m.progress ? Math.round(m.progress * 100) : 0;
        const msg = `OCR 识别中：${p}%`;
        if (msg !== lastProgress) {
          lastProgress = msg;
          setStatus(msg);
        }
      }
    },
    // Poster-style pages: treat as a block of text.
    tessedit_pageseg_mode: 6,
    preserve_interword_spaces: 1,
  });

  const autoMaskBg = el('ocrAutoMaskBg')?.checked ?? true;
  const bgSampler = autoMaskBg ? createBackgroundColorSampler() : null;
  state.bgSamplerFn = bgSampler;

  // Map OCR bbox pixels (ocrW/ocrH) -> canvas pixels (canvasW/canvasH)
  const scaleToCanvasX = state.canvasW / ocrW;
  const scaleToCanvasY = state.canvasH / ocrH;

  // Prefer line-level bboxes (more stable than DIY grouping).
  let lines = [];
  const rawLines = result?.data?.lines || [];
  if (rawLines.length) {
    lines = rawLines
      .map((l) => {
        const bbox = l?.bbox;
        const text = (l?.text || '').trim();
        if (!bbox || !text) return null;
        const left = bbox.x0 * scaleToCanvasX;
        const top = bbox.y0 * scaleToCanvasY;
        const right = bbox.x1 * scaleToCanvasX;
        const bottom = bbox.y1 * scaleToCanvasY;
        return {
          text,
          bbox: { left, top, width: right - left, height: bottom - top },
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.bbox.top - b.bbox.top);
  }

  // Fallback to word grouping if line-level boxes are missing/empty.
  if (!lines.length) {
    const words = result?.data?.words || [];
    if (!words.length) {
      setStatus('OCR 未识别到文字，请换一张更清晰的模板或调整语言。', true);
      el('btnOCR').disabled = false;
      el('btnExport').disabled = false;
      return;
    }

    // Pre-filter and scale word bboxes
    const scaledWords = words
      .map((w) => {
        const bbox = w.bbox;
        if (!bbox) return null;
        const text = (w.text || '').trim();
        if (!text) return null;
        return {
          text,
          bbox: {
            x0: bbox.x0 * scaleToCanvasX,
            y0: bbox.y0 * scaleToCanvasY,
            x1: bbox.x1 * scaleToCanvasX,
            y1: bbox.y1 * scaleToCanvasY,
          },
        };
      })
      .filter(Boolean);

    const heights = scaledWords.map((w) => w.bbox.y1 - w.bbox.y0);
    heights.sort((a, b) => a - b);
    const medianH = heights[Math.floor(heights.length / 2)] || 16;
    const yThresh = medianH * 0.65;
    lines = groupWordsIntoLines(scaledWords, yThresh);
  }

  setStatus(`OCR 完成：识别 ${lines.length} 行。`);
  state.lastOcrLines = lines;

  // Create Fabric text boxes
  const autoFit = el('autoFit').checked;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const b0 = ln.bbox;
    // Slight padding so background遮罩覆盖到原文字抗锯齿边缘。
    const tbPad = 1;
    const left = Math.max(0, b0.left - tbPad);
    const top = Math.max(0, b0.top - tbPad);
    const right = Math.min(state.canvasW, b0.left + b0.width + tbPad);
    const bottom = Math.min(state.canvasH, b0.top + b0.height + tbPad);
    const b = {
      left,
      top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
    };
    const fontSizeGuess = Math.max(10, Math.round(b.height * 0.9));

    let textBgColor = '';
    const enableBgMask = Boolean(autoMaskBg && bgSampler);
    if (enableBgMask) {
      const rgb = bgSampler(b0);
      textBgColor = `rgba(${rgb.r},${rgb.g},${rgb.b},0.92)`;
    }

    const tb = new fabric.Textbox(ln.text, {
      left: b.left,
      top: b.top,
      width: b.width,
      height: b.height,
      fontSize: fontSizeGuess,
      fontFamily: el('fontFamily').value,
      fill: '#ffffff',
      textBackgroundColor: enableBgMask ? textBgColor : '',
      textAlign: 'left',
      // Keep it stable
      originX: 'left',
      originY: 'top',
      hasControls: true,
      hasRotatingPoint: false,
      lockRotation: true,
      // Disable selection box jitter
      selectable: true,
    });

    tb.data = {
      kind: 'ocrText',
      autoFit,
      box: { left: b.left, top: b.top, width: b.width, height: b.height },
      bgEnabled: enableBgMask,
      strokeEnabled: false,
    };

    if (autoFit) {
      autoFitText(tb);
    }

    canvas.add(tb);
  }

  canvas.requestRenderAll();
  const colRes = assignTextColumns();
  if (colRes.colCount > 0) {
    el('btnSetAddrLabelCol')?.removeAttribute('disabled');
  }
  el('btnOCR').disabled = false;
  el('btnExport').disabled = false;
  el('btnGenCandidates').disabled = lines.length ? false : true;
}

function createBackgroundColorSampler() {
  const bg = state.bgObj;
  if (!bg || !bg._element || !state.canvasW || !state.canvasH) return null;

  // Downsample for speed.
  const sampleW = 420;
  const sampleH = Math.max(120, Math.round((sampleW * state.canvasH) / state.canvasW));

  const c = document.createElement('canvas');
  c.width = sampleW;
  c.height = sampleH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(bg._element, 0, 0, sampleW, sampleH);

  const img = ctx.getImageData(0, 0, sampleW, sampleH);
  const data = img.data;

  const sx = sampleW / state.canvasW;
  const sy = sampleH / state.canvasH;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Sample a ring around bbox to avoid text pixels.
  return (rect) => {
    const pad = 6; // sample ring thickness (in canvas-downsample space, later scaled)
    const x0 = rect.left * sx;
    const y0 = rect.top * sy;
    const x1 = (rect.left + rect.width) * sx;
    const y1 = (rect.top + rect.height) * sy;

    const ex0 = clamp(Math.floor(x0 - pad), 0, sampleW - 1);
    const ey0 = clamp(Math.floor(y0 - pad), 0, sampleH - 1);
    const ex1 = clamp(Math.ceil(x1 + pad), 0, sampleW);
    const ey1 = clamp(Math.ceil(y1 + pad), 0, sampleH);

    const ix0 = clamp(Math.floor(x0), 0, sampleW - 1);
    const iy0 = clamp(Math.floor(y0), 0, sampleH - 1);
    const ix1 = clamp(Math.ceil(x1), 0, sampleW);
    const iy1 = clamp(Math.ceil(y1), 0, sampleH);

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let n = 0;

    const step = 3; // subsample for speed
    for (let y = ey0; y < ey1; y += step) {
      for (let x = ex0; x < ex1; x += step) {
        const inside =
          x >= ix0 && x < ix1 && y >= iy0 && y < iy1; // skip inside bbox
        if (inside) continue;

        const idx = (y * sampleW + x) * 4;
        const a = data[idx + 3];
        if (a < 10) continue;
        sumR += data[idx];
        sumG += data[idx + 1];
        sumB += data[idx + 2];
        n++;
      }
    }

    if (!n) return { r: 0, g: 0, b: 0 };
    return {
      r: Math.round(sumR / n),
      g: Math.round(sumG / n),
      b: Math.round(sumB / n),
    };
  };
}

function wireUI() {
  el('templateUpload').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await setTemplateFromFile(file);
    } catch (err) {
      console.error(err);
      setStatus('模板加载失败，请重试。', true);
    } finally {
      // allow re-upload same file
      e.target.value = '';
    }
  });

  el('btnClear').addEventListener('click', () => clearCanvasObjects());

  el('btnOCR').addEventListener('click', async () => {
    try {
      await runOCROnCurrentTemplate();
    } catch (err) {
      console.error(err);
      setStatus('OCR 失败：请刷新后重试。', true);
      el('btnOCR').disabled = false;
      el('btnExport').disabled = false;
      el('btnGenCandidates').disabled = true;
      el('btnConfirmCandidate').disabled = true;
    }
  });

  el('btnApplyText').addEventListener('click', () => applyTextToSelected());

  el('btnApplyTextStyleAll').addEventListener('click', () => {
    const autoFit = el('autoFit').checked;
    const fontFamily = el('fontFamily').value;
    const fontSize = Number(el('fontSize').value);
    const fill = el('fillColor').value;
    const textAlign = el('textAlign').value;

    const enableBg = el('enableBg').checked;
    const bg = el('bgColor').value;

    const enableStroke = el('enableStroke').checked;
    const strokeWidth = Number(el('strokeWidth').value);
    const strokeColor = el('strokeColor').value;

    const objs = canvas.getObjects();
    for (const obj of objs) {
      if (obj?.data?.kind !== 'ocrText') continue;
      obj.set({
        fontFamily,
        fontSize,
        fill,
        textAlign,
        textBackgroundColor: enableBg ? bg : '',
        stroke: enableStroke ? strokeColor : '',
        strokeWidth: enableStroke ? strokeWidth : 0,
      });
      obj.data = {
        ...(obj.data || {}),
        bgEnabled: enableBg,
        strokeEnabled: enableStroke,
        autoFit,
      };
      if (autoFit) {
        autoFitText(obj);
      } else if (obj.data?.box) {
        obj.set({ width: obj.data.box.width, height: obj.data.box.height });
        obj.setCoords();
      }
    }
    canvas.requestRenderAll();
    setStatus('已应用文字样式到所有文字框。');
  });

  // Address label column tag border controls
  const syncTagBorderWidthVal = () => {
    const v = el('tagAddrBorderWidth')?.value;
    if (!el('tagAddrBorderWidthVal') || v === undefined) return;
    const num = Number(v);
    el('tagAddrBorderWidthVal').textContent = `${num.toFixed(1).replace(/\.0$/, '')}`;
  };

  el('tagAddrBorderWidth')?.addEventListener('input', () => {
    syncTagBorderWidthVal();
    if (state.addrLabelColIndex !== null && state.addrLabelColIndex !== undefined) applyTagBorderToAddrLabelCol();
  });

  el('tagAddrBorderColor')?.addEventListener('input', () => {
    if (state.addrLabelColIndex !== null && state.addrLabelColIndex !== undefined) applyTagBorderToAddrLabelCol();
  });

  el('btnSetAddrLabelCol')?.addEventListener('click', () => {
    if (!selectedObj || selectedObj.data?.kind !== 'ocrText') {
      setStatus('请先选中地址标签列里的文字框。', true);
      return;
    }
    if (selectedObj.data?.colIndex === undefined) {
      setStatus('当前文字框未分列，请先完成 OCR。', true);
      return;
    }
    state.addrLabelColIndex = selectedObj.data.colIndex;
    state.addrLabelColLocked = true;
    el('btnApplyAddrLabelBorder')?.removeAttribute('disabled');
    setStatus(`已将第 ${state.addrLabelColIndex + 1} 列设为地址标签列。`);
  });

  el('btnApplyAddrLabelBorder')?.addEventListener('click', () => {
    if (state.addrLabelColIndex === null || state.addrLabelColIndex === undefined) {
      setStatus('请先设定地址标签列。', true);
      return;
    }
    applyTagBorderToAddrLabelCol();
    setStatus('已应用外框到地址标签列。');
  });

  syncTagBorderWidthVal();

  el('fontSize').addEventListener('input', () => {
    el('fontSizeVal').textContent = `${Math.round(Number(el('fontSize').value))}`;
  });

  el('enableBg').addEventListener('change', () => {
    el('bgColor').disabled = !el('enableBg').checked;
  });

  el('enableStroke').addEventListener('change', () => {
    const on = el('enableStroke').checked;
    el('strokeWidth').disabled = !on;
    el('strokeColor').disabled = !on;
  });

  el('strokeWidth').addEventListener('input', () => {
    el('strokeWidthVal').textContent = `${Math.round(Number(el('strokeWidth').value))}`;
  });

  // Image box style controls (apply to selection)
  const syncImageRadiusVal = () => {
    if (!el('imageRadiusVal')) return;
    el('imageRadiusVal').textContent = `${Math.round(Number(el('imageRadius').value))}`;
  };
  const syncImageBorderWidthVal = () => {
    if (!el('imageBorderWidthVal')) return;
    const v = Number(el('imageBorderWidth').value);
    el('imageBorderWidthVal').textContent = `${v.toFixed(1).replace(/\.0$/, '')}`;
  };

  el('imageRadius').addEventListener('input', () => {
    syncImageRadiusVal();
    if (selectedObj?.data?.kind === 'imageBox') applyImageStyleToSelected();
  });
  el('imageBorderWidth').addEventListener('input', () => {
    syncImageBorderWidthVal();
    if (selectedObj?.data?.kind === 'imageBox') applyImageStyleToSelected();
  });
  el('imageCropMode').addEventListener('change', () => {
    if (selectedObj?.data?.kind === 'imageBox') applyImageStyleToSelected();
  });
  el('imageBorderColor').addEventListener('input', () => {
    if (selectedObj?.data?.kind === 'imageBox') applyImageStyleToSelected();
  });

  el('btnApplyImageStyleAll').addEventListener('click', () => {
    const objs = canvas.getObjects();
    const style = getImageStyleFromUI();
    for (const obj of objs) {
      if (obj?.data?.kind !== 'imageBox') continue;
      obj.rx = style.cornerRadius;
      obj.ry = style.cornerRadius;
      obj.stroke = style.borderColor;
      obj.strokeWidth = style.borderWidth;
      obj.data = {
        ...(obj.data || {}),
        kind: 'imageBox',
        cornerRadius: style.cornerRadius,
        cropMode: style.cropMode,
        borderColor: style.borderColor,
        borderWidth: style.borderWidth,
      };
      if (obj.data?.fill) updateImageBoxFillClip(obj);
    }
    canvas.requestRenderAll();
    setStatus('已应用图片框样式到所有图片框。');
  });

  el('btnGenCandidates').addEventListener('click', () => {
    if (!state.hasTemplate) return;
    if (!state.lastOcrLines?.length) {
      setStatus('请先完成 OCR，再生成候选框。', true);
      return;
    }
    const boxes = generateCandidateBoxesFromTextMask(state.lastOcrLines);
    renderCandidates(boxes);
  });

  el('btnConfirmCandidate').addEventListener('click', () => {
    if (!selectedCandidate || selectedCandidate.data?.kind !== 'imageCandidate') {
      setStatus('请先选中一个候选框。', true);
      return;
    }
    const rectLike = {
      left: selectedCandidate.left,
      top: selectedCandidate.top,
      width: selectedCandidate.width,
      height: selectedCandidate.height,
    };

    canvas.remove(selectedCandidate);
    selectedCandidate = null;
    el('btnConfirmCandidate').disabled = true;

    const remain = canvas.getObjects().filter((o) => o?.data?.kind === 'imageCandidate').length;
    setCandidateHint(remain);

    const imgBox = createImageBoxFromRect(rectLike);
    canvas.setActiveObject(imgBox);
    selectedObj = imgBox;
    el('btnRemoveImageBox').disabled = false;
    canvas.requestRenderAll();
    setStatus('已确认候选框为图片框。现在可以“替换选中图片”。');
  });

  el('btnAddImageBox').addEventListener('click', () => {
    if (!state.hasTemplate) return;
    drawImageBoxMode.active = true;
    drawImageBoxMode.start = null;
    drawImageBoxMode.rectPreview = null;
    setCursorForMode(true);
    setStatus('拖拽创建图片框：按住鼠标拖动矩形区域');
  });

  el('imageUpload').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!selectedObj || selectedObj.data?.kind !== 'imageBox') {
      setStatus('请先点击一个图片框再替换。', true);
      e.target.value = '';
      return;
    }
    try {
      setStatus('加载图片中...');
      const dataUrl = await loadFileAsDataUrl(file);
      const imgEl = await loadImageElementFromUrl(dataUrl);

      // Remove old fill
      if (selectedObj.data.fill) {
        canvas.remove(selectedObj.data.fill);
        selectedObj.data.fill = null;
      }

      const cropMode = selectedObj.data?.cropMode ?? 'cover';
      const scaleX0 = selectedObj.width / imgEl.naturalWidth;
      const scaleY0 = selectedObj.height / imgEl.naturalHeight;

      let usedScaleX = scaleX0;
      let usedScaleY = scaleY0;
      if (cropMode === 'contain') {
        const s = Math.min(scaleX0, scaleY0);
        usedScaleX = s;
        usedScaleY = s;
      } else if (cropMode === 'cover') {
        const s = Math.max(scaleX0, scaleY0);
        usedScaleX = s;
        usedScaleY = s;
      }

      const scaledW = imgEl.naturalWidth * usedScaleX;
      const scaledH = imgEl.naturalHeight * usedScaleY;

      const imgObj = new fabric.Image(imgEl, {
        left: selectedObj.left + (selectedObj.width - scaledW) / 2,
        top: selectedObj.top + (selectedObj.height - scaledH) / 2,
        originX: 'left',
        originY: 'top',
        scaleX: usedScaleX,
        scaleY: usedScaleY,
        selectable: false,
        evented: false,
      });

      // Clip to box region (absolute)
      const clipRect = new fabric.Rect({
        left: selectedObj.left,
        top: selectedObj.top,
        width: selectedObj.width,
        height: selectedObj.height,
        absolutePositioned: true,
        rx: selectedObj.data?.cornerRadius ?? selectedObj.rx ?? 0,
        ry: selectedObj.data?.cornerRadius ?? selectedObj.ry ?? 0,
      });
      imgObj.clipPath = clipRect;

      selectedObj.data.fill = imgObj;
      selectedObj.data.naturalW = imgEl.naturalWidth || imgEl.width;
      selectedObj.data.naturalH = imgEl.naturalHeight || imgEl.height;

      canvas.add(imgObj);
      imgObj.sendToBack();
      canvas.requestRenderAll();
      setStatus('图片已替换。你可以拖动/缩放图片框。');
    } catch (err) {
      console.error(err);
      setStatus('图片替换失败，请重试。', true);
    } finally {
      e.target.value = '';
    }
  });

  el('btnRemoveImageBox').addEventListener('click', () => {
    if (!selectedObj || selectedObj.data?.kind !== 'imageBox') return;
    const fill = selectedObj.data.fill;
    if (fill) canvas.remove(fill);
    canvas.remove(selectedObj);
    selectedObj = null;
    canvas.requestRenderAll();
    setStatus('图片框已删除。');
  });

  el('btnExport').addEventListener('click', () => {
    if (!state.hasTemplate) return;

    const qualityMul = Number(el('exportScale').value);
    const targetW = Number(el('exportWidth').value);
    const targetH = Number(el('exportHeight').value);
    const fitMode = el('exportScaleMode').value; // contain/cover/stretch

    if (!targetW || !targetH || targetW <= 0 || targetH <= 0) {
      setStatus('请填写正确的输出宽高。', true);
      return;
    }

    const baseW = state.canvasW;
    const baseH = state.canvasH;

    // Decide how much to render in Fabric (for crispness)
    const sx = targetW / baseW;
    const sy = targetH / baseH;
    const scaleFit = fitMode === 'contain' ? Math.min(sx, sy) : fitMode === 'cover' ? Math.max(sx, sy) : Math.max(sx, sy);
    const fabricMultiplier = qualityMul * scaleFit;

    setStatus('导出中，请稍等...');
    el('btnExport').disabled = true;
    canvas.discardActiveObject();
    canvas.requestRenderAll();

    const url = canvas.toDataURL({
      format: 'png',
      quality: 1,
      multiplier: fabricMultiplier,
    });

    const img = new Image();
    img.onload = () => {
      try {
        const off = document.createElement('canvas');
        off.width = Math.round(targetW);
        off.height = Math.round(targetH);
        const ctx = off.getContext('2d');

        ctx.clearRect(0, 0, off.width, off.height);

        if (fitMode === 'stretch') {
          ctx.drawImage(img, 0, 0, off.width, off.height);
        } else {
          const mappedW = baseW * scaleFit;
          const mappedH = baseH * scaleFit;
          const offsetX = (off.width - mappedW) / 2;
          const offsetY = (off.height - mappedH) / 2;
          ctx.drawImage(img, offsetX, offsetY, mappedW, mappedH);
        }

        const outUrl = off.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = outUrl;
        a.download = `poster-export-${targetW}x${targetH}.png`;
        a.click();
        setStatus(`已导出 poster-export-${targetW}x${targetH}.png`);
      } finally {
        el('btnExport').disabled = false;
      }
    };
    img.onerror = () => {
      el('btnExport').disabled = false;
      setStatus('导出失败，请重试。', true);
    };
    img.src = url;
  });
}

function wireCanvasEvents() {
  canvas.on('selection:created', (e) => {
    const obj = e.selected?.[0] || null;
    if (obj) {
      if (obj.data?.kind === 'ocrText') {
        selectedCandidate = null;
        el('btnConfirmCandidate').disabled = true;
        el('btnApplyImageStyleAll').disabled = true;
        updateTextUI(obj);
      } else if (obj.data?.kind === 'imageBox') {
        selectedCandidate = null;
        el('btnConfirmCandidate').disabled = true;
        updateTextUI(null);
        setSelectedForImageUI(obj);
        selectedObj = obj;
        el('btnRemoveImageBox').disabled = false;
        el('btnApplyImageStyleAll').disabled = false;
        updateImageStyleUIFromRect(obj);
      } else if (obj.data?.kind === 'imageCandidate') {
        updateTextUI(null);
        selectedObj = null;
        selectedCandidate = obj;
        el('btnRemoveImageBox').disabled = true;
        el('btnConfirmCandidate').disabled = false;
        el('btnApplyImageStyleAll').disabled = true;
      }
    }
  });
  canvas.on('selection:updated', (e) => {
    const obj = e.selected?.[0] || null;
    if (obj) {
      if (obj.data?.kind === 'ocrText') {
        selectedCandidate = null;
        el('btnConfirmCandidate').disabled = true;
        el('btnApplyImageStyleAll').disabled = true;
        updateTextUI(obj);
      } else if (obj.data?.kind === 'imageBox') {
        selectedCandidate = null;
        el('btnConfirmCandidate').disabled = true;
        updateTextUI(null);
        selectedObj = obj;
        el('btnRemoveImageBox').disabled = false;
        el('btnApplyImageStyleAll').disabled = false;
        updateImageStyleUIFromRect(obj);
      } else if (obj.data?.kind === 'imageCandidate') {
        updateTextUI(null);
        selectedObj = null;
        selectedCandidate = obj;
        el('btnRemoveImageBox').disabled = true;
        el('btnConfirmCandidate').disabled = false;
        el('btnApplyImageStyleAll').disabled = true;
      }
    }
  });
  canvas.on('selection:cleared', () => {
    updateTextUI(null);
    el('btnRemoveImageBox').disabled = true;
    el('btnConfirmCandidate').disabled = true;
    el('btnApplyImageStyleAll').disabled = true;
    selectedObj = null;
    selectedCandidate = null;
  });

  canvas.on('mouse:down', (opt) => {
    if (!drawImageBoxMode.active) return;
    const p = canvas.getPointer(opt.e);
    const x = p.x;
    const y = p.y;
    drawImageBoxMode.start = { x, y };
    addImageBoxPreview(x, y, x, y);
  });

  canvas.on('mouse:move', (opt) => {
    if (!drawImageBoxMode.active) return;
    if (!drawImageBoxMode.start) return;
    const p = canvas.getPointer(opt.e);
    const x2 = p.x;
    const y2 = p.y;
    addImageBoxPreview(drawImageBoxMode.start.x, drawImageBoxMode.start.y, x2, y2);
  });

  canvas.on('mouse:up', () => {
    if (!drawImageBoxMode.active) return;
    drawImageBoxMode.active = false;
    setCursorForMode(false);

    const r = drawImageBoxMode.rectPreview;
    drawImageBoxMode.rectPreview = null;
    drawImageBoxMode.start = null;

    if (!r) return;
    if (r.width < 18 || r.height < 18) {
      canvas.remove(r);
      canvas.requestRenderAll();
      setStatus('图片框太小，已取消。', true);
      return;
    }
    r.setCoords();
    canvas.setActiveObject(r);
    canvas.requestRenderAll();
    selectedObj = r;
    el('btnRemoveImageBox').disabled = false;
    updateTextUI(null);
    setStatus('图片框创建完成。点击“替换选中图片”。');
  });
}

function initTextStyleUI() {
  // Disable color pickers based on current state
  el('bgColor').disabled = !el('enableBg').checked;
  el('strokeWidth').disabled = !el('enableStroke').checked;
  el('strokeColor').disabled = !el('enableStroke').checked;

  // Keep slider -> textbox selection intuitive
  el('btnApplyText').disabled = false;
}

function wireExportScaleUI() {
  const s = el('exportScale');
  const v = el('exportScaleVal');
  v.textContent = `${Number(s.value).toFixed(1)}x`;
  s.addEventListener('input', () => {
    v.textContent = `${Number(s.value).toFixed(1)}x`;
  });
}

// Init
wireUI();
wireCanvasEvents();
initTextStyleUI();
wireExportScaleUI();

