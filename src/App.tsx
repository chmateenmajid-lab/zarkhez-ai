import { FormEvent, useEffect, useRef, useState } from "react";
import {
  Activity, ArrowUpRight, BadgeCheck, Camera, Check, ChevronDown, CircleHelp,
  Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Clock3,
  Droplets, Leaf, LoaderCircle, MapPin, Menu, Mic, MicOff, Plus, Send, ShieldCheck,
  Sprout, Sun, Tractor, Wheat, Wind, X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import AssistantMessage from "./components/AssistantMessage";
import FarmInsights, { getWeatherAlerts } from "./components/FarmInsights";
import type { WeatherSnapshot, WeatherStatus } from "./components/FarmInsights";
import { PAKISTAN_LOCATIONS } from "./data/pakistanLocations";
import { getMandiRates } from "./utils/mandiRates";
import { containsUrduScript } from "./utils/urduText";

const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");
const provinces = Object.keys(PAKISTAN_LOCATIONS);
const crops = [
  { value: "Wheat", local: "گندم" }, { value: "Cotton", local: "کپاس" },
  { value: "Rice", local: "چاول" }, { value: "Maize", local: "مکئی" },
  { value: "Sugarcane", local: "گنا" }, { value: "Mango", local: "آم" },
  { value: "Vegetables", local: "سبزیاں" },
];
const prompts = [
  "Aaj mandi mein gandum ka rate kya hai?",
  "Is it safe to spray today if hawa tez ho?",
  "میری فصل کے لیے کھاد کا مشورہ دیں",
  "My crop has yellow spots—what should I check?",
];
const provinceCapitals: Record<string, string> = {
  Punjab: "Lahore",
  Sindh: "Karachi",
  "Khyber Pakhtunkhwa": "Peshawar",
  Balochistan: "Quetta",
};

type GeocodingResult = {
  name: string;
  latitude: number;
  longitude: number;
  country_code: string;
  admin1?: string;
};
type GeocodingResponse = { results?: GeocodingResult[] };
type ForecastResponse = {
  current?: {
    temperature_2m: number;
    relative_humidity_2m: number;
    wind_speed_10m: number;
    precipitation: number;
    weather_code: number;
    time: string;
  };
};

type TreatmentItem = {
  name: string;
  per_acre_dose: string;
  timing_or_note: string;
};
type Diagnosis = {
  issue_title: string;
  issue_urdu_or_local_hint: string;
  confidence: "High" | "Medium" | "Low";
  needs_clarification: boolean;
  clarifying_questions: string[];
  symptoms_observed: string[];
  immediate_actions: string[];
  treatment_and_dosage: TreatmentItem[];
  safety_warning: string;
  summary: string;
};
type PlannerResponse = {
  snapshot_bullets: string[];
  action_steps: Array<{ stage: string; action: string }>;
  schedule_and_cost_rows: Array<{ item: string; timing_or_qty: string; est_cost_pkr: string }>;
  caution_note: string;
};
type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  diagnosis?: Diagnosis;
  imageUrl?: string;
  diagnosisImage?: File;
  diagnosisWeather?: WeatherSnapshot | null;
  diagnosisLanguage?: "en" | "ur";
};
type SpeechRecognitionResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

function weatherDetails(code: number): { condition: string; Icon: LucideIcon } {
  if (code === 0) return { condition: "Clear sky", Icon: Sun };
  if (code <= 3) return { condition: "Partly cloudy", Icon: CloudSun };
  if (code === 45 || code === 48) return { condition: "Fog", Icon: CloudFog };
  if (code >= 51 && code <= 57) return { condition: "Drizzle", Icon: CloudDrizzle };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { condition: "Rain", Icon: CloudRain };
  if (code >= 71 && code <= 77) return { condition: "Snow", Icon: CloudSnow };
  if (code >= 95) return { condition: "Thunderstorm", Icon: CloudLightning };
  return { condition: "Current conditions", Icon: Cloud };
}

function normalizePlace(value: string) {
  return value.trim().toLocaleLowerCase();
}

async function findPakistaniLocation(name: string, province: string, signal: AbortSignal) {
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", name);
  url.searchParams.set("country", "PK");
  url.searchParams.set("countryCode", "PK");
  url.searchParams.set("count", "1");
  url.searchParams.set("language", "en");
  url.searchParams.set("format", "json");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Geocoding request failed");
  const results = ((await response.json()) as GeocodingResponse).results ?? [];
  const pakistaniResults = results.filter((result) => result.country_code?.toUpperCase() === "PK");
  const exactMatches = pakistaniResults.filter((result) => normalizePlace(result.name) === normalizePlace(name));
  return exactMatches.find((result) => normalizePlace(result.admin1 ?? "") === normalizePlace(province))
    ?? exactMatches[0]
    ?? null;
}

const makeMessage = (role: Message["role"], text: string, extra: Partial<Message> = {}): Message => ({
  id: `${Date.now()}-${Math.random()}`,
  role,
  text,
  ...extra,
});

async function getError(response: Response) {
  try {
    const body = await response.json();
    return typeof body.detail === "string" ? body.detail : "Something went wrong. Please try again.";
  } catch {
    return "Could not connect to Zarkhez AI. Check that the backend is running on port 8001.";
  }
}

function App() {
  const [province, setProvince] = useState("Punjab");
  const [district, setDistrict] = useState("Lahore");
  const [crop, setCrop] = useState("Wheat");
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceLanguage, setVoiceLanguage] = useState<"en-US" | "ur-PK">("ur-PK");
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [speechErrorMessageId, setSpeechErrorMessageId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [doctorImage, setDoctorImage] = useState<File | null>(null);
  const [doctorNote, setDoctorNote] = useState("");
  const [doctorLanguage, setDoctorLanguage] = useState<"en" | "ur">("en");
  const [doctorError, setDoctorError] = useState("");
  const [followUpImage, setFollowUpImage] = useState<File | null>(null);
  const [followUpLanguage, setFollowUpLanguage] = useState<"en" | "ur">("en");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [acres, setAcres] = useState("5");
  const [water, setWater] = useState("Canal");
  const [outputLanguage, setOutputLanguage] = useState<"en" | "ur">("en");
  const [planLanguage, setPlanLanguage] = useState<"en" | "ur">("en");
  const [plan, setPlan] = useState<PlannerResponse | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [plannerError, setPlannerError] = useState("");
  const [health, setHealth] = useState<"checking" | "online" | "offline">("checking");
  const [pakistanTime, setPakistanTime] = useState("");
  const [weatherStatus, setWeatherStatus] = useState<WeatherStatus>("loading");
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechSupported = typeof window !== "undefined"
    && "speechSynthesis" in window
    && typeof SpeechSynthesisUtterance !== "undefined";

  useEffect(() => {
    fetch(`${API_BASE}/health`).then((r) => {
      if (!r.ok) throw new Error();
      setHealth("online");
    }).catch(() => setHealth("offline"));
  }, []);

  useEffect(() => () => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  useEffect(() => {
    const updateClock = () => {
      setPakistanTime(new Intl.DateTimeFormat("en-PK", {
        timeZone: "Asia/Karachi",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
      }).format(new Date()));
    };
    updateClock();
    const interval = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let hasLoadedWeather = false;
    setWeatherStatus("loading");
    setWeather(null);

    const loadWeather = async () => {
      try {
        let location = await findPakistaniLocation(district, province, controller.signal);
        let isFallback = false;
        if (!location) {
          isFallback = true;
          location = await findPakistaniLocation(province, province, controller.signal);
        }
        if (!location) {
          location = await findPakistaniLocation(provinceCapitals[province], province, controller.signal);
        }
        if (!location) throw new Error("No matching Pakistani location was found.");

        const forecastUrl = new URL("https://api.open-meteo.com/v1/forecast");
        forecastUrl.searchParams.set("latitude", String(location.latitude));
        forecastUrl.searchParams.set("longitude", String(location.longitude));
        forecastUrl.searchParams.set("current", "temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation,weather_code");
        forecastUrl.searchParams.set("wind_speed_unit", "kmh");
        forecastUrl.searchParams.set("timezone", "Asia/Karachi");
        const forecastResponse = await fetch(forecastUrl, { signal: controller.signal });
        if (!forecastResponse.ok) throw new Error("Weather request failed.");
        const forecast = (await forecastResponse.json()) as ForecastResponse;
        const current = forecast.current;
        if (!current || !Number.isFinite(current.temperature_2m)
          || !Number.isFinite(current.relative_humidity_2m)
          || !Number.isFinite(current.wind_speed_10m)
          || !Number.isFinite(current.precipitation)
          || !Number.isFinite(current.weather_code)) {
          throw new Error("Weather response is incomplete.");
        }
        const details = weatherDetails(current.weather_code);
        const locationLabel = normalizePlace(location.name) === normalizePlace(location.admin1 ?? "")
          ? location.name
          : `${location.name}, ${location.admin1 ?? province}`;
        const alerts = getWeatherAlerts({
          precipitation_mm: current.precipitation,
          weather_code: current.weather_code,
          wind_speed_kmh: current.wind_speed_10m,
          temperature_c: current.temperature_2m,
          humidity_percent: current.relative_humidity_2m,
        });
        setWeather({
          location: locationLabel,
          temperature_c: current.temperature_2m,
          humidity_percent: current.relative_humidity_2m,
          wind_speed_kmh: current.wind_speed_10m,
          precipitation_mm: current.precipitation,
          weather_code: current.weather_code,
          condition: details.condition,
          observed_at: current.time,
          is_fallback: isFallback,
          spray_status: alerts.spray.title,
          irrigation_status: alerts.irrigation.title,
        });
        setWeatherStatus("ready");
        hasLoadedWeather = true;
      } catch {
        if (!controller.signal.aborted) {
          setWeather(null);
          setWeatherStatus("unavailable");
          hasLoadedWeather = true;
        }
      }
    };

    void loadWeather();
    const interval = window.setInterval(() => {
      if (hasLoadedWeather) void loadWeather();
    }, 15 * 60 * 1000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [district, province]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  const context = { province, district, crop };
  const weatherContext = weatherStatus === "ready" ? weather : null;
  const mandiRates = getMandiRates(province, district);
  const draftIsUrdu = containsUrduScript(draft);
  const planIsUrdu = planLanguage === "ur" && plan !== null && containsUrduScript(JSON.stringify(plan));

  function getConversationHistory() {
    return messages.slice(-6).map((message) => ({
      role: message.role,
      content: (message.diagnosis
        ? `${message.diagnosis.issue_title}. ${message.diagnosis.summary}`
        : message.text).slice(0, 3000),
    })).filter((message) => message.content.trim());
  }

  function openCropDoctor() {
    setDoctorImage(null);
    setDoctorNote("");
    setDoctorError("");
    setFollowUpImage(null);
    setDoctorOpen(true);
  }

  function submitCropDiagnosis(event: FormEvent) {
    event.preventDefault();
    if (!doctorImage || busy) return;
    const image = doctorImage;
    const note = doctorNote;
    const language = doctorLanguage;
    setDoctorOpen(false);
    setDoctorImage(null);
    setDoctorNote("");
    setFollowUpImage(null);
    void sendMessage(note, image, language);
  }

  function selectClarifyingQuestion(question: string, image: File, language: "en" | "ur") {
    setFollowUpImage(image);
    setFollowUpLanguage(language);
    setDraft(`${question} `);
    draftRef.current?.focus();
  }

  function toggleSpeech(messageId: string, text: string) {
    if (!speechSupported) return;
    const synthesis = window.speechSynthesis;
    if (speakingMessageId === messageId) {
      synthesis.cancel();
      setSpeakingMessageId(null);
      return;
    }

    synthesis.cancel();
    setSpeechErrorMessageId(null);
    const speechText = text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .replace(/[*_~`|]/g, " ")
      .replace(/\n{3,}/g, "\n\n");
    const utterance = new SpeechSynthesisUtterance(speechText);
    utterance.lang = /[\u0600-\u06FF]/.test(text) ? "ur-PK" : voiceLanguage;
    utterance.onend = () => setSpeakingMessageId((activeId) => activeId === messageId ? null : activeId);
    utterance.onerror = (event) => {
      setSpeakingMessageId((activeId) => activeId === messageId ? null : activeId);
      if (event.error !== "canceled" && event.error !== "interrupted") {
        setSpeechErrorMessageId(messageId);
      }
    };
    setSpeakingMessageId(messageId);
    try {
      synthesis.speak(utterance);
    } catch {
      setSpeakingMessageId(null);
      setSpeechErrorMessageId(messageId);
    }
  }
  const updateProvince = (value: string) => {
    setProvince(value);
    setDistrict(PAKISTAN_LOCATIONS[value][0]);
  };

  function selectStarterPrompt(prompt: string) {
    setDraft(prompt);
    draftRef.current?.focus();
  }

  async function sendMessage(text: string, image?: File, outputLanguage: "en" | "ur" = "en") {
    const trimmed = text.trim();
    if ((!trimmed && !image) || busy) return;
    setError("");
    setBusy(true);
    const imageUrl = image ? URL.createObjectURL(image) : undefined;
    setMessages((current) => [...current, makeMessage("user", trimmed || "Please diagnose this crop photo.", { imageUrl })]);
    setDraft("");
    try {
      let responseText: string;
      let diagnosis: Diagnosis | undefined;
      if (image) {
        const form = new FormData();
        form.append("image", image);
        form.append("note", trimmed);
        form.append("output_language", outputLanguage);
        form.append("province", province);
        form.append("district", district);
        form.append("crop", crop);
        if (weatherContext) form.append("weather", JSON.stringify(weatherContext));
        form.append("mandi_rates", JSON.stringify(mandiRates));
        form.append("conversation_history", JSON.stringify(getConversationHistory()));
        const response = await fetch(`${API_BASE}/api/diagnose`, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(50_000),
        });
        if (!response.ok) throw new Error(await getError(response));
        diagnosis = await response.json() as Diagnosis;
        responseText = "";
      } else {
        const response = await fetch(`${API_BASE}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: trimmed,
            ...context,
            weather: weatherContext,
            mandi_rates: mandiRates,
            conversation_history: getConversationHistory(),
          }),
          signal: AbortSignal.timeout(50_000),
        });
        if (!response.ok) throw new Error(await getError(response));
        const result: { response: string } = await response.json();
        responseText = result.response;
      }
      setMessages((current) => [...current, makeMessage("assistant", responseText, {
        diagnosis,
        diagnosisImage: diagnosis ? image : undefined,
        diagnosisWeather: diagnosis ? weatherContext : undefined,
        diagnosisLanguage: diagnosis ? outputLanguage : undefined,
      })]);
      if (image) setFollowUpImage(null);
    } catch (reason) {
      const timedOut = reason instanceof DOMException && (reason.name === "TimeoutError" || reason.name === "AbortError");
      const message = timedOut
        ? "The request took too long. Please try again."
        : reason instanceof TypeError
          ? "Could not connect to Zarkhez AI. Check your connection and try again."
          : reason instanceof SyntaxError
            ? "The advice service returned an unreadable response. Please try again."
          : reason instanceof Error
            ? reason.message
            : "Unable to get a response right now.";
      setError(message);
      setMessages((current) => [...current, makeMessage("assistant", `I couldn't reach the advice service just now. ${message}`)]);
    } finally {
      setBusy(false);
    }
  }

  function startVoice() {
    const SpeechRecognition = (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError("Voice input is not supported in this browser. Try the latest Chrome or Edge.");
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = voiceLanguage;
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results).map((result) => result[0].transcript).join("");
      setDraft(transcript);
    };
    recognition.onerror = () => {
      setListening(false);
      setError("Microphone access was interrupted. Check browser microphone permissions.");
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    setError("");
    try {
      recognition.start();
    } catch {
      setListening(false);
      setError("Could not start voice input. Please try again.");
    }
  }

  function stopVoiceAndSend() {
    recognitionRef.current?.stop();
    setListening(false);
    if (draft.trim()) void sendMessage(draft, followUpImage ?? undefined, followUpLanguage);
  }

  async function createPlan(event: FormEvent) {
    event.preventDefault();
    const requestedOutputLanguage = outputLanguage;
    setPlanBusy(true);
    setPlan(null);
    setPlannerError("");
    setPlanLanguage(requestedOutputLanguage);
    try {
      const response = await fetch(`${API_BASE}/api/planner`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...context,
          acreage: Number(acres),
          water_source: water,
          output_language: requestedOutputLanguage,
          weather: weatherContext,
          mandi_rates: mandiRates,
          conversation_history: getConversationHistory(),
        }),
        signal: AbortSignal.timeout(50_000),
      });
      if (!response.ok) throw new Error(await getError(response));
      const result: unknown = await response.json();
      if (!isPlannerResponse(result)) throw new Error("The planner returned an incomplete plan. Please try again.");
      setPlan(result);
    } catch (reason) {
      const timedOut = reason instanceof DOMException && (reason.name === "TimeoutError" || reason.name === "AbortError");
      setPlan(null);
      setPlannerError(timedOut
        ? "The planner request took too long. Please try again."
        : reason instanceof TypeError
          ? "Could not connect to Zarkhez AI. Check your connection and try again."
          : reason instanceof SyntaxError
            ? "The planner returned an unreadable response. Please try again."
          : reason instanceof Error
            ? reason.message
            : "Could not create the farm plan.");
    } finally {
      setPlanBusy(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (listening) stopVoiceAndSend();
    else void sendMessage(draft, followUpImage ?? undefined, followUpLanguage);
  }

  const hasConversation = messages.length > 0;
  const weatherInfo = weather ? weatherDetails(weather.weather_code) : null;
  const WeatherIcon = weatherInfo?.Icon ?? CloudSun;

  return (
    <div className="min-h-screen bg-canvas text-slate-800">
      <header className="sticky top-0 z-30 border-b border-emerald-950/10 bg-white/95 backdrop-blur">
        <div className="mx-auto flex min-h-[76px] max-w-[1440px] items-center justify-between gap-3 px-4 py-3 sm:gap-4 sm:px-7 sm:py-0">
          <div className="flex items-center gap-3">
            <button onClick={() => setMobileMenu(!mobileMenu)} className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Toggle farm settings" aria-expanded={mobileMenu} aria-controls="mobile-farm-settings"><Menu size={20} /></button>
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-forest text-white shadow-sm"><Sprout size={24} strokeWidth={2.2} /></div>
            <div className="leading-tight">
              <div className="text-[17px] font-extrabold tracking-tight text-emerald-950">Zarkhez <span className="text-harvest">AI</span></div>
              <div className="mt-1 hidden text-[10px] font-semibold uppercase tracking-[.16em] text-slate-600 xl:block">Your smart farming companion</div>
            </div>
          </div>

          <div className="hidden items-center gap-2 rounded-full border border-emerald-950/10 bg-stone-50/90 px-3 py-2 text-xs font-medium text-slate-700 lg:flex">
            <MapPin size={14} className="text-leaf" />
            <span className="text-slate-600">Location</span>
            <select aria-label="Province" value={province} onChange={(e) => updateProvince(e.target.value)} className="max-w-[155px] bg-transparent font-semibold text-slate-700 outline-none">{provinces.map((item) => <option key={item}>{item}</option>)}</select>
            <span className="h-4 w-px bg-slate-200" />
            <select aria-label="District" value={district} onChange={(e) => setDistrict(e.target.value)} className="max-w-[145px] bg-transparent font-semibold text-slate-700 outline-none">{PAKISTAN_LOCATIONS[province].map((item) => <option key={item}>{item}</option>)}</select>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-full border border-emerald-950/10 bg-white px-3 py-2 lg:flex">
              <Wheat size={15} className="text-harvest" />
              <select aria-label="Selected crop" value={crop} onChange={(e) => setCrop(e.target.value)} className="font-nastaliq max-w-[135px] bg-transparent text-xs font-semibold text-slate-700 outline-none">{crops.map((item) => <option lang="ur" dir="auto" className="font-nastaliq" value={item.value} key={item.value}>{item.value} / {item.local}</option>)}</select>
              <ChevronDown size={13} className="text-slate-400" />
            </div>
            <button onClick={() => setPlannerOpen(true)} className="flex items-center gap-2 rounded-xl bg-forest px-3.5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 sm:px-4">
              <Activity size={16} /><span className="hidden sm:inline">Farm planner</span><span className="sm:hidden">Planner</span>
            </button>
          </div>
        </div>
        {(mobileMenu) && <div id="mobile-farm-settings" className="border-t border-emerald-950/10 bg-white px-4 py-4 lg:hidden">
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-slate-600">Province<select value={province} onChange={(e) => updateProvince(e.target.value)} className="mt-1 w-full rounded-lg border border-emerald-950/10 bg-white p-2 text-sm text-slate-900">{provinces.map((item) => <option key={item}>{item}</option>)}</select></label>
            <label className="text-xs font-semibold text-slate-600">District<select value={district} onChange={(e) => setDistrict(e.target.value)} className="mt-1 w-full rounded-lg border border-emerald-950/10 bg-white p-2 text-sm text-slate-900">{PAKISTAN_LOCATIONS[province].map((item) => <option key={item}>{item}</option>)}</select></label>
            <label className="col-span-2 text-xs font-semibold text-slate-600">Crop<select value={crop} onChange={(e) => setCrop(e.target.value)} className="font-nastaliq mt-1 w-full rounded-lg border border-emerald-950/10 bg-white p-2 text-sm text-slate-900">{crops.map((item) => <option lang="ur" dir="auto" className="font-nastaliq" key={item.value}>{item.value} / {item.local}</option>)}</select></label>
          </div>
        </div>}
      </header>

      <main className="mx-auto grid min-h-[calc(100vh-76px)] max-w-[1440px] grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)]">
        <aside className="hidden border-r border-emerald-950/10 bg-stone-50/90 p-5 lg:block">
          <div className="mb-6 overflow-hidden rounded-2xl border border-emerald-950/10 bg-white shadow-sm">
            <div className="flex items-center justify-between gap-2 bg-emerald-900 px-3 py-3 text-white">
              <span className="whitespace-nowrap text-[10px] font-bold uppercase tracking-[.08em]">Your farm today</span>
              <span className="flex items-center gap-1 whitespace-nowrap text-[9px] font-bold tabular-nums"><Clock3 size={12} />PKT {pakistanTime}</span>
            </div>
            <div className="p-4">
              <div className="text-sm font-bold text-emerald-950">{district}, {province}</div>
              <div className="mt-1 text-xs text-slate-600">Local advice for {crop.toLowerCase()}</div>
              <div className="mt-4 border-t border-emerald-950/10 pt-3">
                {weatherStatus === "loading" && <div className="flex items-center gap-2 py-2 text-xs text-slate-600"><LoaderCircle size={14} className="animate-spin text-leaf" />Fetching local weather…</div>}
                {weatherStatus === "unavailable" && <div className="flex items-center gap-2 py-2 text-xs text-slate-600"><CloudSun size={15} className="text-slate-500" />Live weather unavailable</div>}
                {weatherStatus === "ready" && weather && weatherInfo && <div>
                <div className="flex items-center gap-2">
                  <WeatherIcon size={28} className="shrink-0 text-harvest" />
                  <div className="min-w-0">
                    <div className="tabular-nums text-[26px] font-extrabold leading-none tracking-tight text-emerald-950">{weather.temperature_c.toFixed(1)}°<span className="text-base">C</span></div>
                    <div className="mt-1 truncate text-[11px] font-semibold text-slate-600">{weather.condition}</div>
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-3 text-[10px] font-medium text-slate-600">
                  <span className="flex items-center gap-1 tabular-nums"><Droplets size={12} className="text-sky-600" />{Math.round(weather.humidity_percent)}%</span>
                  <span className="flex items-center gap-1 tabular-nums"><Wind size={12} className="text-leaf" />{Math.round(weather.wind_speed_kmh)} km/h</span>
                </div>
                <div className="mt-2 truncate text-[10px] text-slate-600" title={weather.location}>
                  {weather.is_fallback ? `Nearby forecast: ${weather.location}` : `Forecast: ${weather.location}`}
                </div>
              </div>}
              </div>
            </div>
          </div>
          <div className="mt-4"><FarmInsights district={district} crop={crop} rates={mandiRates} weather={weather} weatherStatus={weatherStatus} /></div>
          <div className="mb-3 px-1 text-[11px] font-bold uppercase tracking-[.12em] text-slate-600">Tools for your farm</div>
          <button onClick={() => setPlannerOpen(true)} className="group flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-white">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-leaf"><Tractor size={17} /></span>
            <span><span className="block text-sm font-bold text-slate-800">Cost & yield planner</span><span className="mt-0.5 block text-[11px] text-slate-600">Plan inputs by acreage</span></span><ArrowUpRight size={14} className="ml-auto text-slate-400 group-hover:text-leaf" />
          </button>
          <button onClick={openCropDoctor} className="group flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-white">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700"><Camera size={17} /></span>
            <span><span className="block text-sm font-bold text-slate-800">AI crop doctor</span><span className="mt-0.5 block text-[11px] text-slate-600">Identify crop problems</span></span><ArrowUpRight size={14} className="ml-auto text-slate-400 group-hover:text-leaf" />
          </button>
          <div className="mt-8 rounded-2xl border border-emerald-950/10 bg-white p-4 shadow-sm">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-700"><ShieldCheck size={17} className="text-leaf" />Advice you can trust</div>
            <p className="mt-2 text-xs leading-5 text-slate-600">AI suggestions are a starting point. For chemical use, confirm the product and dosage with your local Agriculture Extension Officer.</p>
          </div>
          <div className="mt-5 flex items-center gap-2 px-1 text-[11px] text-slate-600">
            <span className={`h-2 w-2 rounded-full ${health === "online" ? "bg-emerald-500" : health === "offline" ? "bg-rose-400" : "bg-amber-400"}`} />
            {health === "online" ? "AI service connected" : health === "offline" ? "AI service unavailable" : "Checking AI service"}
          </div>
        </aside>

        <section className="relative flex min-h-[calc(100vh-76px)] flex-col">
          <div className="px-4 pt-4 sm:px-8 lg:hidden">
            <FarmInsights district={district} crop={crop} rates={mandiRates} weather={weather} weatherStatus={weatherStatus} />
          </div>
          {!hasConversation ? (
            <div className="mx-auto flex w-full max-w-[920px] flex-1 flex-col items-center px-4 pb-8 pt-8 sm:px-8 sm:pt-12">
              <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-[11px] font-bold text-emerald-900 shadow-sm">
                <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-50" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-600" /></span>
                YOUR FARMING PARTNER, ALWAYS READY
              </div>
              <h1 className="text-center text-[36px] font-extrabold leading-tight tracking-[-.045em] text-emerald-950 sm:text-[48px]">
                Zarkhez <span className="text-harvest">AI</span>
              </h1>
              <p className="mt-2 max-w-[510px] text-center text-sm leading-6 text-slate-700 sm:text-base">Practical, field-ready advice for {district}, {province}.</p>
              <div className="mt-7 flex flex-wrap justify-center gap-2 text-xs font-semibold text-slate-600">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-950/10 bg-white px-3 py-2"><MapPin size={13} className="text-leaf" />{district}, {province}</span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-950"><Wheat size={13} className="text-harvest" />{crop}</span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-950/10 bg-white px-3 py-2"><Droplets size={13} className="text-sky-600" />Local growing guidance</span>
              </div>
              <div className="mt-8 w-full">
                <div className="mb-3 flex items-center gap-2 px-1 text-xs font-bold text-slate-700"><Sprout size={14} className="text-leaf" />Start with a question</div>
                <div className="flex flex-wrap justify-center gap-2">
                  {prompts.map((prompt) => {
                    const isUrdu = containsUrduScript(prompt);
                    return <button key={prompt} lang={isUrdu ? "ur" : "en"} dir={isUrdu ? "rtl" : "ltr"} onClick={() => selectStarterPrompt(prompt)} className={`rounded-full border border-emerald-950/10 bg-white px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 shadow-sm transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-950 ${isUrdu ? "font-nastaliq" : ""}`}>{prompt}<ArrowUpRight size={12} className="ml-1.5 inline text-emerald-700" /></button>;
                  })}
                </div>
              </div>
              <div className="mt-8 w-full">
                <div className="mb-3 flex items-center gap-2 px-1 text-xs font-bold text-slate-700"><Leaf size={14} className="text-leaf" />A few ways I can help</div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {[
                    { icon: <Wheat size={17} />, title: "Crop advice", text: "Get a seasonal plan for your crop", prompt: "Give me a practical seasonal growing plan for my crop." },
                    { icon: <Camera size={17} />, title: "Diagnose a crop", text: "Share a photo of a plant problem", prompt: "" },
                    { icon: <Activity size={17} />, title: "Plan your inputs", text: "Estimate cost and expected yield", prompt: "" },
                  ].map((item, index) => <button key={item.title} onClick={() => index === 1 ? openCropDoctor() : index === 2 ? setPlannerOpen(true) : setDraft(item.prompt)} className="group flex items-start gap-3 rounded-2xl border border-emerald-950/10 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${index === 1 ? "border border-amber-200 bg-amber-50/80 text-amber-700" : "bg-emerald-50 text-leaf"}`}>{item.icon}</span>
                    <span><span className="block text-sm font-bold text-slate-800">{item.title}</span><span className="mt-1 block text-xs leading-5 text-slate-600">{item.text}</span></span>
                    <ArrowUpRight size={14} className="ml-auto shrink-0 text-slate-400 transition group-hover:text-leaf" />
                  </button>)}
                </div>
              </div>
            </div>
          ) : (
            <div className="chat-scroll mx-auto w-full max-w-[860px] flex-1 overflow-y-auto px-4 pb-8 pt-8 sm:px-8">
              <div className="mb-8 flex items-center justify-between border-b border-[#e6ebe2] pb-4">
                <div><p className="text-xs font-semibold text-slate-600">YOUR FARMING ASSISTANT</p><p className="mt-1 text-sm font-bold text-forest">{district}, {province} <span className="mx-1 text-slate-400">·</span>{crop}</p></div>
                <button onClick={() => { window.speechSynthesis?.cancel(); setSpeakingMessageId(null); setMessages([]); setDraft(""); setFollowUpImage(null); setError(""); }} className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-white"><Plus size={14} />New chat</button>
              </div>
              <div className="space-y-7">
                {messages.map((message) => <div key={message.id} className={`animate-in flex gap-3 ${message.role === "user" ? "justify-end" : "justify-start"}`}>
                  {message.role === "assistant" ? (
                    <div className="w-full max-w-[88%] sm:max-w-[82%]">
                      {message.text && <AssistantMessage
                        text={message.text}
                        district={district}
                        crop={crop}
                        isSpeaking={speakingMessageId === message.id}
                        speechSupported={speechSupported}
                        speechError={speechErrorMessageId === message.id}
                        onToggleSpeech={() => toggleSpeech(message.id, message.text)}
                      />}
                      {message.diagnosis && <DiagnosisCard
                        data={message.diagnosis}
                        district={district}
                        crop={crop}
                        outputLanguage={message.diagnosisLanguage ?? "en"}
                        weather={message.diagnosisWeather ?? null}
                        onClarificationAnswer={(question) => {
                          if (message.diagnosisImage) {
                            selectClarifyingQuestion(question, message.diagnosisImage, message.diagnosisLanguage ?? "en");
                          } else {
                            setDraft(`${question} `);
                          }
                        }}
                      />}
                    </div>
                  ) : (
                    <>
                      <div lang={containsUrduScript(message.text) ? "ur" : "en"} dir={containsUrduScript(message.text) ? "rtl" : "ltr"} className={`max-w-[88%] rounded-2xl rounded-tr-sm bg-forest px-4 py-3 text-white sm:max-w-[82%] ${containsUrduScript(message.text) ? "font-nastaliq text-right" : ""}`}>
                        {message.imageUrl && <img src={message.imageUrl} alt="Uploaded crop" className="mb-3 max-h-56 max-w-full rounded-xl object-cover" />}
                        {message.text && <p className="whitespace-pre-wrap text-sm leading-6">{message.text}</p>}
                      </div>
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-forest"><span className="text-xs font-extrabold">You</span></div>
                    </>
                  )}
                </div>)}
                {busy && <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-2xl border border-emerald-950/10 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-forest text-white"><Sprout size={18} /></div>
                  <div className="min-w-0 flex-1">
                    <span className="flex items-center gap-2"><LoaderCircle size={15} className="animate-spin text-leaf" />Checking {district} weather &amp; crop data…</span>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-emerald-100"><div className="h-full w-2/3 animate-pulse rounded-full bg-emerald-600" /></div>
                  </div>
                </div>}
                <div ref={endRef} />
              </div>
            </div>
          )}

          <div className="sticky bottom-0 z-10 w-full bg-gradient-to-t from-canvas via-canvas to-transparent px-4 pb-5 pt-4 sm:px-8">
            <div className="mx-auto max-w-[860px]">
              {error && <div role="alert" className="mb-2 flex items-start justify-between rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError("")}><X size={14} /></button></div>}
              <form onSubmit={handleSubmit} className={`rounded-[22px] border border-emerald-950/15 bg-white p-2 shadow-md transition ${listening ? "border-rose-300 ring-2 ring-rose-100" : "focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-600/20"}`}>
                <div className="flex flex-wrap items-end gap-2 sm:flex-nowrap">
                  <button type="button" aria-label="Upload crop photo" onClick={openCropDoctor} className="order-2 mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition hover:bg-[#f1f5ee] hover:text-leaf sm:order-none"><Camera size={19} /></button>
                  <textarea ref={draftRef} lang={draftIsUrdu ? "ur" : "en"} dir={draftIsUrdu ? "rtl" : "ltr"} rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!busy) void sendMessage(draft, followUpImage ?? undefined, followUpLanguage); } }} placeholder={followUpImage ? "Answer the crop question to refine the diagnosis…" : listening ? "Listening… speak in Urdu, Roman Urdu or English" : "Ask anything about your crops…"} className={`order-1 min-h-10 w-full min-w-0 flex-none resize-y bg-transparent py-2.5 text-sm text-slate-700 outline-none placeholder:text-slate-400 sm:order-none sm:w-auto sm:flex-1 ${draftIsUrdu ? "font-nastaliq text-right" : ""}`} />
                  <select lang={voiceLanguage === "ur-PK" ? "ur" : "en"} dir={voiceLanguage === "ur-PK" ? "rtl" : "ltr"} aria-label="Voice input language" title="Voice input language" value={voiceLanguage} onChange={(e) => setVoiceLanguage(e.target.value as "en-US" | "ur-PK")} className={`order-3 mb-0.5 ml-auto h-9 max-w-[74px] rounded-lg border-0 bg-[#f7f9f5] px-1.5 text-[10px] font-bold text-slate-600 outline-none focus:ring-2 focus:ring-[#dce9d9] sm:order-none sm:ml-0 ${voiceLanguage === "ur-PK" ? "font-nastaliq" : ""}`}>
                    <option lang="ur" dir="rtl" className="font-nastaliq" value="ur-PK">اردو</option>
                    <option value="en-US">EN / Roman</option>
                  </select>
                  <button type="button" aria-label={listening ? "Stop recording" : "Start voice input"} onClick={listening ? stopVoiceAndSend : startVoice} className={`order-4 mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition sm:order-none ${listening ? "animate-pulse bg-rose-100 text-rose-600" : "text-slate-400 hover:bg-[#f1f5ee] hover:text-leaf"}`}>{listening ? <MicOff size={18} /> : <Mic size={18} />}</button>
                  <button type="submit" disabled={busy || (!draft.trim() && !listening)} aria-label={listening ? "Stop recording and send" : "Send message"} className="order-5 mb-0.5 flex h-10 items-center justify-center gap-2 rounded-xl bg-forest px-3.5 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40 sm:order-none">
                    {listening ? <><Check size={16} /><span className="hidden sm:inline">Send now</span></> : <><Send size={16} /><span className="hidden sm:inline">Send</span></>}
                  </button>
                </div>
              </form>
              <p className="mt-2 flex items-center justify-center gap-1.5 text-center text-[10px] text-slate-600"><CircleHelp size={12} />Advice is AI-generated. Confirm critical decisions with your local Agriculture Extension Officer.</p>
            </div>
          </div>
        </section>
      </main>
      {followUpImage && <div role="status" className="fixed bottom-24 left-1/2 z-20 -translate-x-1/2 rounded-full border border-emerald-200 bg-white px-4 py-2 text-xs font-medium text-emerald-800 shadow-lg">Your crop photo will be rechecked with your answer.</div>}
      {doctorOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#13251b]/50 p-3 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) setDoctorOpen(false); }}>
        <div role="dialog" aria-modal="true" aria-labelledby="doctor-title" className="animate-in max-h-[92vh] w-full max-w-[540px] overflow-y-auto rounded-3xl bg-white shadow-2xl">
          <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5 sm:px-8">
            <div><div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700"><Camera size={19} /></div><h2 id="doctor-title" className="text-xl font-extrabold tracking-tight text-forest">AI Crop Doctor</h2><p className="mt-1 text-sm text-slate-600">Share a clear crop photo and optional details.</p></div>
            <button type="button" onClick={() => setDoctorOpen(false)} aria-label="Close crop doctor" className="rounded-lg p-2 text-slate-400 hover:bg-slate-100"><X size={19} /></button>
          </div>
          <form onSubmit={submitCropDiagnosis} className="space-y-4 px-6 py-5 sm:px-8">
            <label className="block text-xs font-bold text-slate-600">Crop photo
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="mt-2 block w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-[#eaf2e8] file:px-3 file:py-2 file:text-xs file:font-bold file:text-forest" onChange={(e) => {
                const image = e.target.files?.[0] ?? null;
                if (image && image.size > 10 * 1024 * 1024) {
                  setDoctorImage(null);
                  setDoctorError("Photo must be 10 MB or smaller.");
                } else {
                  setDoctorImage(image);
                  setDoctorError("");
                }
              }} />
            </label>
            {doctorImage && <p className="text-[11px] text-slate-600">{doctorImage.name} · {(doctorImage.size / (1024 * 1024)).toFixed(1)} MB</p>}
            <label className="block text-xs font-bold text-slate-600">Optional note
              <textarea value={doctorNote} onChange={(e) => setDoctorNote(e.target.value)} maxLength={500} rows={3} placeholder="Symptoms, crop age, or when the issue started…" className={`mt-2 w-full resize-y rounded-xl border border-slate-200 px-3 py-3 text-sm font-normal text-slate-700 outline-none focus:border-leaf ${containsUrduScript(doctorNote) ? "font-nastaliq text-right" : ""}`} />
            </label>
            <fieldset>
              <legend className="mb-2 text-xs font-bold text-slate-600">Output Language</legend>
              <div role="group" aria-label="Crop diagnosis output language" className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
                <button type="button" aria-pressed={doctorLanguage === "en"} onClick={() => setDoctorLanguage("en")} className={`rounded-lg px-4 py-2 text-xs font-bold transition ${doctorLanguage === "en" ? "bg-forest text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"}`}>English</button>
                <button type="button" lang="ur" dir="rtl" aria-pressed={doctorLanguage === "ur"} onClick={() => setDoctorLanguage("ur")} className={`font-nastaliq rounded-lg px-4 py-2 text-xs font-bold transition ${doctorLanguage === "ur" ? "bg-forest text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"}`}>اردو</button>
              </div>
            </fieldset>
            {doctorError && <p role="alert" className="text-xs text-rose-700">{doctorError}</p>}
            <button type="submit" disabled={!doctorImage || busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-forest px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
              {busy ? <><LoaderCircle size={17} className="animate-spin" />Checking crop…</> : <><Activity size={17} />Analyze crop</>}
            </button>
          </form>
        </div>
      </div>}
      {plannerOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#13251b]/50 p-3 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) setPlannerOpen(false); }}>
        <div role="dialog" aria-modal="true" aria-labelledby="planner-title" className="animate-in max-h-[92vh] w-full max-w-[640px] overflow-y-auto rounded-3xl bg-white shadow-2xl">
          <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5 sm:px-8">
            <div><div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-leaf"><Tractor size={20} /></div><h2 id="planner-title" className="text-xl font-extrabold tracking-tight text-forest">Per-acre cost & yield planner</h2><p className="mt-1 text-sm text-slate-600">A practical starting plan shaped around your farm.</p></div>
            <button onClick={() => setPlannerOpen(false)} aria-label="Close planner" className="rounded-lg p-2 text-slate-400 hover:bg-slate-100"><X size={19} /></button>
          </div>
          <form onSubmit={createPlan} className="grid gap-4 px-6 py-5 sm:grid-cols-3 sm:px-8">
            <label className="text-xs font-bold text-slate-600">Crop<select value={crop} onChange={(e) => setCrop(e.target.value)} className="font-nastaliq mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-medium text-slate-800 outline-none focus:border-leaf">{crops.map((item) => <option lang="ur" dir="auto" className="font-nastaliq" value={item.value} key={item.value}>{item.value} / {item.local}</option>)}</select></label>
            <label className="text-xs font-bold text-slate-600">Acreage<input type="number" min="0.25" max="10000" step="0.25" required value={acres} onChange={(e) => setAcres(e.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm font-medium text-slate-800 outline-none focus:border-leaf" /></label>
            <label className="text-xs font-bold text-slate-600">Water source<select value={water} onChange={(e) => setWater(e.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-medium text-slate-800 outline-none focus:border-leaf">{["Canal", "Tubewell", "Solar"].map((item) => <option key={item}>{item}</option>)}</select></label>
            <fieldset className="sm:col-span-3">
              <legend className="mb-2 text-xs font-bold text-slate-600">Output Language</legend>
              <div role="group" aria-label="Output language" className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
                <button type="button" aria-pressed={outputLanguage === "en"} onClick={() => { setOutputLanguage("en"); setPlan(null); setPlannerError(""); }} className={`rounded-lg px-4 py-2 text-xs font-bold transition ${outputLanguage === "en" ? "bg-forest text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"}`}>English</button>
                <button type="button" lang="ur" dir="rtl" aria-pressed={outputLanguage === "ur"} onClick={() => { setOutputLanguage("ur"); setPlan(null); setPlannerError(""); }} className={`font-nastaliq rounded-lg px-4 py-2 text-xs font-bold transition ${outputLanguage === "ur" ? "bg-forest text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"}`}>اردو</button>
              </div>
            </fieldset>
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-slate-700 sm:col-span-3"><MapPin size={14} className="shrink-0 text-leaf" />Plan context: {district}, {province} <span className="text-slate-500">·</span> {acres || "0"} acre{Number(acres) === 1 ? "" : "s"}</div>
            <button disabled={planBusy} className="flex items-center justify-center gap-2 rounded-xl bg-forest px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:opacity-60 sm:col-span-3">{planBusy ? <><LoaderCircle size={17} className="animate-spin" />Building your plan…</> : <><Activity size={17} />Create my farm plan</>}</button>
          </form>
          {plannerError && <p role="alert" className="mx-6 mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700 sm:mx-8">{plannerError}</p>}
          {plan && <div className="mx-6 mb-6 rounded-2xl border border-[#e2eadf] bg-[#f8faf6] p-5 sm:mx-8">
            <details open>
              <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-bold text-forest"><BadgeCheck size={17} className="shrink-0 text-leaf" />{planIsUrdu ? "آپ کا فصل کا منصوبہ" : "Your crop plan"}<span className="ml-auto text-[11px] font-medium text-slate-600">Tap to expand or collapse</span></summary>
              <PlannerOutput data={plan} isUrdu={planIsUrdu} />
            </details>
            <div lang={planIsUrdu ? "ur" : "en"} dir={planIsUrdu ? "rtl" : "ltr"} className={`mt-4 border-t border-emerald-950/10 pt-3 text-[11px] leading-5 text-slate-600 ${planIsUrdu ? "font-nastaliq text-right" : "text-left"}`}>{planIsUrdu ? "لاگت اور پیداوار کے اندازے یقینی نہیں۔ مقامی نرخ اور کیمیائی مقدار محکمہ زراعت کے افسر سے تصدیق کریں۔" : "Costs and yields are estimates, not market guarantees. Verify local input prices and chemical dosage with an Agriculture Extension Officer."}</div>
          </div>}
          <div className="px-6 pb-5 text-center text-[10px] text-slate-600 sm:px-8">AI-generated estimates vary with variety, soil test, weather, and local market rates.</div>
        </div>
      </div>}
    </div>
  );
}

function PlannerOutput({ data, isUrdu }: { data: PlannerResponse; isUrdu: boolean }) {
  const textDirection = isUrdu ? "font-nastaliq text-right" : "text-left";
  const labels = isUrdu
    ? { snapshot: "فوری جائزہ", actions: "عملی منصوبہ", costs: "لاگت اور شیڈول", item: "مد", timing: "وقت / مقدار", cost: "تخمینی لاگت (فی ایکڑ / کل)", caution: "احتیاط" }
    : { snapshot: "Quick Snapshot", actions: "Action Plan", costs: "Cost & Schedule", item: "Item", timing: "Timing / quantity", cost: "Estimated cost (per acre / total)", caution: "Caution" };
  return <div lang={isUrdu ? "ur" : "en"} dir={isUrdu ? "rtl" : "ltr"} className={`mt-3 space-y-4 text-sm text-slate-700 ${textDirection}`}>
    <section>
      <h3 className="mb-2 text-sm font-extrabold text-forest">{labels.snapshot}</h3>
      <ul className={`list-disc space-y-1 text-[13px] leading-6 marker:text-leaf ${isUrdu ? "pr-5" : "pl-5"}`}>{data.snapshot_bullets.map((item, index) => <li key={`snapshot-${index}`}>{item}</li>)}</ul>
    </section>
    <section>
      <h3 className="mb-2 text-sm font-extrabold text-forest">{labels.actions}</h3>
      <ul className="space-y-2">{data.action_steps.map((step, index) => <li key={`${step.stage}-${index}`} className="rounded-xl border border-[#e8eee5] bg-white px-3 py-2 text-[13px] leading-6"><strong className="font-bold text-leaf">{step.stage}: </strong>{step.action}</li>)}</ul>
    </section>
    <section>
      <h3 className="mb-2 text-sm font-extrabold text-forest">{labels.costs}</h3>
      <div className="overflow-x-auto rounded-xl border border-[#e4ebe1]">
        <table className={`w-full min-w-[380px] border-collapse text-xs ${isUrdu ? "text-right" : "text-left"}`}>
          <thead className="bg-emerald-900 text-white"><tr><th className="px-3 py-2">{labels.item}</th><th className="px-3 py-2">{labels.timing}</th><th className="px-3 py-2">{labels.cost}</th></tr></thead>
          <tbody>{data.schedule_and_cost_rows.map((row, index) => <tr key={`${row.item}-${index}`} className="border-t border-emerald-950/10 odd:bg-white even:bg-stone-50/90"><td className="px-3 py-2">{row.item}</td><td className="px-3 py-2">{row.timing_or_qty}</td><td className="px-3 py-2 tabular-nums">{row.est_cost_pkr}</td></tr>)}</tbody>
        </table>
      </div>
    </section>
    <section className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
      <h3 className="mb-1 text-xs font-extrabold text-amber-900">{labels.caution}</h3>
      <p className="text-[12px] leading-6 text-amber-950">{data.caution_note}</p>
    </section>
  </div>;
}

function DiagnosisCard({
  data,
  district,
  crop,
  outputLanguage,
  weather,
  onClarificationAnswer,
}: {
  data: Diagnosis;
  district: string;
  crop: string;
  outputLanguage: "en" | "ur";
  weather: WeatherSnapshot | null;
  onClarificationAnswer: (question: string) => void;
}) {
  const isUrdu = outputLanguage === "ur" && containsUrduScript(JSON.stringify(data));
  const textDirection = isUrdu ? "font-nastaliq text-right" : "text-left";
  const confidenceTone: Record<Diagnosis["confidence"], string> = {
    High: "bg-emerald-100 text-emerald-800",
    Medium: "bg-amber-100 text-amber-900",
    Low: "bg-rose-100 text-rose-800",
  };
  const labels = isUrdu
    ? { title: "فصل کی جانچ", confidence: "اعتماد", issue: "ممکنہ مسئلہ", symptoms: "دیکھی گئی علامات", questions: "تشخیص بہتر کرنے کے لیے جواب دیں", actions: "فوری اقدامات", treatments: "فی ایکڑ علاج اور مقدار", treatment: "علاج", dose: "فی ایکڑ مقدار", timing: "وقت / نوٹ", safety: "حفاظتی ہدایت", officer: "کسی بھی کیمیائی مقدار کو استعمال سے پہلے لیبل اور محکمہ زراعت کے مقامی افسر سے لازماً تصدیق کریں۔", sprayRain: "بارش موجود ہے: اسپرے مؤخر کریں؛ یہ بارش اور مقامی اسپرے ہدایت کے مطابق ہے۔", sprayWind: "ہوا 15 کلومیٹر فی گھنٹہ سے زیادہ ہے: اسپرے سے گریز کریں۔", noActions: "مزید معلومات ملنے تک احتیاطی نگرانی کریں۔", noTreatment: "ابھی کوئی مخصوص علاج تجویز نہیں کیا گیا۔" }
    : { title: "Crop Doctor Decision", confidence: "confidence", issue: "Detected issue", symptoms: "Symptoms observed", questions: "Answer a question to refine this diagnosis", actions: "Immediate actions", treatments: "Per-acre treatment and dosage", treatment: "Treatment", dose: "Per-acre dose", timing: "Timing / note", safety: "Safety guardrail", officer: "Verify every chemical dosage against the registered product label with your local Agriculture Extension Officer before use.", sprayRain: "Rain is active: delay spraying; this follows the supplied weather and spray advisory.", sprayWind: "Wind is above 15 km/h: avoid spraying to reduce drift.", noActions: "Monitor the crop carefully while more details are gathered.", noTreatment: "No specific treatment is advised yet." };
  const raining = weather !== null && (weather.precipitation_mm > 0 || weather.weather_code >= 51);
  const highWind = weather !== null && weather.wind_speed_kmh > 15;
  const showClarification = data.needs_clarification || data.confidence === "Low";

  return <article lang={isUrdu ? "ur" : "en"} dir={isUrdu ? "rtl" : "ltr"} className={`mt-4 overflow-hidden rounded-2xl border border-[#e3eae0] bg-white shadow-sm ${textDirection}`}>
    <header className="border-b border-[#eaf0e7] bg-[#f7faf5] px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-extrabold text-forest"><Leaf size={15} className="text-leaf" />{labels.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <span dir="ltr" className="rounded-full border border-[#dbe8d8] bg-white px-2 py-1 text-[10px] font-semibold text-slate-600">{district}</span>
          <span dir="ltr" className="rounded-full border border-[#dbe8d8] bg-white px-2 py-1 text-[10px] font-semibold text-slate-600">{crop}</span>
          <span dir="ltr" className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${confidenceTone[data.confidence]}`}>{data.confidence} {labels.confidence}</span>
        </div>
      </div>
      <p className="mt-3 text-[10px] font-bold uppercase tracking-wide text-slate-600">{labels.issue}</p>
      <h4 className="mt-1 text-base font-extrabold text-slate-800">{data.issue_title}</h4>
      {data.issue_urdu_or_local_hint && <p className="mt-1 text-xs leading-6 text-slate-600">{data.issue_urdu_or_local_hint}</p>}
      <p className="mt-2 text-xs leading-6 text-slate-600">{data.summary}</p>
    </header>
    <div className="space-y-4 p-4 sm:p-5">
      {showClarification && data.clarifying_questions.length > 0 && <section className="rounded-xl border border-sky-200 bg-sky-50 p-3">
        <h4 className="mb-2 text-xs font-bold text-sky-950">{labels.questions}</h4>
        <div className="flex flex-wrap gap-2">{data.clarifying_questions.slice(0, 3).map((question, index) => <button key={`question-${index}`} type="button" onClick={() => onClarificationAnswer(question)} className={`rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs leading-5 text-sky-900 transition hover:border-sky-400 hover:bg-sky-100 ${isUrdu ? "text-right" : "text-left"}`}>{question}</button>)}</div>
      </section>}
      {data.symptoms_observed.length > 0 && <DiagnosisList title={labels.symptoms} items={data.symptoms_observed} isUrdu={isUrdu} />}
      <section>
        <h4 className="mb-2 text-xs font-bold text-slate-700">{labels.actions}</h4>
        <ul className={`list-disc space-y-1.5 pl-5 text-xs leading-6 marker:text-leaf ${isUrdu ? "pr-5 pl-0" : ""}`}>
          {(data.immediate_actions.length ? data.immediate_actions : [labels.noActions]).map((action, index) => <li key={`action-${index}`}>{action}</li>)}
        </ul>
      </section>
      {(raining || highWind) && <aside className="space-y-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-6 text-rose-950">
        {raining && <p>{labels.sprayRain}</p>}
        {highWind && <p>{labels.sprayWind}</p>}
      </aside>}
      <section>
        <h4 className="mb-2 text-xs font-bold text-slate-700">{labels.treatments}</h4>
        {data.treatment_and_dosage.length > 0 ? <div className="overflow-x-auto rounded-xl border border-[#e4ebe1]">
          <table className={`w-full min-w-[440px] border-collapse text-xs ${isUrdu ? "text-right" : "text-left"}`}>
            <thead className="bg-emerald-900 text-white"><tr><th className="px-3 py-2">{labels.treatment}</th><th className="px-3 py-2">{labels.dose}</th><th className="px-3 py-2">{labels.timing}</th></tr></thead>
            <tbody>{data.treatment_and_dosage.map((item, index) => <tr key={`${item.name}-${index}`} className="border-t border-emerald-950/10 odd:bg-white even:bg-stone-50/90"><td className="px-3 py-2">{item.name}</td><td className="px-3 py-2">{item.per_acre_dose}</td><td className="px-3 py-2">{item.timing_or_note}</td></tr>)}</tbody>
          </table>
        </div> : <p className="text-xs leading-6 text-slate-600">{labels.noTreatment}</p>}
      </section>
    </div>
    <aside className={`border-t border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-6 text-amber-950 sm:px-5 ${textDirection}`}>
      <h4 className="mb-1 flex items-center gap-2 font-extrabold text-amber-900"><ShieldCheck size={15} className="shrink-0" />{labels.safety}</h4>
      <p>{data.safety_warning}</p>
      <p className="mt-1 font-semibold">{labels.officer}</p>
    </aside>
  </article>;
}

function DiagnosisList({ title, items, isUrdu }: { title: string; items: string[]; isUrdu: boolean }) {
  return <section><h4 className="mb-2 text-xs font-bold text-slate-700">{title}</h4><ul className={`list-disc space-y-1.5 pl-5 text-xs leading-6 marker:text-leaf ${isUrdu ? "pr-5 pl-0" : ""}`}>{items.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}</ul></section>;
}

function isPlannerResponse(value: unknown): value is PlannerResponse {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<PlannerResponse>;
  return Array.isArray(result.snapshot_bullets)
    && result.snapshot_bullets.every((item) => typeof item === "string")
    && Array.isArray(result.action_steps)
    && result.action_steps.every((item) => item && typeof item.stage === "string" && typeof item.action === "string")
    && Array.isArray(result.schedule_and_cost_rows)
    && result.schedule_and_cost_rows.every((item) => item && typeof item.item === "string" && typeof item.timing_or_qty === "string" && typeof item.est_cost_pkr === "string")
    && typeof result.caution_note === "string";
}

export default App;
