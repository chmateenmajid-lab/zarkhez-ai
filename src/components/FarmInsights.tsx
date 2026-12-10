import {
  AlertTriangle, CheckCircle2, CloudSun, Droplets, LoaderCircle, MapPin,
} from "lucide-react";
import type { MandiRate } from "../utils/mandiRates";

export type WeatherSnapshot = {
  location: string;
  temperature_c: number;
  humidity_percent: number;
  wind_speed_kmh: number;
  precipitation_mm: number;
  weather_code: number;
  condition: string;
  observed_at: string;
  is_fallback: boolean;
  spray_status: string;
  irrigation_status: string;
};

export type WeatherStatus = "loading" | "ready" | "unavailable";

type Props = {
  district: string;
  crop: string;
  rates: MandiRate[];
  weather: WeatherSnapshot | null;
  weatherStatus: WeatherStatus;
};

export function getWeatherAlerts(weather: Pick<WeatherSnapshot, "precipitation_mm" | "weather_code" | "wind_speed_kmh" | "temperature_c" | "humidity_percent">) {
  const raining = weather.precipitation_mm > 0 || weather.weather_code >= 51;
  const spray = raining
    ? { title: "Do Not Spray (Rain)", advice: "Rain can wash pesticides and herbicides off crops.", tone: "rose" }
    : weather.wind_speed_kmh > 15
      ? { title: "Avoid Spray (High Wind)", advice: "Wind can carry spray away from the target and cause drift.", tone: "rose" }
      : { title: "Safe to Spray", advice: "Choose a calm morning or evening and follow the product label.", tone: "green" };
  const irrigation = raining
    ? { title: "Delay Irrigation", advice: "Rain is already adding moisture; avoid waterlogging.", tone: "rose" }
    : weather.temperature_c >= 32 && weather.humidity_percent <= 40
      ? { title: "High Evapotranspiration", advice: "Water in the early morning or evening to reduce losses.", tone: "amber" }
      : weather.temperature_c <= 15
        ? { title: "Light / Cautious Watering", advice: "Cool conditions mean lower evaporation; check soil moisture first.", tone: "amber" }
        : { title: "Normal Schedule", advice: "Continue your usual schedule and check soil moisture.", tone: "green" };
  return { spray, irrigation };
}

export default function FarmInsights({ district, crop, rates, weather, weatherStatus }: Props) {
  return (
    <section aria-label="Farm insights" className="rounded-2xl border border-emerald-950/10 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-bold uppercase tracking-[.12em] text-emerald-900">Farm insights</h2>
        <span className="flex items-center gap-1 text-[10px] font-medium text-slate-600"><MapPin size={11} />{district} market</span>
      </div>
      {weatherStatus === "loading" && (
        <div className="flex items-center gap-2 rounded-xl bg-stone-50/90 p-3 text-xs text-slate-600">
          <LoaderCircle size={14} className="animate-spin text-leaf" /> Preparing weather advisories…
        </div>
      )}
      {weatherStatus === "unavailable" && (
        <div role="status" className="flex items-center gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
          <CloudSun size={15} /> Live weather alerts are unavailable.
        </div>
      )}
      {weatherStatus === "ready" && weather && (() => {
        const { spray, irrigation } = getWeatherAlerts(weather);
        const toneClasses: Record<string, string> = {
          rose: "border-rose-200 bg-rose-50 text-rose-950",
          amber: "border-amber-200 bg-amber-50 text-amber-950",
          green: "border-emerald-200 bg-emerald-50 text-emerald-900",
        };
        return (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
            <div className={`rounded-xl border p-3 ${toneClasses[spray.tone]}`}>
              <div className="flex items-center gap-2 text-xs font-bold">
                {spray.tone === "green" ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                <span>Spray window</span>
              </div>
              <div className="mt-1 text-sm font-extrabold">{spray.title}</div>
              <p className="mt-1 text-[11px] leading-4 opacity-90">{spray.advice}</p>
            </div>
            <div className={`rounded-xl border p-3 ${toneClasses[irrigation.tone]}`}>
              <div className="flex items-center gap-2 text-xs font-bold">
                <Droplets size={15} /><span>Irrigation</span>
              </div>
              <div className="mt-1 text-sm font-extrabold">{irrigation.title}</div>
              <p className="mt-1 text-[11px] leading-4 opacity-90">{irrigation.advice}</p>
            </div>
          </div>
        );
      })()}

      <div className="mt-4 border-t border-[#edf1ea] pt-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold text-slate-700">Daily mandi estimates</h3>
          <span className="text-[10px] text-slate-600">PKR / 40 kg</span>
        </div>
        <div className="space-y-1">
          {rates.map((item) => {
            const trendSymbol = item.change_pct > 0 ? "▲" : item.change_pct < 0 ? "▼" : "—";
            const trendClass = item.change_pct > 0 ? "text-emerald-700" : item.change_pct < 0 ? "text-rose-700" : "text-slate-600";
            const trendChange = item.change_pct === 0 ? "" : ` ${item.change_pct > 0 ? "+" : ""}${item.change_pct.toFixed(1)}%`;
            const cropName = item.crop === "Rice" ? "Basmati / Rice" : item.crop;
            return (
              <div key={item.crop} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${crop === item.crop ? "border border-amber-200 bg-amber-50/80" : "even:bg-stone-50/70"}`}>
                <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-slate-800">{cropName} <span lang="ur" dir="rtl" className="font-nastaliq font-normal text-slate-600">({item.urdu_name})</span></span>
                <span className="text-[11px] font-bold tabular-nums text-slate-700">{item.rate_per_40kg_pkr.toLocaleString("en-PK")}</span>
                <span aria-label={item.change_pct > 0 ? `Up ${item.change_pct.toFixed(1)}%` : item.change_pct < 0 ? `Down ${Math.abs(item.change_pct).toFixed(1)}%` : "Stable"} className={`shrink-0 whitespace-nowrap text-[9px] font-extrabold ${trendClass}`}>{trendSymbol}{trendChange}</span>
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-[10px] leading-4 text-slate-600">
          Indicative daily estimates only, region-adjusted and not verified live market quotes.
        </p>
      </div>
    </section>
  );
}
