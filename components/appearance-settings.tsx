"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { attachLens, canRefract, useGlass } from "@/components/glass-refraction";
import { getGlass, QUALITIES, setGlass, subscribeGlass } from "@/lib/glass-preferences";

const NOTES = { auto: "Matches your device", low: "No distortion, lightest", balanced: "Blur and one lens layer", high: "Clearer, with colour edges" };
const label = (v: string) => v[0].toUpperCase() + v.slice(1);

export function AppearanceSettings() {
  const { quality, tier, intensity, custom, override } = useGlass();
  const refracts = useSyncExternalStore(subscribeGlass, canRefract, () => true);
  const lens = useRef<HTMLDivElement>(null);
  const off = tier === "low" || !refracts;

  useEffect(() => {
    const now = getGlass();
    return attachLens([lens.current!], now.tier, now.intensity);
  }, [tier, intensity]);

  return (
    <section aria-labelledby="appearance" className="glass-panel space-y-4 rounded-[26px] p-5 sm:p-6">
      <div><h2 id="appearance" className="text-sm font-semibold">Appearance</h2><p className="mt-1 text-xs leading-5 muted">Customize the visual quality and optical behavior of your workspace.</p></div>

      <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <legend className="sr-only">Liquid Glass quality</legend>
        {QUALITIES.map((q) => (
          <label key={q} className={`cursor-pointer rounded-2xl border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-white ${quality === q ? "border-white/50 bg-white/10" : "border-white/10 hover:bg-white/5"}`}>
            <input type="radio" name="glass-quality" className="sr-only" checked={quality === q} onChange={() => setGlass({ quality: q })} />
            <span className="block text-sm font-semibold">{label(q)}</span>
            <span className="mt-1 block text-xs muted">{NOTES[q]}</span>
          </label>
        ))}
      </fieldset>

      <div className="glass-stage" aria-hidden="true">
        <i className="left-[8%] top-6 size-24 rounded-full bg-sky-400" />
        <i className="bottom-4 right-[10%] h-20 w-28 rotate-12 rounded-2xl bg-emerald-400" />
        <i className="right-[24%] top-4 size-14 rounded-xl bg-amber-300" />
        <i className="bottom-9 left-[16%] h-3 w-3/5 rounded-full bg-white/80" />
        <div ref={lens} className="glass"><span className="text-sm font-semibold">Liquid Glass</span></div>
      </div>
      <p className="text-xs muted" role="status">Active quality: {label(quality)}{quality === "auto" && `, rendering ${label(tier)}`}{override && ". Set by the page address and not saved."}</p>

      <div>
        <label htmlFor="lens-intensity" className="flex justify-between text-xs font-medium"><span>Lens intensity</span><span className="tabular-nums">{off ? "Off" : intensity}</span></label>
        <input id="lens-intensity" type="range" min={0} max={100} value={intensity} disabled={off} aria-describedby="lens-note" onChange={(e) => setGlass({ intensity: Number(e.target.value) })} className="mt-2 w-full accent-white disabled:opacity-40" />
        <p id="lens-note" className="text-xs muted">{!refracts ? "This browser cannot bend the backdrop, so you see blur and highlights only." : tier === "low" ? "Refraction is unavailable in Low quality." : "How strongly the glass edges bend what is behind them."}</p>
        {custom && !off && <button type="button" className="secondary-button mt-2 min-h-9 px-3 text-xs" onClick={() => setGlass({ intensity: null })}>Use default intensity</button>}
      </div>
    </section>
  );
}
