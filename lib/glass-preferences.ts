export const QUALITIES = ["auto", "low", "balanced", "high"] as const;
export type Quality = (typeof QUALITIES)[number];
export type Tier = Exclude<Quality, "auto">;
export type GlassState = { quality: Quality; tier: Tier; intensity: number; custom: boolean; override: boolean };

const KEY = "glass", LEVEL = "glass-intensity";
const DEFAULTS: Record<Tier, number> = { low: 0, balanced: 50, high: 70 };
const SERVER: GlassState = { quality: "auto", tier: "balanced", intensity: 50, custom: false, override: false };
const isQuality = (v: string | null | undefined): v is Quality => QUALITIES.includes(v as Quality);

/** Precedence: URL override, then saved preference, then device detection. */
export function resolveGlass(url: string | null, saved: string | null, level: string | null, detected: Tier): GlassState {
  const override = isQuality(url);
  const quality = isQuality(url) ? url : isQuality(saved) ? saved : "auto";
  const tier = quality === "auto" ? detected : quality;
  const n = level ? Number(level) : NaN;
  const custom = n >= 0 && n <= 100;
  return { quality, tier, intensity: custom ? n : DEFAULTS[tier], custom, override };
}

/** Runs before first paint, so the saved quality never flashes. Owns device detection. */
export const GLASS_BOOT = `(function(){var n=navigator,m=n.deviceMemory||4,c=n.hardwareConcurrency||4,d=document.documentElement,s,a;
a=matchMedia("(prefers-reduced-transparency: reduce)").matches||(n.connection&&n.connection.saveData)||m<=2||c<=4?"low":m>=8&&c>=8?"high":"balanced";
try{localStorage.getItem("sidebar")==="rail"&&(d.dataset.rail="")}catch(e){}
var q=new URLSearchParams(location.search).get("glass");try{s=localStorage.getItem("${KEY}")}catch(e){}
var p=/^(auto|low|balanced|high)$/.test(q)?q:s;d.dataset.glassAuto=a;d.dataset.glass=/^(low|balanced|high)$/.test(p)?p:a})()`;

let url: string | null | undefined; // held in memory only, never saved
let cache = SERVER;
const fallback: Record<string, string | null> = {}; // used when storage is blocked
const listeners = new Set<() => void>();

function read(key: string) {
  if (key in fallback) return fallback[key];
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
    delete fallback[key];
  } catch { fallback[key] = value; }
}

export function getGlass() {
  if (url === undefined) url = new URLSearchParams(location.search).get("glass");
  const next = resolveGlass(url, read(KEY), read(LEVEL), (document.documentElement.dataset.glassAuto ?? "balanced") as Tier);
  if (JSON.stringify(next) !== JSON.stringify(cache)) cache = next;
  return cache;
}
export const serverGlass = () => SERVER;

export function setGlass({ quality, intensity }: { quality?: Quality; intensity?: number | null }) {
  if (quality) { url = null; write(KEY, quality); } // an explicit choice ends the test override
  if (intensity !== undefined) write(LEVEL, intensity === null ? null : String(intensity));
  listeners.forEach((notify) => notify());
}

export function subscribeGlass(notify: () => void) {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => { listeners.delete(notify); window.removeEventListener("storage", notify); };
}
