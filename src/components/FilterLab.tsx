"use client";

import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  analyse,
  applyGrade,
  DEFAULT_CODE,
  decode,
  extractCode,
  defaultSettings,
  drawSample,
  encode,
  type Settings,
  type Zone,
  type ZoneKey,
  SWATCH_NAMES,
  hueParts,
  LOOKS,
} from "@/lib/codm";
import LooksGallery from "@/components/LooksGallery";
import ImportGuide, { copyCode, copyText } from "@/components/ImportGuide";
import { hashFor, readHash, shareUrl } from "@/lib/shareUrl";
import { lookName, nameFor, remove as removeCode, save as saveCode } from "@/lib/myCodes";
import MyCodesPanel, { useMyCodes } from "@/components/MyCodesPanel";
import TonalScope from "@/components/TonalScope";
import { rangeEdgeRaw, rangeRaw, swatchCss, zoneBri, zoneHue, zoneLabels, zoneSat, zoneTint } from "@/lib/panel";
import { createGradeGpu, type GradeGpu } from "@/lib/gpuGrade";
import { ScreenTestBar, ScreenTestProvider, useScreenTest } from "@/components/ScreenTest";
import { DEFAULT_SAMPLE, loadSample, SAMPLES, type SampleId } from "@/lib/samples";
import { EXPOSURE_MAX, EXPOSURE_MIN, priorEstimate, type ExposureEstimate } from "@/lib/exposureEstimate";
import { estimateFileExposure } from "@/lib/screenPreview";

type Mode = "build" | "convert";
type Panel = ZoneKey;


const PANEL_INFO: Record<Panel, { label: string; desc: string }> = {
  shadows: {
    label: "Shadows",
    desc: "The darkest parts of the frame: interiors, foliage, the underside of cover. A cool tint here gives depth without muddying skin tones.",
  },
  midtones: {
    label: "Midtones",
    desc: "Most of what you look at: walls, terrain, operators. Small changes go a long way.",
  },
  highlights: {
    label: "Highlights",
    desc: "Sky, sunlit surfaces, bright paint. Warm highlights read as daylight; cool ones read as overcast.",
  },
  global: {
    label: "Simple",
    desc: "The game's simple Customize Color screen (Preset #1–#5), which colours the whole image. Advanced mode's Shadows, Midtones and Highlights apply on top of it. The code carries the selected slot and its colour.",
  },
};

const ZONE_TABS: ZoneKey[] = ["shadows", "midtones", "highlights"];
const ADVANCED_PANELS: Panel[] = ["shadows", "midtones", "highlights"];

const flat = (z: Zone) => z.tint < 3 && Math.abs(z.sat - 50) < 1 && Math.abs(z.bri - 50) < 1;
/** True when the code carries Advanced (shadows / midtones / highlights) values. */
const usesAdvanced = (s: Settings) => !ZONE_TABS.every((k) => flat(s.zones[k]));

const r = Math.round;
const hsl = (h: number, s = 90, l = 55) => `hsl(${r(h)} ${s}% ${l}%)`;

// Image helpers

/**
 * Decode an image into a canvas whose longest side is at most `maxSide`. Capping
 * the long side, not just the width, keeps a portrait phone screenshot
 * (1080x2400) under the 2048px texture limit some phone GPUs have.
 */
function fileToCanvas(file: File, maxSide: number): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, r(img.naturalWidth * scale));
      c.height = Math.max(1, r(img.naturalHeight * scale));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that image."));
    };
    img.src = url;
  });
}

function pixels(c: HTMLCanvasElement, maxW = 320) {
  const scale = Math.min(1, maxW / c.width);
  const t = document.createElement("canvas");
  t.width = Math.max(1, r(c.width * scale));
  t.height = Math.max(1, r(c.height * scale));
  const ctx = t.getContext("2d")!;
  ctx.drawImage(c, 0, 0, t.width, t.height);
  return ctx.getImageData(0, 0, t.width, t.height).data;
}

/** The built-in scenes are compressed stills, so they get the typical exposure. */
const SAMPLE_EXPOSURE = priorEstimate();

function autoNote(e: ExposureEstimate, from: "upload" | "shot" | "sample") {
  if (from === "sample") return "typical; sample scene is compressed";
  return e.confidence === "lattice" ? "from screenshot" : "typical; screenshot is compressed";
}

function sampleCanvas() {
  const c = document.createElement("canvas");
  c.width = 960;
  c.height = 540;
  drawSample(c.getContext("2d")!, c.width, c.height);
  return c;
}

// Small UI pieces

/** One Customize Color slider: label left, integer 0–100 readout right, bar below (as in game). */
function Slider({
  label,
  value,
  min,
  max,
  track,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  track: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="flex items-baseline justify-between font-display text-sm font-bold uppercase tracking-wider">
        <span className="text-text">{label}</span>
        <output className="font-mono tabular-nums text-text" aria-label={`${label} value`}>
          {value}
        </output>
      </span>
      <input
        type="range"
        className="slider"
        min={min}
        max={max}
        step={1}
        value={value}
        aria-valuetext={String(value)}
        style={{ ["--track" as string]: track }}
        onChange={(e) => {
          const v = Number(e.target.value);
          // Writing back the value already shown would move an off-grid raw value.
          if (v !== value) onChange(v);
        }}
      />
    </label>
  );
}

/** The Advanced Range bar: one track, two handles (Shadows end, Highlights start), 0–1000, no readout. */
function RangeSlider({
  lo,
  hi,
  onChange,
}: {
  lo: number;
  hi: number;
  onChange: (patch: { shadowPos?: number; highlightPos?: number }) => void;
}) {
  const thumb =
    "pointer-events-none absolute inset-0 h-full w-full appearance-none bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-moz-range-thumb]:pointer-events-auto";
  return (
    <div className="flex flex-col gap-1" role="group" aria-label="Range">
      <span className="border-l-4 border-text pl-2 font-display text-lg font-bold uppercase tracking-wider">Range</span>
      <div className="relative h-8">
        <div
          className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2"
          style={{ background: "linear-gradient(90deg,#222,#bbb)" }}
        />
        <input
          type="range"
          className={`slider range-dual ${thumb}`}
          min={0}
          max={1000}
          step={1}
          value={Math.min(1000, Math.max(0, lo))}
          aria-label="Shadows end"
          onChange={(e) => onChange({ shadowPos: rangeRaw(Math.min(Number(e.target.value), hi)) })}
        />
        <input
          type="range"
          className={`slider range-dual ${thumb}`}
          min={0}
          max={1000}
          step={1}
          value={Math.min(1000, Math.max(0, hi))}
          aria-label="Highlights start"
          onChange={(e) => onChange({ highlightPos: rangeRaw(Math.max(Number(e.target.value), lo)) })}
        />
      </div>
      <span className="flex justify-between font-display text-sm font-bold uppercase tracking-wider text-mute">
        <span>Shadows</span>
        <span>Highlights</span>
      </span>
    </div>
  );
}

function DropZone({
  title,
  hint,
  canvas,
  onFile,
  optional,
}: {
  title: string;
  hint: string;
  canvas: HTMLCanvasElement | null;
  onFile: (f: File) => void;
  optional?: boolean;
}) {
  const [over, setOver] = useState(false);
  const url = useMemo(() => canvas?.toDataURL("image/jpeg", 0.8), [canvas]);
  return (
    <label
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f) onFile(f);
      }}
      className={`cut group relative flex aspect-video cursor-pointer flex-col justify-end overflow-hidden border bg-black/40 p-4 transition-colors ${
        over ? "border-codm" : "border-line hover:border-mute"
      }`}
    >
      {url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="absolute inset-0 h-full w-full object-cover opacity-70" />
      )}
      {url && <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />}
      <div className="relative">
        <div className="font-display text-xl font-extrabold uppercase tracking-wide">
          {title}
          {optional && (
            <span className="ml-2 align-middle text-xs font-medium text-mute">optional</span>
          )}
        </div>
        <p className="mt-1 max-w-sm text-sm text-mute">{url ? "Click or drop to replace." : hint}</p>
      </div>
      <input
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
    </label>
  );
}

// Preview

/** A second grade held beside the one being edited; the compare wipe shows it instead of the original. */
type Pin = { code: string; name: string };

function Preview({
  settings,
  pin,
  source,
  sourceExposure,
  onUpload,
  onClear,
  view,
  below,
}: {
  settings: Settings;
  pin: Pin | null;
  source: HTMLCanvasElement | null;
  /** Auto-exposure read from the uploaded file; null while it is still being read. */
  sourceExposure: ExposureEstimate | null;
  onUpload: (f: File) => void;
  onClear: () => void;
  view: React.RefObject<HTMLCanvasElement | null>;
  /** Pinned under the image with it, below xl. */
  below?: React.ReactNode;
}) {
  const { shot, clear: clearShot } = useScreenTest();
  const [sample, setSample] = useState(() => (typeof document === "undefined" ? null : sampleCanvas()));
  const [scene, setScene] = useState<SampleId>(DEFAULT_SAMPLE);
  // The drawn fallback shows until the chosen CODM still has loaded.
  useEffect(() => {
    let live = true;
    loadSample(scene)
      .then((c) => {
        if (live) setSample(c);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scene]);
  const [split, setSplit] = useState(0);
  // The game's exposure is automatic (map and scene light), not a player setting. The grade
  // runs on light before exposure, so the preview reads it from the shown screenshot.
  const auto: ExposureEstimate =
    (source ? sourceExposure : shot ? shot.exposure : null) ?? SAMPLE_EXPOSURE;
  const autoFrom = source ? "upload" : shot ? "shot" : "sample";
  // A manual brightness applies to the frame it was set on; a new frame goes back to auto.
  const frameKey = source ? source : shot ? shot.id : scene;
  const [manual, setManual] = useState<{ frame: unknown; value: number } | null>(null);
  const override = manual && manual.frame === frameKey ? manual.value : null;
  const exposure = override ?? auto.E;
  const grade = useMemo(() => ({ exposure }), [exposure]);
  // A new pin opens the wipe halfway so both grades are in view at once.
  const [pinSeen, setPinSeen] = useState<string | null>(null);
  if ((pin?.code ?? null) !== pinSeen) {
    setPinSeen(pin?.code ?? null);
    setSplit(pin ? 0.5 : 0);
  }
  const pinned = useMemo(() => (pin ? decode(pin.code) : null), [pin]);
  const wipe = useRef<{ x: number; y: number; on: boolean } | null>(null);
  // The screen test outranks the built-in scene: your own frame, graded live.
  const src = source ?? shot?.canvas ?? sample;

  // Grade on the GPU when WebGL is available; null = not tried yet.
  const gpu = useRef<GradeGpu | null>(null);
  const [gpuOk, setGpuOk] = useState<boolean | null>(null);
  useEffect(() => {
    const c = view.current;
    if (!c) return;
    const g = createGradeGpu(c);
    gpu.current = g;
    setGpuOk(!!g);
    return () => {
      g?.dispose();
      gpu.current = null;
    };
  }, [view]);
  useEffect(() => {
    if (gpuOk && src) gpu.current?.setSource(src);
  }, [gpuOk, src]);
  useEffect(() => {
    if (!gpuOk || !src) return;
    const id = requestAnimationFrame(() => gpu.current?.render(settings, split, pinned, grade));
    return () => cancelAnimationFrame(id);
  }, [gpuOk, src, settings, split, pinned, grade]);

  // CPU fallback. Original pixels, read once per image.
  const orig = useMemo(
    () =>
      gpuOk === false ? (src?.getContext("2d")?.getImageData(0, 0, src.width, src.height) ?? null) : null,
    [src, gpuOk],
  );
  // Filtered pixels, recomputed only when the image or settings change.
  const graded = useMemo(() => {
    if (!orig) return null;
    const data = new Uint8ClampedArray(orig.data);
    applyGrade(data, settings, grade);
    return data;
  }, [orig, settings, grade]);
  const left = useMemo(() => {
    if (!orig || !pinned) return null;
    const data = new Uint8ClampedArray(orig.data);
    applyGrade(data, pinned, grade);
    return data;
  }, [orig, pinned, grade]);

  // Build each frame from the two buffers so moving the compare slider never
  // leaves anything from the previous frame behind.
  useEffect(() => {
    const c = view.current;
    if (!c || !orig || !graded) return;
    const id = requestAnimationFrame(() => {
      const { width: w, height: h } = orig;
      if (c.width !== w) c.width = w;
      if (c.height !== h) c.height = h;
      const out = new ImageData(new Uint8ClampedArray(graded), w, h);
      const x = Math.min(w, r(w * split));
      const before = left ?? orig.data;
      if (x > 0) {
        for (let y = 0; y < h; y++) {
          const row = y * w * 4;
          out.data.set(before.subarray(row, row + x * 4), row);
          // divider
          for (let dx = Math.max(0, x - 2); dx < Math.min(w, x + 1); dx++) {
            const i = row + dx * 4;
            out.data[i] = 255;
            out.data[i + 1] = 234;
            out.data[i + 2] = 59;
            out.data[i + 3] = 255;
          }
        }
      }
      c.getContext("2d")!.putImageData(out, 0, 0);
    });
    return () => cancelAnimationFrame(id);
  }, [view, orig, graded, left, split]);

  return (
    // Below xl the preview is pinned as a viewfinder so the result stays in sight
    // while the sliders underneath scroll.
    <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 border-b border-line bg-ink/90 px-4 pb-2 pt-2 backdrop-blur-md sm:-mx-8 sm:px-8 xl:static xl:mx-0 xl:gap-3 xl:border-0 xl:bg-transparent xl:p-0 xl:backdrop-blur-none">
      <div
        className="cut relative mx-auto w-fit max-w-full cursor-ew-resize touch-pan-y overflow-hidden border border-line bg-black xl:w-auto"
        onPointerDown={(e) => {
          wipe.current = { x: e.clientX, y: e.clientY, on: false };
        }}
        onPointerMove={(e) => {
          const w = wipe.current;
          if (!w) return;
          // only a deliberate sideways pull starts the wipe, so vertical scrolls pass through
          if (!w.on) {
            const dx = Math.abs(e.clientX - w.x),
              dy = Math.abs(e.clientY - w.y);
            if (dx < 8 || dx < dy) return;
            w.on = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          const r = e.currentTarget.getBoundingClientRect();
          setSplit(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
        }}
        onPointerUp={() => (wipe.current = null)}
        onPointerCancel={() => (wipe.current = null)}
        onDoubleClick={() => setSplit(0)}
      >
        <canvas ref={view} className="block aspect-video h-auto max-h-[27svh] w-auto max-w-full object-contain md:max-h-[38svh] xl:max-h-none xl:w-full" />
        <div className="pointer-events-none absolute inset-x-3 top-3 flex justify-between gap-2 font-display text-xs font-bold uppercase tracking-widest">
          {split > 0 && (
            <span className="truncate bg-black/70 px-2 py-0.5 text-mute">{pin ? `Pinned · ${pin.name}` : "Original"}</span>
          )}
          <span className="ml-auto shrink-0 bg-codm px-2 py-0.5 text-black">
            {pin ? "Editing" : "Filtered"}
            {!source && shot ? " · your screen" : ""} · approx.
          </span>
        </div>
        {split === 0 && (
          <span className="pointer-events-none absolute bottom-3 left-3 bg-black/70 px-2 py-0.5 font-display text-xs font-bold uppercase tracking-widest text-mute">
            {pin ? "Drag to see the pinned grade" : "Drag to compare"}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex min-w-48 flex-1 items-center gap-3">
          <span className="font-display text-sm font-bold uppercase tracking-wider text-mute">
            Compare
          </span>
          <input
            type="range"
            className="slider"
            min={0}
            max={100}
            value={r(split * 100)}
            onChange={(e) => setSplit(Number(e.target.value) / 100)}
          />
        </label>
        <label className="cut-sm inline-flex min-h-11 cursor-pointer items-center bg-panel-2 px-3 font-display text-sm font-bold uppercase tracking-wider hover:bg-line">
          Use my screenshot
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onUpload(f);
              e.target.value = "";
            }}
          />
        </label>
        {source ? (
          <button
            onClick={onClear}
            className="min-h-11 font-display text-sm font-bold uppercase tracking-wider text-mute hover:text-text"
          >
            Sample scene
          </button>
        ) : shot ? (
          <button
            onClick={clearShot}
            className="min-h-11 font-display text-sm font-bold uppercase tracking-wider text-mute hover:text-text"
          >
            Remove screen test
          </button>
        ) : null}
      </div>
      <details className="group text-sm">
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 [&::-webkit-details-marker]:hidden">
          <span className="font-mono tabular-nums text-mute">
            {override === null
              ? `Auto-exposure: ${auto.E.toFixed(2)} (${autoNote(auto, autoFrom)})`
              : `Screenshot brightness: ${override.toFixed(2)} (adjusted; auto ${auto.E.toFixed(2)})`}
          </span>
          <span className="font-display text-sm font-bold uppercase tracking-wider text-mute group-open:text-text hover:text-text">
            Adjust
          </span>
        </summary>
        <div className="flex flex-col gap-1 pt-1">
          <label className="flex flex-wrap items-center gap-x-3">
            <span className="font-display text-sm font-bold uppercase tracking-wider text-mute">
              Screenshot brightness (preview only — not a game setting)
            </span>
            <span className="flex min-w-48 flex-1 items-center gap-3">
              <input
                type="range"
                className="slider"
                min={EXPOSURE_MIN}
                max={EXPOSURE_MAX}
                step={0.01}
                value={exposure}
                onChange={(e) => setManual({ frame: frameKey, value: Number(e.target.value) })}
                onDoubleClick={() => setManual(null)}
                aria-valuetext={exposure.toFixed(2)}
              />
              <span className="w-12 shrink-0 text-right font-mono tabular-nums text-mute">{exposure.toFixed(2)}</span>
            </span>
          </label>
          <p className="text-mute">
            The game sets exposure automatically from the map&apos;s light; this only changes how the preview reads your screenshot.
            {override !== null && (
              <>
                {" "}
                <button
                  onClick={() => setManual(null)}
                  className="min-h-11 font-display font-bold uppercase tracking-wider text-mute underline hover:text-text"
                >
                  Back to auto
                </button>
              </>
            )}
          </p>
        </div>
      </details>
      {!source && !shot && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <div role="radiogroup" aria-label="Sample scene" className="flex flex-wrap gap-1">
            {SAMPLES.map((s) => (
              <button
                key={s.id}
                role="radio"
                aria-checked={scene === s.id}
                onClick={() => setScene(s.id)}
                title={`${s.label} (${s.game})`}
                className={`min-h-11 border px-3 font-display text-sm font-bold uppercase tracking-wider transition-colors ${
                  scene === s.id ? "border-lime bg-lime/15 text-text" : "border-line bg-panel-2 text-mute hover:text-text"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-mute">CODM screenshots on the default filter, captured for this site.</p>
        </div>
      )}
      {below}
    </div>
  );
}

/**
 * Pin a grade, keep editing, and the compare wipe shows the two side by side.
 * The pair travels as one link, so two looks can be compared on someone else's
 * screen test too.
 */
function PinBar({
  code,
  pin,
  onPin,
  onSwap,
  onUnpin,
}: {
  code: string;
  pin: Pin | null;
  onPin: () => void;
  onSwap: () => void;
  onUnpin: () => void;
}) {
  const [link, setLink] = useState<"" | "ok" | "failed">("");
  const btn =
    "min-h-11 bg-panel-2 px-3 font-display text-sm font-bold uppercase tracking-wider hover:bg-line disabled:cursor-not-allowed disabled:opacity-40";
  if (!pin)
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button onClick={onPin} className={btn}>
          Pin this grade
        </button>
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="mr-2 min-w-0 truncate font-display text-sm font-bold uppercase tracking-wider">
        <span className="text-mute">Pinned · </span>
        {pin.name}
      </span>
      <button onClick={onSwap} disabled={pin.code === code} className={btn}>
        Swap
      </button>
      <button
        onClick={async () => {
          setLink((await copyText(shareUrl(code, pin.code))) ? "ok" : "failed");
          setTimeout(() => setLink(""), 1400);
        }}
        className={btn}
      >
        {link === "ok" ? "Link copied ✓" : link === "failed" ? "Blocked" : "Copy compare link"}
      </button>
      <button
        onClick={onUnpin}
        className="min-h-11 px-2 font-display text-sm font-bold uppercase tracking-wider text-mute hover:text-text"
      >
        Unpin
      </button>
      <span role="status" className="sr-only">
        {link === "ok" ? "Compare link copied" : link === "failed" ? "Your browser blocked copying." : ""}
      </span>
    </div>
  );
}

function Editor() {
  const [mode, setMode] = useState<Mode>("build");
  const view = useRef<HTMLCanvasElement>(null);
  const [advanced, setAdvanced] = useState(true);
  const [tab, setPanel] = useState<Panel>("highlights");
  // Simple mode has one screen; Advanced never shows it.
  const panel: Panel = !advanced ? "global" : tab === "global" ? "shadows" : tab;
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [sourceExposure, setSourceExposure] = useState<ExposureEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState<Pin | null>(null);

  const code = useMemo(() => encode(settings), [settings]);

  // undo/redo history, see the effect below the hash sync
  const steps = useRef({ past: [] as string[], future: [] as string[], last: DEFAULT_CODE, skip: false });

  // restore from #c=<code>[&p=<code>], keep the hash in sync so the URL is shareable
  useEffect(() => {
    const h = readHash(location.hash);
    const s = h.code && decode(h.code);
    // one-off read of the URL on load; the page is statically rendered so it can't go in initial state
    if (!s) return;
    // the shared code is the starting point, not an undoable step
    steps.current.last = encode(s);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSettings(s);
    setAdvanced(usesAdvanced(s) || s.zones.global.tint < 3);
    const p = h.pin && decode(h.pin);
    if (p) setPin({ code: encode(p), name: nameFor(encode(p)) });
    // a shared link or the QR hand-off opens on the editor, where its code and Copy are
    if (h.code !== DEFAULT_CODE || p) document.getElementById("editor")?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(() => {
    history.replaceState(null, "", hashFor(code, pin?.code));
  }, [code, pin]);

  // Undo/redo over share codes. A drag settles into one step after a short
  // pause; loading a look or a pasted code is a step too, so it can be undone.
  // `skip` marks changes made by undo/redo or the URL restore, which aren't steps.
  const [canStep, setCanStep] = useState({ undo: false, redo: false });
  const syncSteps = () =>
    setCanStep({ undo: steps.current.past.length > 0, redo: steps.current.future.length > 0 });
  useEffect(() => {
    const h = steps.current;
    if (h.skip) {
      h.skip = false;
      h.last = code;
      return;
    }
    const t = setTimeout(() => {
      if (code === h.last) return;
      h.past.push(h.last);
      if (h.past.length > 50) h.past.shift();
      h.future = [];
      h.last = code;
      syncSteps();
    }, 400);
    return () => clearTimeout(t);
  }, [code]);
  const step = useCallback(
    (dir: "undo" | "redo") => {
      const h = steps.current;
      // commit an edit still inside its settle pause, so undo returns to before it
      if (code !== h.last) {
        h.past.push(h.last);
        h.future = [];
        h.last = code;
      }
      const from = dir === "undo" ? h.past : h.future;
      const to = dir === "undo" ? h.future : h.past;
      const next = from.pop();
      const s = next && decode(next);
      if (!s) return syncSteps();
      to.push(h.last);
      h.last = next;
      h.skip = true;
      setSettings(s);
      syncSteps();
    },
    [code],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      // text fields keep their own undo; sliders have none, so they get ours
      const t = e.target as HTMLElement;
      if (t.closest("textarea, [contenteditable]")) return;
      if (t instanceof HTMLInputElement && t.type !== "range") return;
      const k = e.key.toLowerCase();
      if (k === "z") step(e.shiftKey ? "redo" : "undo");
      else if (k === "y") step("redo");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step]);

  const [hueHint, setHueHint] = useState<Partial<Record<ZoneKey, number>>>({});
  const setZone = useCallback((k: ZoneKey, patch: Partial<Zone>) => {
    setSettings((s) => ({ ...s, zones: { ...s.zones, [k]: { ...s.zones[k], ...patch } } }));
  }, []);

  const loadCode = useCallback((c: string) => {
    const found = extractCode(c);
    const s = found && decode(found);
    if (!s) return false;
    setSettings(s);
    setAdvanced(usesAdvanced(s) || s.zones.global.tint < 3);
    return true;
  }, []);

  // the docked code bar shows only while the editor is on screen and its own bar is not
  const area = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // the editor counts as on screen once it reaches the upper three quarters, not when its edge peeks in
  const areaOn = useOnScreen(area, "0px 0px -25% 0px");
  const barOn = useOnScreen(bar);

  const toEditor = () => {
    setMode("build");
    document.getElementById("editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const upload = async (f: File) => {
    try {
      const [c, e] = await Promise.all([fileToCanvas(f, 1280), estimateFileExposure(f)]);
      setSource(c);
      setSourceExposure(e);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-[1400px] flex-col px-4 pb-28 sm:px-8">
      {/* top bar */}
      <header className="flex flex-wrap items-end justify-between gap-4 pt-5 sm:pt-10">
        <div>
        <div className="flex items-center gap-3 sm:block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/codm-logo.svg"
            alt="Call of Duty: Mobile"
            width={1442}
            height={479}
            className="h-10 w-auto shrink-0 sm:mb-4 sm:h-12"
          />
          <div className="min-w-0 border-l border-line pl-3 sm:border-0 sm:pl-0">
          <motion.div
            initial={{ opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            className="flex items-center gap-2 font-display text-[11px] font-bold uppercase tracking-[0.18em] text-codm sm:text-xs sm:tracking-[0.3em]"
          >
            Unofficial fan-made tool
          </motion.div>
          <motion.h1
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.05 }}
            className="font-title text-3xl font-black uppercase leading-[0.95] tracking-wide sm:text-7xl"
          >
            Filter Lab
          </motion.h1>
          </div>
        </div>
          <p className="mt-3 max-w-xl text-sm text-mute sm:mt-2 sm:text-base">
            Colour filter share codes for Call of Duty: Mobile. Copy a ready-made look, or build
            your own.
          </p>
        </div>
      </header>

      <LooksGallery
        onEdit={(c) => {
          loadCode(c);
          toEditor();
        }}
      />

      <ScreenTestBar looks={LOOKS.length} />

      <div ref={area}>
      <div id="editor" className="mt-12 flex scroll-mt-6 flex-wrap items-end justify-between gap-2">
        <h2 className="font-title text-3xl font-black uppercase tracking-wide sm:text-4xl">Make your own</h2>
        <nav aria-label="Mode" className="flex gap-1">
          {(
            [
              ["build", "Generator"],
              ["convert", "Screenshot → Code"],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              aria-pressed={mode === m}
              className={`relative px-4 py-2 font-display text-lg font-bold uppercase tracking-wider transition-colors ${
                mode === m ? "text-text" : "text-mute hover:text-text"
              }`}
            >
              {label}
              {mode === m && (
                <motion.span
                  layoutId="tab-underline"
                  className="absolute inset-x-2 -bottom-0.5 h-[3px] bg-codm"
                />
              )}
            </button>
          ))}
        </nav>
      </div>
      <div className="mt-3 h-px bg-gradient-to-r from-codm/60 via-line to-transparent" />
      <CodeBar code={code} onLoad={loadCode} onReset={() => setSettings(defaultSettings())} barRef={bar} />

      {error && (
        <p role="alert" className="mt-4 border-l-2 border-red-500 bg-red-500/10 px-3 py-2 text-sm">
          {error}
        </p>
      )}

      <AnimatePresence mode="wait">
        {mode === "build" ? (
          <motion.section
            key="build"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="mt-6 grid gap-6 lg:grid-cols-[300px_1fr]"
          >
            {/* left list, like the mode selector */}
            <div className="flex flex-col gap-6">
              <div className="flex items-center justify-between gap-3 bg-white/[0.035] px-4 py-3">
                <span
                  className={`font-display text-lg font-extrabold uppercase tracking-wide ${
                    advanced ? "text-mute" : "text-text"
                  }`}
                >
                  Simple
                </span>
                <button
                  role="switch"
                  aria-checked={advanced}
                  aria-label="Advanced mode"
                  onClick={() => setAdvanced((v) => !v)}
                  className={`relative h-7 w-14 shrink-0 border transition-colors before:absolute before:-inset-2 before:content-[''] ${
                    advanced ? "border-codm bg-codm/25" : "border-line bg-black/50"
                  }`}
                >
                  <motion.span
                    layout
                    transition={{ type: "spring", stiffness: 600, damping: 38 }}
                    className={`absolute top-0.5 h-[22px] w-6 ${
                      advanced ? "right-0.5 bg-codm" : "left-0.5 bg-mute"
                    }`}
                  />
                </button>
                <span
                  className={`font-display text-lg font-extrabold uppercase tracking-wide ${
                    advanced ? "text-codm" : "text-mute"
                  }`}
                >
                  Advanced
                </span>
              </div>
              <div className="-mt-4 grid grid-cols-2 gap-1">
                {(["undo", "redo"] as const).map((d) => (
                  <button
                    key={d}
                    onClick={() => step(d)}
                    disabled={!canStep[d]}
                    aria-keyshortcuts={d === "undo" ? "Control+Z Meta+Z" : "Control+Shift+Z Meta+Shift+Z Control+Y"}
                    className="min-h-11 bg-panel-2 font-display text-sm font-bold uppercase tracking-wider hover:bg-line disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {d === "undo" ? "↶ Undo" : "Redo ↷"}
                  </button>
                ))}
              </div>
              <ul className="flex flex-col gap-1 max-xl:!hidden" aria-label="Adjustment groups" hidden={!advanced}>
                {ADVANCED_PANELS.map((p) => {
                  const active = p === panel;
                  const z = settings.zones[p];
                  return (
                    <li key={p}>
                      <button
                        onClick={() => setPanel(p)}
                        aria-current={active}
                        className="relative flex w-full items-center justify-between overflow-hidden px-4 py-3 text-left"
                      >
                        {active && (
                          <motion.span
                            layoutId="row-active"
                            className="row-active absolute inset-0"
                            transition={{ type: "spring", stiffness: 500, damping: 40 }}
                          />
                        )}
                        {!active && <span className="absolute inset-0 bg-white/[0.035] hover:bg-white/[0.07]" />}
                        <span
                          className={`relative font-display text-xl font-extrabold uppercase tracking-wide ${
                            active ? "text-text" : ""
                          }`}
                        >
                          {PANEL_INFO[p].label}
                        </span>
                        {z && (
                          <span
                            className="relative h-3 w-3 rotate-45 border border-black/40"
                            style={{ background: hsl(z.hue, z.tint < 3 ? 0 : 85) }}
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>

            </div>

            {/* right: preview + controls */}
            <div className="flex flex-col gap-6 xl:grid xl:grid-cols-[1fr_380px]">
              <div className="contents xl:flex xl:flex-col xl:gap-4">
                <Preview
                  settings={settings}
                  pin={pin}
                  source={source}
                  sourceExposure={sourceExposure}
                  onUpload={upload}
                  onClear={() => setSource(null)}
                  view={view}
                  below={
                    advanced && (
                      // Phones: the zone switch rides with the pinned preview, so changing
                      // zone never needs a scroll back up past the sliders.
                      <div className="grid grid-cols-3 gap-1 xl:hidden" role="group" aria-label="Adjustment groups">
                        {ADVANCED_PANELS.map((p) => (
                          <button
                            key={p}
                            onClick={() => setPanel(p)}
                            aria-pressed={p === panel}
                            className={`min-h-11 px-1 font-display text-xs font-bold uppercase tracking-wide ${
                              p === panel ? "row-active text-text" : "bg-panel-2 text-mute hover:text-text"
                            }`}
                          >
                            {PANEL_INFO[p].label}
                          </button>
                        ))}
                      </div>
                    )
                  }
                />
                <PinBar
                  code={code}
                  pin={pin}
                  onPin={() => setPin({ code, name: nameFor(code) })}
                  onSwap={() => {
                    if (!pin) return;
                    setPin({ code, name: nameFor(code) });
                    loadCode(pin.code);
                  }}
                  onUnpin={() => setPin(null)}
                />
                {advanced && (
                  <div className="isolate flex flex-col gap-2 overflow-hidden px-3">
                    <TonalScope
                      viewRef={view}
                      settings={settings}
                      onRange={(r) =>
                        setSettings((s) => ({
                          ...s,
                          ...(r.shadowPos !== undefined && { shadowPos: r.shadowPos, shadowEdge: rangeEdgeRaw(r.shadowPos) }),
                          ...(r.highlightPos !== undefined && {
                            highlightPos: r.highlightPos,
                            highlightEdge: rangeEdgeRaw(r.highlightPos),
                          }),
                        }))
                      }
                    />
                  </div>
                )}
              </div>

              <div className="cut glass flex flex-col gap-4 border p-5">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={panel}
                    initial={{ opacity: 0, x: 10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -10 }}
                    transition={{ duration: 0.15 }}
                    className="flex flex-col gap-4"
                  >
                    {(advanced ? !flat(settings.zones.global) : usesAdvanced(settings)) && (
                      <p className="flex items-start justify-between gap-3 border-l-2 border-codm bg-codm/10 px-3 py-2 text-xs">
                        <span>
                          {advanced
                            ? `This code also carries a Simple colour (Preset #${settings.preset + 1}).`
                            : "This code also carries Advanced values (shadows, midtones, highlights)."}
                        </span>
                        <button
                          onClick={() =>
                            setSettings((s) =>
                              advanced
                                ? { ...s, zones: { ...s.zones, global: { hue: 0, tint: 0, sat: 50, bri: 50 } } }
                                : { ...defaultSettings(), preset: s.preset, zones: { ...defaultSettings().zones, global: s.zones.global } },
                            )
                          }
                          className="shrink-0 font-display font-bold uppercase tracking-wider text-codm hover:text-codm-light"
                        >
                          Clear
                        </button>
                      </p>
                    )}
                    <div>
                      <h2 className="font-display text-3xl font-extrabold uppercase leading-none">
                        {PANEL_INFO[panel].label}
                      </h2>
                      <p className="mt-2 text-sm leading-relaxed text-mute">{PANEL_INFO[panel].desc}</p>
                    </div>

                    {                      (() => {
                        const k = panel;
                        const z = settings.zones[k];
                        const lb = zoneLabels(z, hueHint[k]);
                        return (
                          <div className="flex flex-col gap-3">
                            {k === "global" && (
                              <div className="grid grid-cols-5 gap-1" role="group" aria-label="Simple preset slot">
                                {[0, 1, 2, 3, 4].map((i) => (
                                  <button
                                    key={i}
                                    aria-pressed={settings.preset === i}
                                    onClick={() => setSettings((s) => ({ ...s, preset: i }))}
                                    className={`px-1 py-2 font-display text-sm font-bold ${
                                      settings.preset === i
                                        ? "bg-[#6d6a1f] text-codm-light"
                                        : "bg-panel-2 text-mute hover:text-text"
                                    }`}
                                  >
                                    Preset #{i + 1}
                                  </button>
                                ))}
                              </div>
                            )}
                            {k !== "global" && (
                              <RangeSlider
                                lo={settings.shadowPos}
                                hi={settings.highlightPos}
                                onChange={(r) =>
                                  setSettings((s) => ({
                                    ...s,
                                    ...(r.shadowPos !== undefined && { shadowPos: r.shadowPos, shadowEdge: rangeEdgeRaw(r.shadowPos) }),
                                    ...(r.highlightPos !== undefined && {
                                      highlightPos: r.highlightPos,
                                      highlightEdge: rangeEdgeRaw(r.highlightPos),
                                    }),
                                  }))
                                }
                              />
                            )}
                            <div className="grid grid-cols-4 gap-2" role="group" aria-label="Hue swatches">
                              {SWATCH_NAMES.map((name, i) => (
                                <button
                                  key={name}
                                  title={name}
                                  aria-label={name}
                                  aria-pressed={lb.swatch === i}
                                  onClick={() => {
                                    setHueHint((h) => ({ ...h, [k]: i }));
                                    setZone(k, { hue: zoneHue(i, lb.hue) });
                                  }}
                                  className={`relative aspect-[1.6] border-2 ${
                                    lb.swatch === i ? "border-white" : "border-black/50"
                                  }`}
                                  style={{ background: swatchCss(i) }}
                                >
                                  {lb.swatch === i && (
                                    <span className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-[#2fae4e] text-[11px] font-bold text-white">
                                      ✓
                                    </span>
                                  )}
                                </button>
                              ))}
                            </div>
                            <Slider
                              label="Hue"
                              value={lb.hue}
                              min={0}
                              max={100}
                              track={`linear-gradient(90deg,${swatchCss(lb.swatch)},${swatchCss((lb.swatch + 1) % 8)})`}
                              onChange={(v) => {
                                setHueHint((h) => ({ ...h, [k]: lb.swatch }));
                                setZone(k, { hue: zoneHue(lb.swatch, v) });
                              }}
                            />
                            <Slider
                              label="Tint"
                              value={lb.tint}
                              min={1}
                              max={100}
                              track="#3a3f39"
                              onChange={(v) => setZone(k, { tint: zoneTint(v) })}
                            />
                            <Slider
                              label="Saturation"
                              value={lb.sat}
                              min={0}
                              max={100}
                              track="#3a3f39"
                              onChange={(v) => setZone(k, { sat: zoneSat(v) })}
                            />
                            <Slider
                              label="Brightness"
                              value={lb.bri}
                              min={0}
                              max={100}
                              track="#3a3f39"
                              onChange={(v) => setZone(k, { bri: zoneBri(v) })}
                            />
                            <button
                              onClick={() => setZone(k, { hue: 0, tint: 0, sat: 50, bri: 50 })}
                              className="inline-flex min-h-11 items-center self-start font-display text-sm font-bold uppercase tracking-wider text-mute hover:text-text"
                            >
                              Reset {PANEL_INFO[k].label}
                            </button>
                          </div>
                        );
                      })()}
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </motion.section>
        ) : (
          <Converter
            key="convert"
            onApply={(s) => {
              setSettings(s);
              setMode("build");
            }}
            onError={setError}
          />
        )}
      </AnimatePresence>

      <MyCodesPanel code={code} onLoad={loadCode} />
      </div>

      <Notes />
      <DockBar code={code} show={areaOn && !barOn} />
      <ImportGuide
        onTweak={(c, name) => {
          // the imported grade stays pinned as the reference while it is tweaked
          if (!loadCode(c)) return;
          setPin({ code: c, name: name ?? nameFor(c) });
          toEditor();
        }}
      />
    </div>
  );
}

export default function FilterLab() {
  return (
    <ScreenTestProvider>
      <Editor />
    </ScreenTestProvider>
  );
}

// Converter

/** The screen test clears the "your screen" step: use that shot as the baseline. */
function ConverterShotHint() {
  const { shot } = useScreenTest();
  if (!shot) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-l-2 border-lime bg-lime/10 px-3 py-2 text-xs">
      Drop your screen-test frame into &ldquo;Your screen&rdquo; for a closer match.
    </p>
  );
}

function Converter({
  onApply,
  onError,
}: {
  onApply: (s: Settings) => void;
  onError: (m: string | null) => void;
}) {
  const [target, setTarget] = useState<HTMLCanvasElement | null>(null);
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);

  const result = useMemo(
    () => (target ? analyse(pixels(target), base ? pixels(base) : null) : null),
    [target, base],
  );

  const load = (set: (c: HTMLCanvasElement) => void) => async (f: File) => {
    try {
      set(await fileToCanvas(f, 960));
      onError(null);
    } catch (e) {
      onError((e as Error).message);
    }
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.2 }}
      className="mt-6 grid gap-6 lg:grid-cols-[1fr_380px]"
    >
      <div className="flex flex-col gap-4">
        <ConverterShotHint />
        <div className="grid gap-4 md:grid-cols-2">
          <DropZone
            title="Reference look"
            hint="A screenshot with the colours you want, from any game or photo."
            canvas={target}
            onFile={load(setTarget)}
          />
          <DropZone
            title="Your screen"
            hint="CODM on the default filter. A similar scene to the reference makes the match much closer."
            canvas={base}
            onFile={load(setBase)}
            optional
          />
        </div>
        <p className="text-sm text-mute">
          Images stay in your browser. Treat the result as a starting point.
        </p>
      </div>

      <div className="cut glass flex flex-col gap-4 border p-5">
        <h2 className="font-display text-3xl font-extrabold uppercase leading-none">Result</h2>
        {!result ? (
          <p className="text-sm text-mute">Add a reference screenshot to get a code.</p>
        ) : (
          <>
            {!base && (
              <p className="border-l-2 border-codm bg-codm/10 px-3 py-2 text-xs">
                No baseline screenshot, so the values are toned down. Add one for a closer match.
              </p>
            )}
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left font-display uppercase tracking-wider text-mute">
                  <th className="py-1 font-bold"></th>
                  <th className="font-bold">Hue</th>
                  <th className="font-bold">Tint</th>
                  <th className="font-bold">Sat</th>
                  <th className="font-bold">Bri</th>
                </tr>
              </thead>
              <tbody className="font-mono tabular-nums">
                {(ZONE_TABS).map((k) => {
                  const z = result.zones[k];
                  return (
                    <tr key={k} className="border-t border-line">
                      <td className="py-2 font-display font-bold uppercase tracking-wide">
                        <span
                          className="mr-2 inline-block h-2.5 w-2.5 rotate-45"
                          style={{ background: hsl(z.hue) }}
                        />
                        {PANEL_INFO[k].label}
                      </td>
                      <td>
                        {SWATCH_NAMES[hueParts(z.hue).swatch]} {r(hueParts(z.hue).pos)}
                      </td>
                      <td>{r(z.tint)}</td>
                      <td>{r(z.sat)}</td>
                      <td>{r(z.bri)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <code className="block break-all bg-black/50 p-3 font-mono text-xs text-codm">
              {encode(result)}
            </code>
            <button
              onClick={() => onApply(result)}
              className="cut bg-codm px-4 py-3 font-display text-lg font-extrabold uppercase tracking-wider text-black transition-colors hover:bg-codm-light"
            >
              Open in generator
            </button>
          </>
        )}
      </div>
    </motion.section>
  );
}

// Code bar

const isSavedIn = (list: { code: string }[], code: string) => list.some((e) => e.code === code);

function useCopy(code: string) {
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  const copy = async () => {
    setCopied((await copyCode(code, lookName(code))) ? "ok" : "failed");
    setTimeout(() => setCopied(""), 1400);
  };
  return { copied, copy };
}

function CopyButton({ code, wide }: { code: string; wide?: boolean }) {
  const { copied, copy } = useCopy(code);
  return (
    <>
      <button
        onClick={copy}
        className={`cut-sm relative shrink-0 px-4 py-2 font-display text-lg font-extrabold uppercase tracking-wider text-black ${
          copied === "ok" ? "bg-lime" : "bg-codm hover:bg-codm-light"
        } ${wide ? "min-w-32" : "min-w-28"}`}
      >
        {copied === "ok" ? "Copied ✓" : copied === "failed" ? "Blocked" : "Copy"}
      </button>
      <span role="status" className="sr-only">
        {copied === "ok" ? "Code copied" : copied === "failed" ? "Your browser blocked copying. Select the code and copy it." : ""}
      </span>
    </>
  );
}

/** The share code, Copy, Save and the paste field, at the top of the editor. */
function CodeBar({
  code,
  onLoad,
  onReset,
  barRef,
}: {
  code: string;
  onLoad: (c: string) => boolean;
  onReset: () => void;
  barRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [input, setInput] = useState("");
  const [bad, setBad] = useState(false);
  const { saved } = useMyCodes();
  const isSaved = isSavedIn(saved, code);

  return (
    <div ref={barRef} className="mt-4 border border-line bg-panel/90">
      <div className="flex flex-col gap-3 px-3 py-3 sm:px-4 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
          <span className="hidden font-display text-xs font-bold uppercase tracking-[0.2em] text-mute sm:block">
            Share code
          </span>
          {/* not a live region: it would read all 22 numbers on every slider step */}
          <output
            className="min-w-0 flex-1 truncate bg-black/50 px-3 py-2 font-mono text-sm text-codm"
            title={code}
          >
            {code}
          </output>
          <CopyButton code={code} />
          <button
            onClick={() => (isSaved ? removeCode("saved", code) : saveCode(code, nameFor(code)))}
            aria-pressed={isSaved}
            className={`min-h-11 shrink-0 px-3 font-display font-bold uppercase tracking-wider ${
              isSaved ? "bg-lime/15 text-lime hover:bg-lime/25" : "bg-panel-2 hover:bg-line"
            }`}
          >
            {isSaved ? "Saved ✓" : "Save"}
          </button>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const ok = onLoad(input);
            setBad(!ok);
            if (ok) setInput("");
          }}
        >
          <input
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setBad(false);
            }}
            placeholder="Paste a code to edit it"
            aria-label="Paste a share code"
            aria-invalid={bad}
            aria-describedby={bad ? "paste-error" : undefined}
            className={`min-h-11 w-full min-w-0 border bg-black/50 px-3 font-mono text-sm lg:w-64 ${
              bad ? "border-red-500" : "border-line"
            }`}
          />
          <button
            type="submit"
            className="min-h-11 bg-panel-2 px-3 font-display font-bold uppercase tracking-wider hover:bg-line"
          >
            Load
          </button>
          <button
            type="button"
            onClick={onReset}
            className="min-h-11 px-2 font-display font-bold uppercase tracking-wider text-mute hover:text-text"
          >
            Reset
          </button>
        </form>
      </div>
      {bad && (
        <p id="paste-error" className="px-3 pb-2 text-xs text-red-400 sm:px-4">
          That doesn&apos;t look like a filter code. It should be 22 numbers joined by underscores.
        </p>
      )}
    </div>
  );
}

/**
 * Code and Copy, docked to the bottom edge only while the editor is on screen
 * and its own code bar is not, so the first screen of the page stays clear on
 * a phone and Copy is still one tap away while the sliders scroll.
 */
function DockBar({ code, show }: { code: string; show: boolean }) {
  return (
    <div
      inert={!show}
      className={`fixed inset-x-0 bottom-0 z-20 border-t border-line bg-ink/90 backdrop-blur-md transition-transform duration-300 ease-out motion-reduce:transition-none ${
        show ? "translate-y-0" : "translate-y-full"
      }`}
    >
      <div className="mx-auto flex max-w-[1400px] items-center gap-3 px-4 pb-[max(0.625rem,env(safe-area-inset-bottom))] pt-2.5 sm:px-8">
        <code className="min-w-0 flex-1 truncate bg-black/50 px-3 py-2 font-mono text-xs text-codm sm:text-sm" title={code}>
          {code}
        </code>
        <CopyButton code={code} />
      </div>
    </div>
  );
}

/** True while `el` overlaps the viewport, shrunk by `margin` (an IntersectionObserver rootMargin). */
function useOnScreen(el: React.RefObject<HTMLElement | null>, margin = "0px") {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const t = el.current;
    if (!t) return;
    const io = new IntersectionObserver(([e]) => setOn(e.isIntersecting), { rootMargin: margin });
    io.observe(t);
    return () => io.disconnect();
  }, [el, margin]);
  return on;
}

// Notes + disclaimer

function Notes() {
  return (
    <footer className="mt-16 grid gap-8 border-t border-line pt-8 text-sm text-mute md:grid-cols-3">
      <div>
        <h2 className="mb-2 font-display text-base font-bold uppercase tracking-wider text-text">
          How to use a code
        </h2>
        <p>
          In CODM go to Settings → Audio and Graphics, pick a mode tab (MP, BR, DMZ: Recon…), then
          under its Graphic Style tap Import → Go, choose a Custom slot, paste the code into
          &ldquo;Enter the Share code&rdquo; and tap Apply. Share copies your current code; Customize
          Color (where the mode has it) fine-tunes it.
        </p>
      </div>
      <div>
        <h2 className="mb-2 font-display text-base font-bold uppercase tracking-wider text-text">
          Experimental
        </h2>
        <p>
          The code format was worked out from shared codes, not from any official spec. The preview
          is an approximation of the in-game filter, so check the result in game.
        </p>
      </div>
      <div>
        <h2 className="mb-2 font-display text-base font-bold uppercase tracking-wider text-text">
          Disclaimer
        </h2>
        <p>
          A fan-made project. Not affiliated with, endorsed by or connected to Activision, TiMi
          Studio Group or Tencent. Call of Duty and Call of Duty: Mobile are trademarks of their
          respective owners.
        </p>
      </div>
    </footer>
  );
}
