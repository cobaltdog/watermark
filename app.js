'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const once = (el, ev) => new Promise((res, rej) => {
  el.addEventListener(ev, res, { once: true });
  if (el instanceof HTMLMediaElement) el.addEventListener('error', () => rej(new Error("this file won't open in this browser")), { once: true });
});
const mb = n => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';

/* ---------- settings, kept in this browser ---------- */
const DEFAULTS = { pos: 'br', size: 18, opacity: 70, tint: 'original', gap: 3, quality: 92 };
const S = (() => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('wm.settings') || '{}') }; } catch { return { ...DEFAULTS }; } })();
const save = () => { try { localStorage.setItem('wm.settings', JSON.stringify(S)); } catch {} };

// The image can be large, so it lives in IndexedDB rather than localStorage.
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('watermark', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function kv(mode, fn) {
  const db = await dbp;
  return new Promise((res, rej) => {
    const t = db.transaction('kv', mode), q = fn(t.objectStore('kv'));
    t.oncomplete = () => res(q.result);
    t.onerror = () => rej(t.error);
  });
}

/* ---------- the mark ---------- */
let mark = null, markName = '', tints = {};

async function setMark(blob, name, persist) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const c = canvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  mark = c; markName = name; tints = {};
  if (persist) await kv('readwrite', s => s.put({ blob, name }, 'mark')).catch(() => {});
  paintMark();
}

// White or black version of the mark. Transparent images keep their alpha.
// Opaque ones (a JPEG logo) get alpha from how far each pixel is from the background colour.
function tinted() {
  if (S.tint === 'original') return mark;
  if (tints[S.tint]) return tints[S.tint];
  const c = canvas(mark.width, mark.height), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(mark, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  let opaque = true;
  for (let i = 3; i < p.length; i += 4) if (p[i] < 250) { opaque = false; break; }
  const lum = i => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
  const bg = lum(0), span = Math.max(bg, 255 - bg) || 255, v = S.tint === 'white' ? 255 : 0;
  for (let i = 0; i < p.length; i += 4) {
    if (opaque) p[i + 3] = Math.min(255, Math.abs(lum(i) - bg) * 255 / span);
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  x.putImageData(d, 0, 0);
  return (tints[S.tint] = c);
}

// Everything is in proportions of the media, so the preview matches the output.
function stamp(x, W, H) {
  if (!mark) return;
  const src = tinted();
  const w = W * S.size / 100, h = w * src.height / src.width, g = Math.min(W, H) * S.gap / 100;
  const px = { l: g, c: (W - w) / 2, r: W - w - g }[S.pos[1]];
  const py = { t: g, m: (H - h) / 2, b: H - h - g }[S.pos[0]];
  x.save();
  x.globalAlpha = S.opacity / 100;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, px, py, w, h);
  x.restore();
}

/* ---------- conversion ---------- */
async function doImage(it) {
  const bmp = await createImageBitmap(it.file);
  step(it, 0.3);
  const c = canvas(bmp.width, bmp.height), x = c.getContext('2d');
  x.fillStyle = '#fff'; // JPEG has no transparency
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(bmp, 0, 0);
  bmp.close();
  stamp(x, c.width, c.height);
  step(it, 0.6);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', S.quality / 100));
  if (!blob) throw new Error('the photo is too large for this browser');
  return { blob, ext: 'jpg' };
}

const VTYPE = window.MediaRecorder && [
  'video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a', 'video/mp4',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'
].find(t => MediaRecorder.isTypeSupported(t));
let actx;

async function doVideo(it) {
  if (!VTYPE) throw new Error("this browser can't record video; try Chrome, Edge or Safari");
  const url = URL.createObjectURL(it.file);
  const v = document.createElement('video');
  v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await once(v, 'loadeddata');
    const W = v.videoWidth & ~1, H = v.videoHeight & ~1; // H.264 wants even sizes
    const c = canvas(W, H), x = c.getContext('2d');
    const draw = () => { x.drawImage(v, 0, 0, W, H); stamp(x, W, H); };
    draw();

    const stream = c.captureStream();
    actx = actx || new AudioContext();
    if (actx.state === 'suspended') await actx.resume();
    const node = actx.createMediaElementSource(v), dest = actx.createMediaStreamDestination();
    node.connect(dest); // routed to the recorder only, so nothing plays out loud
    dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));

    const rate = Math.min(40e6, Math.max(2.5e6, Math.round(W * H * 30 * 0.15)));
    const rec = new MediaRecorder(stream, { mimeType: VTYPE, videoBitsPerSecond: rate, audioBitsPerSecond: 192000 });
    const chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const stopped = once(rec, 'stop');

    let live = true;
    const next = v.requestVideoFrameCallback ? () => v.requestVideoFrameCallback(tick) : () => requestAnimationFrame(tick);
    function tick() {
      if (!live) return;
      draw();
      if (isFinite(v.duration) && v.duration > 0) step(it, v.currentTime / v.duration);
      next();
    }
    const ended = once(v, 'ended');
    rec.start(1000);
    await v.play();
    next();
    await ended;
    live = false;
    draw();
    rec.stop();
    await stopped;
    node.disconnect();
    stream.getTracks().forEach(t => t.stop());
    return { blob: new Blob(chunks, { type: VTYPE.split(';')[0] }), ext: VTYPE.startsWith('video/mp4') ? 'mp4' : 'webm' };
  } finally {
    v.pause(); v.removeAttribute('src'); v.load();
    URL.revokeObjectURL(url);
  }
}

/* ---------- the queue ---------- */
const items = [];
let busy = false;
const list = $('#list'), queue = $('#queue'), go = $('#go');

function kindOf(f) {
  if (f.type.startsWith('video/')) return 'video';
  if (f.type.startsWith('image/')) return 'image';
  if (/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(f.name)) return 'video';
  if (/\.(jpe?g|png|webp|gif|avif|bmp|heic)$/i.test(f.name)) return 'image';
  return null;
}

function addFiles(files) {
  for (const file of files) {
    const kind = kindOf(file);
    if (!kind) continue;
    const it = { file, kind, state: 'waiting', p: 0 };
    it.el = document.createElement('li');
    it.el.className = 'item rise';
    it.el.innerHTML = '<span class="idx"></span><span class="name"></span><span class="meta"></span><span class="prog"><i></i></span>';
    it.el.querySelector('.name').textContent = file.name;
    list.append(it.el);
    items.push(it);
    paint(it);
  }
  update();
}

function paint(it) {
  const m = it.el.querySelector('.meta');
  it.el.className = 'item ' + it.state + (it.el.classList.contains('on') ? ' on' : '');
  it.el.querySelector('.prog i').style.width = (it.state === 'done' ? 100 : it.p * 100) + '%';
  m.textContent = '';
  if (it.state === 'waiting') {
    m.append(`${it.kind === 'video' ? 'video' : 'photo'} · ${mb(it.file.size)} · `);
    const b = document.createElement('button');
    b.textContent = 'remove';
    b.onclick = () => remove(it);
    m.append(b);
  } else if (it.state === 'working') {
    m.textContent = `working · ${Math.round(it.p * 100)}%`;
  } else if (it.state === 'done') {
    m.append(`done · ${mb(it.blob.size)} · `);
    const a = document.createElement('a');
    a.href = it.url; a.download = it.out; a.textContent = 'save';
    m.append(a);
  } else {
    m.textContent = `That one didn't work: ${it.err}.`;
  }
}

function step(it, p) {
  it.p = Math.max(0, Math.min(1, p));
  paint(it);
}

function remove(it) {
  items.splice(items.indexOf(it), 1);
  it.el.remove();
  if (it.url) URL.revokeObjectURL(it.url);
  update();
}

function update() {
  items.forEach((it, i) => { it.el.querySelector('.idx').textContent = String(i + 1).padStart(2, '0'); });
  queue.hidden = !items.length;
  const waiting = items.filter(i => i.state === 'waiting').length;
  const done = items.filter(i => i.state === 'done');
  go.disabled = busy;
  $('#clear').hidden = busy;
  if (busy) {
    const all = items.filter(i => i.state !== 'waiting').length;
    go.textContent = `Converting ${all} of ${all + waiting}`;
  } else if (waiting) go.textContent = `Convert ${waiting} file${waiting > 1 ? 's' : ''} →`;
  else if (done.length) go.textContent = `Save all ${done.length} →`;
  else go.textContent = 'Nothing to convert';
  if (!busy && !waiting && !done.length) go.disabled = true;
  previewDirty();
}

async function convert() {
  if (!mark) { openSettings(); flag('Add a watermark image first.'); return; }
  busy = true;
  for (const it of items.filter(i => i.state === 'waiting')) {
    if (!items.includes(it)) continue;
    it.state = 'working'; it.p = 0;
    paint(it); update();
    try {
      const { blob, ext } = await (it.kind === 'image' ? doImage(it) : doVideo(it));
      it.blob = blob;
      it.url = URL.createObjectURL(blob);
      it.out = it.file.name.replace(/\.[^.]+$/, '') + '-watermarked.' + ext;
      it.state = 'done';
    } catch (e) {
      it.state = 'failed';
      it.err = (e && e.message) || 'unknown reason';
      console.error(e);
    }
    paint(it);
  }
  busy = false;
  update();
}

async function saveAll() {
  for (const it of items.filter(i => i.state === 'done')) {
    it.el.querySelector('.meta a').click();
    await new Promise(r => setTimeout(r, 300));
  }
}

go.onclick = () => (items.some(i => i.state === 'waiting') ? convert() : saveAll());
$('#clear').onclick = () => { [...items].forEach(remove); };
$('#add').onclick = () => $('#pick').click();
$('#pick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };

// Focus follows pointer and keyboard.
function focusOn(li) {
  list.querySelectorAll('.on').forEach(n => n.classList.remove('on'));
  if (li) li.classList.add('on');
  list.classList.toggle('has-on', !!li);
  queue.classList.toggle('has-on', !!li);
}
list.addEventListener('mouseover', e => focusOn(e.target.closest('.item')));
list.addEventListener('focusin', e => focusOn(e.target.closest('.item')));
list.addEventListener('mouseleave', () => focusOn(null));
list.addEventListener('focusout', e => { if (!list.contains(e.relatedTarget)) focusOn(null); });

/* ---------- settings layer ---------- */
const menu = $('#menu'), layer = $('#settings');
function openSettings() {
  $('#page').hidden = true; layer.hidden = false;
  menu.textContent = 'Close'; menu.setAttribute('aria-expanded', 'true');
  drawPreview();
}
function closeSettings() {
  layer.hidden = true; $('#page').hidden = false;
  menu.textContent = 'Settings'; menu.setAttribute('aria-expanded', 'false');
  flag('');
}
menu.onclick = () => (layer.hidden ? openSettings() : closeSettings());
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !layer.hidden) closeSettings(); });

function flag(msg) { const f = $('#flag'); f.textContent = msg; f.hidden = !msg; }

function paintMark() {
  $('#markbtn').textContent = mark ? 'Change image' : 'Add a watermark image';
  $('#markname').textContent = mark ? markName : '';
  tints = {};
  drawPreview();
}
$('#markbtn').onclick = () => $('#markpick').click();
$('#markpick').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) await useMark(f);
};
async function useMark(f) {
  try { await setMark(f, f.name, true); flag(''); }
  catch { flag("That image won't open. Try a PNG or JPEG."); }
}

const POS = { tl: 'top left', tc: 'top centre', tr: 'top right', ml: 'middle left', mc: 'centre', mr: 'middle right', bl: 'bottom left', bc: 'bottom centre', br: 'bottom right' };
function paintPos() {
  $$('#pos button').forEach(b => { b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', b.dataset.p === S.pos); });
  $('#posname').textContent = POS[S.pos];
}
$$('#pos button').forEach(b => b.onclick = () => { S.pos = b.dataset.p; save(); paintPos(); drawPreview(); });

function paintTint() { $$('#tint button').forEach(b => { b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', b.dataset.t === S.tint); }); }
$$('#tint button').forEach(b => b.onclick = () => { S.tint = b.dataset.t; save(); paintTint(); drawPreview(); });

for (const id of ['size', 'opacity', 'gap', 'quality']) {
  const el = $('#' + id), out = el.parentElement.querySelector('.val');
  const show = () => { out.textContent = el.value + (id === 'quality' ? '' : '%'); };
  el.value = S[id]; show();
  el.oninput = () => { S[id] = +el.value; show(); save(); drawPreview(); };
}

/* ---------- preview ---------- */
let pvFor = null, pvSrc = null, pvFrame = 0;
function previewDirty() { if (items[0] !== pvFor) { pvFor = null; pvSrc = null; } }

async function previewSource() {
  const it = items[0];
  if (!it) return null;
  if (pvFor === it) return pvSrc;
  pvFor = it; pvSrc = null;
  try { pvSrc = it.kind === 'image' ? await thumbImage(it.file) : await thumbVideo(it.file); } catch {}
  return pvSrc;
}
async function thumbImage(f) {
  const b = await createImageBitmap(f);
  const k = Math.min(1, 1600 / b.width), c = canvas(Math.round(b.width * k), Math.round(b.height * k));
  c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
  b.close();
  return c;
}
async function thumbVideo(f) {
  const url = URL.createObjectURL(f), v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.src = url;
  try {
    await once(v, 'loadeddata');
    v.currentTime = Math.min(1, (v.duration || 0) / 2);
    await once(v, 'seeked');
    const k = Math.min(1, 1600 / v.videoWidth), c = canvas(Math.round(v.videoWidth * k), Math.round(v.videoHeight * k));
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

function drawPreview() {
  if (layer.hidden) return;
  cancelAnimationFrame(pvFrame);
  pvFrame = requestAnimationFrame(async () => {
    const src = await previewSource();
    const c = $('#preview'), ar = src ? src.height / src.width : 9 / 16;
    const w = Math.min(layer.clientWidth - parseFloat(getComputedStyle(layer).paddingLeft) - 24, innerHeight * 0.45 / ar);
    const dpr = devicePixelRatio || 1;
    c.style.width = w + 'px'; c.style.height = w * ar + 'px';
    c.width = Math.round(w * dpr); c.height = Math.round(w * ar * dpr);
    const x = c.getContext('2d');
    if (src) x.drawImage(src, 0, 0, c.width, c.height);
    else { x.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--i3').trim(); x.fillRect(0, 0, c.width, c.height); }
    stamp(x, c.width, c.height);
  });
}
addEventListener('resize', drawPreview);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawPreview);

/* ---------- drop anywhere ---------- */
const drop = $('#drop');
let depth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', e => {
  if (!hasFiles(e)) return;
  depth++;
  drop.textContent = layer.hidden ? 'Let go to add them.' : 'Let go to use it as the watermark.';
  drop.hidden = false;
});
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } });
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth = 0; drop.hidden = true;
  if (layer.hidden) addFiles(e.dataTransfer.files);
  else if (e.dataTransfer.files[0]) useMark(e.dataTransfer.files[0]);
});

/* ---------- start ---------- */
paintPos(); paintTint(); update();
kv('readonly', s => s.get('mark'))
  .then(r => r && setMark(r.blob, r.name, false))
  .catch(() => {});

console.log('%cwatermark', 'font-family:monospace', '— nothing leaves this tab. Not even this message.');
