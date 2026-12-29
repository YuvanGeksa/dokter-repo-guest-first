"use client";

import { useEffect, useSyncExternalStore } from "react";
import { getGlass, serverGlass, subscribeGlass, type Tier } from "@/lib/glass-preferences";

const NS = "http://www.w3.org/2000/svg";
let seq = 0;

// Displacement map: red bends x, green bends y. The blurred neutral centre leaves only the rim bent.
function lensMap(w: number, h: number, rim: number) {
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="${NS}" width="${w}" height="${h}"><linearGradient id="x"><stop stop-color="#f00"/><stop offset="1" stop-color="#000"/></linearGradient><linearGradient id="y" x2="0" y2="1"><stop stop-color="#0f0"/><stop offset="1" stop-color="#000"/></linearGradient><rect width="100%" height="100%" fill="url(#x)"/><rect width="100%" height="100%" fill="url(#y)" style="mix-blend-mode:screen"/><rect x="${rim}" y="${rim}" width="${w - rim * 2}" height="${h - rim * 2}" rx="12" fill="#808000" style="filter:blur(7px)"/></svg>`)}`;
}

const bend = (scale: number, out: string) => `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
const only = (from: string, row: number, out: string) => `<feColorMatrix in="${from}" values="${[0, 1, 2].map((i) => [0, 1, 2, 3, 4].map((j) => Number(i === row && j === row)).join(" ")).join(" ")} 0 0 0 1 0" result="${out}"/>`;

export const useGlass = () => useSyncExternalStore(subscribeGlass, getGlass, serverGlass);

/** Only Chromium renders SVG filters in backdrop-filter, and CSS.supports cannot tell. */
export const canRefract = () => "userAgentData" in navigator;

/** The one lens renderer, shared by the app chrome and the settings preview. */
export function attachLens(surfaces: HTMLElement[], tier: Tier, intensity: number) {
  if (tier === "low" || intensity === 0 || !canRefract()) return () => {};
  const svg = document.body.appendChild(document.createElementNS(NS, "svg"));
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0";
  const filters = surfaces.map(() => svg.appendChild(document.createElementNS(NS, "filter")));
  const high = tier === "high";
  const scale = Math.round(intensity * 0.4);

  const observer = new ResizeObserver((entries) => entries.forEach(({ target }) => {
    const el = target as HTMLElement;
    const i = surfaces.indexOf(el);
    const w = el.offsetWidth, h = el.offsetHeight;
    if (!w || !h) return;
    const id = `lens-${++seq}`;
    Object.entries({ id, x: 0, y: 0, width: w, height: h, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" })
      .forEach(([key, value]) => filters[i].setAttribute(key, String(value)));
    // Colour separation costs three passes, so it is limited to High on small surfaces.
    filters[i].innerHTML = `<feImage href="${lensMap(w, h, high ? 18 : 14)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` + (high && w * h < 40000
      ? bend(scale, "a") + bend(scale * 0.86, "b") + bend(scale * 0.72, "c") + only("a", 0, "r") + only("b", 1, "g") + only("c", 2, "bl") + `<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="bl" mode="screen"/>`
      : bend(scale, "a"));
    el.dataset.lens = "";
    el.style.backdropFilter = `url(#${id}) blur(${high ? 3 : 6}px) saturate(${high ? 190 : 170}%)`;
  }));
  surfaces.forEach((el) => observer.observe(el));

  return () => {
    observer.disconnect();
    svg.remove();
    surfaces.forEach((el) => { el.style.backdropFilter = ""; delete el.dataset.lens; });
  };
}

export function GlassRefraction() {
  const { tier, intensity } = useGlass();
  useEffect(() => {
    const now = getGlass(); // not the hydration snapshot
    document.documentElement.dataset.glass = now.tier;
    return attachLens([...document.querySelectorAll<HTMLElement>(".topbar,.mobile-tabbar")], now.tier, now.intensity);
  }, [tier, intensity]);
  return null;
}
