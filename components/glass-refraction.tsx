"use client";

import { useEffect } from "react";

type Tier = "high" | "balanced" | "low";
const NS = "http://www.w3.org/2000/svg";

/** Quality level. Override with ?glass=high|balanced|low, or ?glass=auto to reset. */
function pickTier(): Tier {
  try {
    const query = new URLSearchParams(location.search).get("glass");
    if (query === "auto") localStorage.removeItem("glass");
    else if (query) localStorage.setItem("glass", query);
    const forced = localStorage.getItem("glass");
    if (forced === "high" || forced === "balanced" || forced === "low") return forced;
  } catch { /* storage blocked: use detection */ }
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  const memory = nav.deviceMemory ?? 4;
  const cores = nav.hardwareConcurrency ?? 4;
  if (matchMedia("(prefers-reduced-transparency: reduce)").matches || nav.connection?.saveData || memory <= 2 || cores <= 4) return "low";
  return memory >= 8 && cores >= 8 ? "high" : "balanced";
}

// Displacement map: red bends x, green bends y. The blurred neutral centre leaves only the rim bent.
function lensMap(w: number, h: number) {
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="${NS}" width="${w}" height="${h}"><linearGradient id="x"><stop stop-color="#f00"/><stop offset="1" stop-color="#000"/></linearGradient><linearGradient id="y" x2="0" y2="1"><stop stop-color="#0f0"/><stop offset="1" stop-color="#000"/></linearGradient><rect width="100%" height="100%" fill="url(#x)"/><rect width="100%" height="100%" fill="url(#y)" style="mix-blend-mode:screen"/><rect x="14" y="14" width="${w - 28}" height="${h - 28}" rx="12" fill="#808000" style="filter:blur(7px)"/></svg>`)}`;
}

const bend = (scale: number, out: string) => `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
const only = (from: string, row: number, out: string) => `<feColorMatrix in="${from}" values="${[0, 1, 2].map((i) => [0, 1, 2, 3, 4].map((j) => Number(i === row && j === row)).join(" ")).join(" ")} 0 0 0 1 0" result="${out}"/>`;

export function GlassRefraction() {
  useEffect(() => {
    const tier = pickTier();
    document.documentElement.dataset.glass = tier;
    // Only Chromium renders SVG filters in backdrop-filter, and CSS.supports cannot tell.
    if (tier === "low" || !("userAgentData" in navigator)) return;

    const svg = document.body.appendChild(document.createElementNS(NS, "svg"));
    svg.setAttribute("aria-hidden", "true");
    svg.style.cssText = "position:absolute;width:0;height:0";
    const surfaces = [...document.querySelectorAll<HTMLElement>(".topbar,.mobile-tabbar")];
    const filters = surfaces.map(() => svg.appendChild(document.createElementNS(NS, "filter")));

    const observer = new ResizeObserver((entries) => entries.forEach(({ target }) => {
      const el = target as HTMLElement;
      const i = surfaces.indexOf(el);
      const w = el.offsetWidth, h = el.offsetHeight;
      if (!w || !h) return;
      const id = `lens-${i}-${w}-${h}`;
      Object.entries({ id, x: 0, y: 0, width: w, height: h, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" })
        .forEach(([key, value]) => filters[i].setAttribute(key, String(value)));
      filters[i].innerHTML = `<feImage href="${lensMap(w, h)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` + (tier === "high" && w * h < 40000
        ? bend(28, "a") + bend(24, "b") + bend(20, "c") + only("a", 0, "r") + only("b", 1, "g") + only("c", 2, "bl") + `<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="bl" mode="screen"/>`
        : bend(20, "a"));
      el.dataset.lens = "";
      el.style.backdropFilter = `url(#${id}) blur(${tier === "high" ? 4 : 6}px) saturate(170%)`;
    }));
    surfaces.forEach((el) => observer.observe(el));

    return () => {
      observer.disconnect();
      svg.remove();
      surfaces.forEach((el) => { el.style.backdropFilter = ""; delete el.dataset.lens; });
    };
  }, []);
  return null;
}
