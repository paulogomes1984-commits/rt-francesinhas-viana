import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import sheet00 from "@/assets/rt-burger-fall-sheet-00.jpg.asset.json";
import sheet01 from "@/assets/rt-burger-fall-sheet-01.jpg.asset.json";
import sheet02 from "@/assets/rt-burger-fall-sheet-02.jpg.asset.json";
import sheet03 from "@/assets/rt-burger-fall-sheet-03.jpg.asset.json";
import sheet04 from "@/assets/rt-burger-fall-sheet-04.jpg.asset.json";
import sheet05 from "@/assets/rt-burger-fall-sheet-05.jpg.asset.json";
import sheet06 from "@/assets/rt-burger-fall-sheet-06.jpg.asset.json";
import sheet07 from "@/assets/rt-burger-fall-sheet-07.jpg.asset.json";
import sheet08 from "@/assets/rt-burger-fall-sheet-08.jpg.asset.json";
import sheet09 from "@/assets/rt-burger-fall-sheet-09.jpg.asset.json";
import posterAsset from "@/assets/rt-burger-fall-poster.jpg.asset.json";

const SHEETS = [sheet00, sheet01, sheet02, sheet03, sheet04, sheet05, sheet06, sheet07, sheet08, sheet09];
const LAST_FRAME = 235;
const FRAMES_PER_SHEET = 25;
const SPRITE_COLUMNS = 5;
const FRAME_WIDTH = 960;
const FRAME_HEIGHT = 540;
const RETRY_DELAY = 2000;
const MAX_FRAMES_PER_SECOND = 120;
const SLICE_BUDGET_MS = 6;

type Frame = { source: CanvasImageSource; sx: number; sy: number };
type Sheet = { frames: Frame[]; dispose: () => void };

type InfoScrollSequenceProps = {
  children: ReactNode;
};

const InfoScrollSequence = ({ children }: InfoScrollSequenceProps) => {
  const sectionRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sheetsRef = useRef(new Map<number, Sheet>());
  const requestSheetRef = useRef<((index: number, direction: number) => void) | null>(null);
  const requestedFrameRef = useRef(0);
  const directionRef = useRef(1);
  const sizeRef = useRef({ width: 0, height: 0 });
  const frameRef = useRef(-1);
  const rafRef = useRef<number | null>(null);
  const targetFrameRef = useRef(0);
  const lastTimeRef = useRef<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const getFrame = useCallback((index: number) => {
    if (index < 0 || index > LAST_FRAME) return undefined;
    return sheetsRef.current.get(Math.floor(index / FRAMES_PER_SHEET))?.frames[index % FRAMES_PER_SHEET];
  }, []);

  const drawFrame = useCallback((frame: number) => {
    const canvas = canvasRef.current;
    const index = Math.min(LAST_FRAME, Math.max(0, Math.round(frame)));
    requestedFrameRef.current = index;
    requestSheetRef.current?.(Math.floor(index / FRAMES_PER_SHEET), directionRef.current);
    if (!canvas) return false;

    // Fall back to the closest ready frame so the picture never blanks or freezes on a stale pose.
    let entry = getFrame(index);
    for (let offset = 1; !entry && offset <= LAST_FRAME; offset += 1) {
      entry = getFrame(index - offset) ?? getFrame(index + offset);
    }
    if (!entry) return false;

    if (sizeRef.current.width === 0) {
      const rect = canvas.getBoundingClientRect();
      sizeRef.current = { width: rect.width, height: rect.height };
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(sizeRef.current.width * dpr));
    const height = Math.max(1, Math.round(sizeRef.current.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const context = canvas.getContext("2d");
    if (!context) return false;

    const scale = Math.max(width / FRAME_WIDTH, height / FRAME_HEIGHT);
    const drawWidth = FRAME_WIDTH * scale;
    const drawHeight = FRAME_HEIGHT * scale;
    context.imageSmoothingQuality = "high";
    // Preserve the original sharp images instead of overlapping different poses.
    context.drawImage(
      entry.source,
      entry.sx,
      entry.sy,
      FRAME_WIDTH,
      FRAME_HEIGHT,
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
    return true;
  }, [getFrame]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReducedMotion(mediaQuery.matches);
    updatePreference();
    mediaQuery.addEventListener("change", updatePreference);
    return () => mediaQuery.removeEventListener("change", updatePreference);
  }, []);

  useEffect(() => {
    let active = true;
    let wanted: number[] = [];
    let queue: Promise<void> = Promise.resolve();
    let prefetched = false;
    const sheets = sheetsRef.current;
    const blobs = new Map<number, Promise<Blob>>();
    const loading = new Set<number>();
    const retryAt = new Map<number, number>();

    const fetchBlob = (index: number) => {
      let blob = blobs.get(index);
      if (!blob) {
        blob = fetch(SHEETS[index].url).then((response) => {
          if (!response.ok) throw new Error(`Sheet ${index} failed to load`);
          return response.blob();
        });
        blob.catch(() => blobs.delete(index));
        blobs.set(index, blob);
      }
      return blob;
    };

    // Download every sheet once so later decoding never waits on the network.
    const prefetchAll = async () => {
      for (let index = 0; index < SHEETS.length && active; index += 1) {
        try { await fetchBlob(index); } catch { /* retried when the sheet is needed */ }
      }
    };

    const position = (local: number) => ({
      sx: (local % SPRITE_COLUMNS) * FRAME_WIDTH,
      sy: Math.floor(local / SPRITE_COLUMNS) * FRAME_HEIGHT,
    });
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    const decode = async (index: number, blob: Blob, direction: number) => {
      const count = Math.min(FRAMES_PER_SHEET, LAST_FRAME + 1 - index * FRAMES_PER_SHEET);
      const frames: Frame[] = new Array(count);
      let disposed = false;

      if (typeof createImageBitmap !== "function") {
        const url = URL.createObjectURL(blob);
        const image = new Image();
        image.src = url;
        try { await image.decode(); } finally { URL.revokeObjectURL(url); }
        if (!active || !wanted.includes(index)) return;
        for (let local = 0; local < count; local += 1) frames[local] = { source: image, ...position(local) };
        sheets.set(index, { frames, dispose: () => undefined });
        return;
      }

      // Decode off the main thread, then slice into small per-frame bitmaps one at a time:
      // neither drawing nor slicing ever blocks a rendered frame, which caused the visible hitches.
      const full = await createImageBitmap(blob);
      try {
        if (!active || !wanted.includes(index)) return;
        sheets.set(index, {
          frames,
          dispose: () => {
            disposed = true;
            frames.forEach((frame) => (frame.source as ImageBitmap).close());
          },
        });
        // Fill from the side playback arrives at, so it can enter the sheet before slicing ends.
        let burstStart = performance.now();
        for (let step = 0; step < count && !disposed; step += 1) {
          const local = direction >= 0 ? step : count - 1 - step;
          const { sx, sy } = position(local);
          const bitmap = await createImageBitmap(full, sx, sy, FRAME_WIDTH, FRAME_HEIGHT);
          if (disposed) {
            bitmap.close();
            break;
          }
          frames[local] = { source: bitmap, sx: 0, sy: 0 };
          if (step === 0 && drawFrame(requestedFrameRef.current)) setLoaded(true);
          // Slice in short bursts: long enough to stay ahead of playback, short enough to never drop a frame.
          if (performance.now() - burstStart > SLICE_BUDGET_MS) {
            await pause();
            burstStart = performance.now();
          }
        }
      } finally {
        full.close();
      }
    };

    const load = (index: number, direction: number) => {
      if (sheets.has(index) || loading.has(index) || (retryAt.get(index) ?? 0) > performance.now()) return;
      loading.add(index);
      const blob = fetchBlob(index);
      blob.catch(() => undefined);
      // One decode at a time keeps peak memory bounded on phones.
      queue = queue.then(async () => {
        try {
          if (!active || !wanted.includes(index)) return;
          await decode(index, await blob, direction);
          if (active && !prefetched) {
            prefetched = true;
            void prefetchAll();
          }
        } catch {
          retryAt.set(index, performance.now() + RETRY_DELAY);
        } finally {
          loading.delete(index);
        }
      });
    };

    requestSheetRef.current = (center, direction) => {
      const ahead = direction >= 0 ? 1 : -1;
      const order = [center, center + ahead, center - ahead];
      // Larger screens have the memory to keep one more sheet ready in the scroll direction.
      if (window.innerWidth >= 1024) order.splice(2, 0, center + ahead * 2);
      wanted = order.filter((index) => index >= 0 && index < SHEETS.length);
      for (const [index, sheet] of sheets) {
        if (wanted.includes(index)) continue;
        sheet.dispose();
        sheets.delete(index);
      }
      wanted.forEach((index) => load(index, index === center ? 1 : Math.sign(index - center)));
    };

    const initialFrame = reducedMotion ? LAST_FRAME : Math.max(0, frameRef.current);
    frameRef.current = initialFrame;
    drawFrame(initialFrame);
    return () => {
      active = false;
      requestSheetRef.current = null;
      sheets.forEach((sheet) => sheet.dispose());
      sheets.clear();
    };
  }, [drawFrame, reducedMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      sizeRef.current = { width: entry.contentRect.width, height: entry.contentRect.height };
      drawFrame(Math.max(0, frameRef.current));
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawFrame]);

  useEffect(() => {
    // Pause on the last ready frame instead of skipping ahead, then continue smoothly once decoded.
    const holdAtReadyEdge = (current: number, next: number) => {
      const from = Math.round(current);
      const to = Math.round(next);
      if (from === to || !getFrame(from)) return next;
      const step = to > from ? 1 : -1;
      for (let index = from + step; index !== to + step; index += step) {
        if (!getFrame(index)) return index - step;
      }
      return next;
    };

    const animate = (time: number) => {
      rafRef.current = null;
      const elapsed = Math.min(64, lastTimeRef.current === null ? 16 : time - lastTimeRef.current);
      lastTimeRef.current = time;
      const current = Math.max(0, frameRef.current);
      const difference = targetFrameRef.current - current;
      directionRef.current = difference >= 0 ? 1 : -1;
      // Cap the playback rate so catching up after a fast scroll still plays as video, not as a jump.
      const maxStep = (elapsed / 1000) * MAX_FRAMES_PER_SECOND;
      const easedStep = difference * (1 - Math.exp(-elapsed / 50));
      const eased = Math.abs(difference) < 0.005
        ? targetFrameRef.current
        : current + Math.max(-maxStep, Math.min(maxStep, easedStep));
      const next = holdAtReadyEdge(current, eased);
      frameRef.current = next;
      drawFrame(next);
      if (Math.abs(targetFrameRef.current - next) >= 0.005) {
        rafRef.current = requestAnimationFrame(animate);
      } else {
        lastTimeRef.current = null;
      }
    };

    const update = () => {
      const section = sectionRef.current;
      if (!section) return;

      if (reducedMotion) {
        drawFrame(LAST_FRAME);
        return;
      }

      const rect = section.getBoundingClientRect();
      const distance = Math.max(1, section.offsetHeight - window.innerHeight);
      const progress = Math.min(1, Math.max(0, -rect.top / distance));
      targetFrameRef.current = progress * LAST_FRAME;
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(animate);
    };

    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      lastTimeRef.current = null;
    };
  }, [drawFrame, getFrame, reducedMotion]);

  return (
    <div ref={sectionRef} className="relative isolate bg-background">
      {/* 100vh (not dvh) keeps the picture a fixed size while a phone's address bar hides or shows. */}
      <div className="sticky top-0 z-0 h-screen overflow-hidden" aria-hidden="true">
        <img
          src={posterAsset.url}
          alt=""
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ${loaded ? "opacity-0" : "opacity-100"}`}
          loading="lazy"
        />
        <canvas
          ref={canvasRef}
          className={`absolute inset-0 h-full w-full transition-opacity duration-500 ${loaded ? "opacity-100" : "opacity-0"}`}
        />
        <div className="absolute inset-0 bg-background/55" />
        <div className="absolute inset-0 bg-gradient-to-b from-background/65 via-background/35 to-background/75" />
      </div>
      <div className="relative z-10 -mt-[100vh]">{children}</div>
    </div>
  );
};

export default InfoScrollSequence;
