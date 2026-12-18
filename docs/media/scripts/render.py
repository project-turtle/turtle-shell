#!/usr/bin/env python3
"""Turns recorded VM frames into README media.

    docs/media/scripts/render.py hero dock      # several clips render in parallel
    docs/media/scripts/render.py hero --draft   # quick look: contact sheet + rough .webm

Reads _work/media/frames/<clip>/ (PNG frames + frames.json from
vm/recorder.js), resamples them to a steady frame rate using each frame's
video time, draws the pointer (the VM's screenshots have none), crossfades
the end into the start so the loop is seamless, and writes:

  docs/media/masters/<clip>.webm   VP9 master at the recorded resolution
  docs/media/<clip>.webp           looping animated WebP for the README
  _work/media/sheets/<clip>.png    contact sheet (8 frames) to look at

--draft writes only the sheet and a fast, rough _work/media/drafts/<clip>.webm
(docs/media is left alone); --no-webp skips the slow WebP. Frames stream
straight into ffmpeg (raw RGB on its stdin); --keep also saves them as PNGs.

Needs python3-pillow (with WebP) and ffmpeg (with libvpx-vp9).
"""

import argparse
import bisect
import json
import math
import os
import queue
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed

from PIL import Image, ImageDraw, ImageFilter

ROOT = subprocess.run(['git', '-C', os.path.dirname(os.path.abspath(__file__)), 'rev-parse',
                       '--show-toplevel'], capture_output=True, text=True, check=True).stdout.strip()
FRAMES = os.path.join(ROOT, '_work/media/frames')
OUT = os.path.join(ROOT, 'docs/media')
SHEETS = os.path.join(ROOT, '_work/media/sheets')
DRAFTS = os.path.join(ROOT, '_work/media/drafts')

# Per-clip output: README width, frame rate, crop (x, y, w, h in recorded
# pixels; None = all), trim (start/end in ms of video; end None = all),
# crossfade (ms), WebP quality (lossy: below ~97 dark UI shows 16 px blocks;
# the VP9 masters are CRF 20). WebP method: METHOD unless a clip sets one.
METHOD = 4
CLIPS = {
    'hero': dict(width=960, fps=30, xfade=500, quality=98),
    'dock': dict(width=800, fps=30, xfade=400, quality=98),
    # Monitors drawn as two screens on a dark card (readable at card size).
    'multi-monitor': dict(width=960, fps=30, xfade=400, quality=98, layout='screens'),
    'spotlight': dict(width=800, fps=30, xfade=400, quality=98),
    # Recorded at 1920x1080 (the whole context menu fits).
    'controls': dict(width=960, fps=30, xfade=400, quality=98),
    'appearance': dict(width=800, fps=30, xfade=400, quality=98),
    'windows': dict(width=800, fps=30, xfade=400, quality=98),
    'probe': dict(width=800, fps=30, xfade=300, quality=98),
}


def cursor_sprite(scale=1.0, pressed=False):
    """A pointer arrow (black with a white rim, soft shadow), hotspot at (pad, pad)."""
    ss = 4
    pts = [(0, 0), (0, 16.5), (4.2, 12.6), (7.0, 19.0), (9.6, 17.9), (6.9, 11.6), (12.2, 11.6)]
    size = int(34 * scale) * ss
    pad = int(6 * scale) * ss
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    k = (1.0 if not pressed else 0.92) * scale * ss * 1.15
    poly = [(pad + x * k, pad + y * k) for x, y in pts]
    shadow = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).polygon([(x + 1.5 * ss * scale, y + 2.5 * ss * scale) for x, y in poly],
                                   fill=(0, 0, 0, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(2.2 * ss * scale))
    img.alpha_composite(shadow)
    d = ImageDraw.Draw(img)
    d.polygon(poly, fill=(255, 255, 255, 255))
    # Inset the black body inside the white rim.
    cx = sum(p[0] for p in poly) / len(poly)
    cy = sum(p[1] for p in poly) / len(poly)
    inset = 1.6 * ss * scale
    inner = []
    for x, y in poly:
        dx, dy = cx - x, cy - y
        dist = math.hypot(dx, dy) or 1
        inner.append((x + dx / dist * inset * 1.4, y + dy / dist * inset * 1.4))
    d.polygon(inner, fill=(18, 18, 18, 255))
    img = img.resize((size // ss, size // ss), Image.LANCZOS)
    return img, pad // ss


def ring_sprite(scale=1.0, t=0.0):
    """A soft click ring, t 0..1 (grows and fades)."""
    size = int(64 * scale)
    img = Image.new('RGBA', (size * 4, size * 4), (0, 0, 0, 0))
    r = (10 + 16 * t) * scale * 4
    c = size * 2
    alpha = int(150 * (1 - t))
    ImageDraw.Draw(img).ellipse([c - r, c - r, c + r, c + r], outline=(255, 255, 255, alpha),
                                width=int(3 * scale * 4))
    return img.resize((size, size), Image.LANCZOS), size // 2


SCREEN_PAD, SCREEN_GAP, SCREEN_RADIUS = 36, 36, 14
_masks = {}


def screens(img, monitors):
    """Each monitor as a rounded screen with a bezel, side by side on a card."""
    mons = sorted(monitors, key=lambda m: m['x'])
    h = max(m['height'] for m in mons)
    w = sum(m['width'] for m in mons) + SCREEN_GAP * (len(mons) - 1)
    card = Image.new('RGB', (w + 2 * SCREEN_PAD, h + 2 * SCREEN_PAD), (22, 22, 26))
    x = SCREEN_PAD
    for m in mons:
        size = (m['width'], m['height'])
        if size not in _masks:
            mask = Image.new('L', (size[0] * 4, size[1] * 4), 0)
            ImageDraw.Draw(mask).rounded_rectangle([0, 0, size[0] * 4 - 1, size[1] * 4 - 1],
                                                   SCREEN_RADIUS * 4, fill=255)
            _masks[size] = mask.resize(size, Image.LANCZOS)
        bezel = [x - 5, SCREEN_PAD - 5, x + m['width'] + 4, SCREEN_PAD + m['height'] + 4]
        ImageDraw.Draw(card).rounded_rectangle(bezel, SCREEN_RADIUS + 5, fill=(52, 52, 58))
        part = img.crop((m['x'], m['y'], m['x'] + m['width'], m['y'] + m['height'])).convert('RGB')
        card.paste(part, (x, SCREEN_PAD), _masks[size])
        x += m['width'] + SCREEN_GAP
    return card


def is_transparent_glitch(path):
    """True if a captured RGBA frame lost its background (alpha ~ 0 across the stage)."""
    with Image.open(path) as im:
        if im.mode != 'RGBA':
            return False
        w, h = im.size
        return (im.getpixel((w // 4, h // 2))[3] < 128
                and im.getpixel((3 * w // 4, h // 2))[3] < 128)


def load(clip, log, threads):
    d = os.path.join(FRAMES, clip)
    with open(os.path.join(d, 'frames.json')) as f:
        meta = json.load(f)
    raw = sorted(meta['frames'], key=lambda fr: fr['t'])
    # PNG decoding releases the GIL, so threads check the frames in parallel.
    with ThreadPoolExecutor(max(1, threads)) as pool:
        glitch = list(pool.map(is_transparent_glitch,
                               [os.path.join(d, f'f{fr["i"]:05d}.png') for fr in raw]))
    frames = [fr for fr, bad in zip(raw, glitch) if not bad]
    dropped = len(raw) - len(frames)
    if dropped:
        log(f'{clip}: dropped {dropped} transparent-background glitch frame(s)')
    return d, meta, frames


def sample(frames, times, t):
    i = bisect.bisect_left(times, t)
    if i <= 0:
        return frames[0], frames[0], 0.0
    if i >= len(frames):
        return frames[-1], frames[-1], 0.0
    a, b = frames[i - 1], frames[i]
    span = (b['t'] - a['t']) or 1
    return a, b, (t - a['t']) / span


class Encoder:
    """ffmpeg reading raw RGB frames from its stdin, fed by a thread so it encodes
    while Python draws the next frames and the WebP."""

    def __init__(self, args, size, fps, threads):
        cmd = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo',
               '-pix_fmt', 'rgb24', '-s', f'{size[0]}x{size[1]}', '-framerate', str(fps),
               '-i', '-'] + args[:-1] + (['-threads', str(threads)] if threads else []) + args[-1:]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        self.queue = queue.Queue(maxsize=16)
        self.error = None
        self.thread = threading.Thread(target=self._feed, daemon=True)
        self.thread.start()

    def _feed(self):
        while (img := self.queue.get()) is not None:
            if self.error is None:
                try:
                    self.proc.stdin.write(img.tobytes())
                except OSError as e:
                    self.error = e
        try:
            self.proc.stdin.close()
        except OSError:
            pass

    def add(self, img):
        self.queue.put(img)

    def abort(self):
        self.proc.kill()
        self.queue.put(None)
        self.thread.join()
        self.proc.wait()

    def finish(self):
        self.queue.put(None)
        self.thread.join()
        if self.proc.wait() != 0 or self.error:
            raise RuntimeError(f'ffmpeg failed (exit {self.proc.returncode}, {self.error})')


def render(clip, opts, sheet=True, keep=False, draft=False, webp=True, threads=0, log=print):
    src, meta, frames = load(clip, log, threads or os.cpu_count())
    cfg = dict(CLIPS.get(clip, {}))
    cfg.update({k: v for k, v in opts.items() if v is not None})
    fps = cfg.get('fps', 30)
    start = cfg.get('start', 0)
    end = cfg.get('end') or frames[-1]['t']
    xfade = cfg.get('xfade', 400)
    crop = cfg.get('crop')
    times = [fr['t'] for fr in frames]
    n = int((end - start) * fps / 1000)
    k = int(xfade * fps / 1000)
    if not (k > 0 and n > 2 * k):
        k = 0
    log(f'{clip}: {len(frames)} recorded frames over {frames[-1]["t"] / 1000:.1f}s; '
        f'{n} output frames at {fps} fps, crossfade {k}')

    first = Image.open(os.path.join(src, f'f{frames[0]["i"]:05d}.png'))
    W, H = first.size
    cx, cy, cw, ch = crop or (0, 0, W, H)
    if cfg.get('layout') == 'screens':
        cw, ch = screens(first.convert('RGBA'), meta['monitors']).size
    cscale = cfg.get('cursor_scale', 1.0)
    cursor, hot = cursor_sprite(cscale)
    cursor_down, hot_down = cursor_sprite(cscale, pressed=True)

    # Press times (for the click ring).
    presses = [fr['t'] for prev, fr in zip(frames, frames[1:]) if fr['down'] and not prev['down']]

    cache = {}

    def frame_at(t):
        a, b, f = sample(frames, times, t)
        pick = a if f < 0.5 else b
        key = pick['i']
        if key not in cache:
            if len(cache) > 8:
                cache.pop(next(iter(cache)))
            cache[key] = Image.open(os.path.join(src, f'f{key:05d}.png')).convert('RGBA')
        img = cache[key].copy()
        x = a['x'] + (b['x'] - a['x']) * f
        y = a['y'] + (b['y'] - a['y']) * f
        if pick.get('cursor', True):
            for pt in presses:
                dt = (t - pt) / 450.0
                if 0 <= dt < 1:
                    ring, rc = ring_sprite(cscale, dt)
                    img.alpha_composite(ring, (int(x - rc), int(y - rc)))
            spr, hs = (cursor_down, hot_down) if pick['down'] else (cursor, hot)
            px, py = int(round(x - hs)), int(round(y - hs))
            if -spr.width < px < W and -spr.height < py < H:
                layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
                layer.paste(spr, (px, py))
                img = Image.alpha_composite(img, layer)
        if cfg.get('layout') == 'screens':
            return screens(img, meta['monitors'])
        return img.crop((cx, cy, cx + cw, cy + ch)).convert('RGB')

    # Output frames stream one at a time (only the crossfade's head is kept):
    # the loop drops the first k frames and fades them into the last k.
    count = n - k
    dur = count / fps
    if draft:
        os.makedirs(DRAFTS, exist_ok=True)
        master = os.path.join(DRAFTS, f'{clip}.webm')
        venc = ['-crf', '32', '-deadline', 'realtime', '-cpu-used', '8']
    else:
        os.makedirs(os.path.join(OUT, 'masters'), exist_ok=True)
        master = os.path.join(OUT, 'masters', f'{clip}.webm')
        venc = ['-crf', str(cfg.get('crf', 20)), '-deadline', 'good', '-cpu-used', '1']
    enc = Encoder(['-c:v', 'libvpx-vp9', '-b:v', '0', '-pix_fmt', 'yuv420p', '-row-mt', '1']
                  + venc + [master], (cw, ch), fps, threads)
    width = cfg.get('width', 640)
    wfps = cfg.get('webp_fps', fps)
    step = fps / wfps
    webp_picks = [int(i * step) for i in range(int(count / step))] if webp and not draft else []
    wanted = set(webp_picks)
    height = round(ch * width / cw / 2) * 2
    sheet_picks = [int(i * (count - 1) / 7) for i in range(8)] if sheet else []
    small, thumbs = {}, {}
    tmp = tempfile.mkdtemp(prefix=f'turtle-media-{clip}-', dir=os.path.join(ROOT, '_work/media')) if keep else None
    try:
        head = [frame_at(start + j * 1000.0 / fps) for j in range(k)]
        for i in range(count):
            img = frame_at(start + (i + k) * 1000.0 / fps)
            j = i - (count - k)
            if j >= 0:
                img = Image.blend(img, head[j], (j + 1) / (k + 1))
            enc.add(img)
            if i in wanted:
                small[i] = img.resize((width, height), Image.LANCZOS)
            if i in sheet_picks:
                thumbs[i] = img.resize((480, int(480 * ch / cw)), Image.LANCZOS)
            if tmp:
                img.save(os.path.join(tmp, f'{i:05d}.png'))
        # ffmpeg finishes the master while the WebP encodes.
        if webp_picks:
            # The WebP through Pillow's libwebp animation encoder, with a key
            # frame at least every second: ffmpeg's libwebp_anim left faint
            # ghosts of earlier frames in flat areas for seconds (lossy
            # sub-frames that were "close enough" never got repainted).
            webp_path = os.path.join(OUT, f'{clip}.webp')
            seq = [small[i] for i in webp_picks]
            seq[0].save(webp_path, save_all=True, append_images=seq[1:], duration=1000 / wfps,
                        loop=0, lossless=False, quality=cfg.get('quality', 90),
                        method=cfg.get('method', METHOD), kmin=wfps // 2, kmax=wfps)
    except BaseException:
        enc.abort()
        raise
    enc.finish()
    out = [f'{os.path.relpath(master, ROOT)} ({os.path.getsize(master) / 1e6:.2f} MB)']
    if webp_picks:
        out.append(f'{os.path.relpath(webp_path, ROOT)} ({os.path.getsize(webp_path) / 1e6:.2f} MB)')
    log(f'{clip}: {dur:.2f}s -> ' + ', '.join(out))

    if sheet:
        os.makedirs(SHEETS, exist_ok=True)
        tw, th = thumbs[sheet_picks[0]].size
        sheet_img = Image.new('RGB', (tw * 4 + 5 * 4, th * 2 + 3 * 4), (40, 40, 40))
        for j, i in enumerate(sheet_picks):
            sheet_img.paste(thumbs[i], (4 + (j % 4) * (tw + 4), 4 + (j // 4) * (th + 4)))
            ImageDraw.Draw(sheet_img).text((8 + (j % 4) * (tw + 4), 6 + (j // 4) * (th + 4)),
                                           f'{i / fps:.1f}s', fill=(255, 255, 0))
        path = os.path.join(SHEETS, f'{clip}.png')
        sheet_img.save(path)
        log(f'{clip}: sheet {os.path.relpath(path, ROOT)}')
    if tmp:
        log(f'{clip}: frames kept in {tmp}')


def _render_job(clip, opts, kw):
    """One clip in a worker process; its lines come back together (no interleaving)."""
    lines = []
    render(clip, opts, log=lines.append, **kw)
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('clips', nargs='+')
    ap.add_argument('--start', type=float)
    ap.add_argument('--end', type=float)
    ap.add_argument('--fps', type=int)
    ap.add_argument('--quality', type=int)
    ap.add_argument('--method', type=int, help=f'WebP method 0-6 (default {METHOD})')
    ap.add_argument('--width', type=int)
    ap.add_argument('--draft', action='store_true',
                    help='only the contact sheet and a fast _work/media/drafts/<clip>.webm')
    ap.add_argument('--no-webp', dest='webp', action='store_false', help='skip the WebP')
    ap.add_argument('-j', '--jobs', type=int,
                    help='clips rendered at once (default: one per 4 CPUs, at most 4)')
    ap.add_argument('--keep', action='store_true', help='also save the rendered frames as PNGs')
    args = ap.parse_args()
    opts = dict(start=args.start, end=args.end, fps=args.fps, quality=args.quality,
                method=args.method, width=args.width)
    kw = dict(keep=args.keep, draft=args.draft, webp=args.webp)
    cpus = len(os.sched_getaffinity(0))
    jobs = max(1, min(len(args.clips), args.jobs or min(4, cpus // 4)))
    if jobs == 1:
        for clip in args.clips:
            render(clip, opts, **kw)
        return 0
    # Each clip is one Python process (drawing, WebP) plus ffmpeg; split the
    # CPUs between the ffmpegs so parallel clips don't oversubscribe the host.
    kw['threads'] = max(1, cpus // jobs - 1)
    print(f'rendering {len(args.clips)} clips, {jobs} at a time', flush=True)
    status = 0
    with ProcessPoolExecutor(jobs) as pool:
        futures = {pool.submit(_render_job, clip, opts, kw): clip for clip in args.clips}
        for fut in as_completed(futures):
            try:
                print('\n'.join(fut.result()), flush=True)
            except Exception as e:  # noqa: BLE001 - report every clip, then fail
                print(f'{futures[fut]}: FAILED: {type(e).__name__}: {e}', file=sys.stderr, flush=True)
                status = 1
    return status


if __name__ == '__main__':
    sys.exit(main())
