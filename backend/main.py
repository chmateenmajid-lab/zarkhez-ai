import json
import os
from pathlib import Path, PurePosixPath
from typing import Literal, TypeVar

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv
from google import genai
from google.genai import types
from pydantic import BaseModel, Field, TypeAdapter, ValidationError, model_validator
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

MODEL_ID = "gemini-3.5-flash-lite"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}

load_dotenv()

app = FastAPI(title="Zarkhez AI", version="1.0.0")
allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "FRONTEND_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=[
        "Content-Type",
        "Authorization",
        "X-Farm-Province",
        "X-Farm-District",
        "X-Farm-Crop",
    ],
)


class WeatherContext(BaseModel):
    location: str = Field(max_length=120)
    temperature_c: float
    humidity_percent: float = Field(ge=0, le=100)
    wind_speed_kmh: float = Field(ge=0, le=500)
    precipitation_mm: float = Field(default=0, ge=0)
    weather_code: int
    condition: str = Field(max_length=100)
    observed_at: str = Field(max_length=40)
    is_fallback: bool = False
    spray_status: str = Field(default="Weather advisory unavailable", max_length=80)
    irrigation_status: str = Field(default="Weather advisory unavailable", max_length=80)


class MandiRate(BaseModel):
    crop: Literal["Wheat", "Cotton", "Rice", "Maize", "Sugarcane"]
    urdu_name: str = Field(max_length=40)
    rate_per_40kg_pkr: int = Field(gt=0, le=1_000_000)
    change_pct: float = Field(ge=-100, le=100)


class ConversationMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=3000)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    province: str = Field(default="Punjab", max_length=80)
    district: str = Field(default="Lahore", max_length=100)
    crop: str = Field(default="Wheat", max_length=80)
    weather: WeatherContext | None = None
    mandi_rates: list[MandiRate] | None = Field(default=None, max_length=5)
    conversation_history: list[ConversationMessage] = Field(default_factory=list, max_length=6)


class PlannerRequest(BaseModel):
    province: str = Field(default="Punjab", max_length=80)
    district: str = Field(default="Lahore", max_length=100)
    crop: str = Field(default="Wheat", max_length=80)
    acreage: float = Field(gt=0, le=10000)
    water_source: Literal["Canal", "Tubewell", "Solar"]
    output_language: Literal["en", "ur"] = "en"
    weather: WeatherContext | None = None
    mandi_rates: list[MandiRate] | None = Field(default=None, max_length=5)
    conversation_history: list[ConversationMessage] = Field(default_factory=list, max_length=6)


class TreatmentItem(BaseModel):
    name: str
    per_acre_dose: str
    timing_or_note: str


class Diagnosis(BaseModel):
    issue_title: str
    issue_urdu_or_local_hint: str = ""
    confidence: Literal["High", "Medium", "Low"] = "Low"
    needs_clarification: bool = True
    clarifying_questions: list[str] = Field(default_factory=list, max_length=3)
    symptoms_observed: list[str] = Field(default_factory=list, max_length=6)
    immediate_actions: list[str] = Field(default_factory=list, max_length=5)
    treatment_and_dosage: list[TreatmentItem] = Field(default_factory=list, max_length=5)
    safety_warning: str
    summary: str

    @model_validator(mode="after")
    def require_clarifying_questions_when_uncertain(self) -> "Diagnosis":
        if self.needs_clarification or self.confidence == "Low":
            if not 2 <= len(self.clarifying_questions) <= 3:
                raise ValueError("Uncertain diagnoses must include two or three clarifying questions.")
        return self


class PlannerAction(BaseModel):
    stage: str
    action: str


class PlannerCostRow(BaseModel):
    item: str
    timing_or_qty: str
    est_cost_pkr: str


class PlannerResponse(BaseModel):
    snapshot_bullets: list[str] = Field(min_length=2, max_length=3)
    action_steps: list[PlannerAction] = Field(min_length=3, max_length=4)
    schedule_and_cost_rows: list[PlannerCostRow] = Field(min_length=3, max_length=4)
    caution_note: str


HistoryAdapter = TypeAdapter(list[ConversationMessage])
ModelT = TypeVar("ModelT", bound=BaseModel)


def get_client() -> genai.Client:
    api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Gemini API key is not configured. Set GEMINI_API_KEY in the backend environment.",
        )
    return genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=45_000))


def generate_content(
    contents: str | list,
    *,
    temperature: float = 0.4,
    response_schema: type[BaseModel] | None = None,
) -> str:
    config_values: dict = {"temperature": temperature}
    if response_schema is not None:
        config_values.update(
            response_mime_type="application/json",
            response_schema=response_schema,
        )
    try:
        response = get_client().models.generate_content(
            model=MODEL_ID,
            contents=contents,
            config=types.GenerateContentConfig(**config_values),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail="The AI advice service is temporarily unavailable. Please try again shortly.",
        ) from exc
    result = response.text
    if not result:
        raise HTTPException(status_code=502, detail="Gemini returned an empty response. Please try again.")
    return result.strip()


def context_prompt(province: str, district: str, crop: str) -> str:
    return (
        f"Farmer location: {district}, {province}, Pakistan. Main crop: {crop}. "
        "Tailor advice to the local climate, common Pakistani farming practices, seasonal conditions, "
        "and locally available inputs. Do not invent current weather or regulations."
    )


def mandi_rates_prompt(province: str, district: str, rates: list[MandiRate] | None) -> str:
    if not rates:
        return (
            f"No district mandi rate table was provided for {district}, {province}. "
            "Do not invent exact daily district rates for Wheat, Cotton, Rice, Maize, or Sugarcane."
        )

    crop_names = {
        "Wheat": "Wheat",
        "Cotton": "Cotton",
        "Rice": "Basmati / Rice",
        "Maize": "Maize",
        "Sugarcane": "Sugarcane",
    }
    rows = []
    for rate in rates:
        trend = "▲" if rate.change_pct > 0 else "▼" if rate.change_pct < 0 else "—"
        change = f" ({rate.change_pct:+.1f}%)" if rate.change_pct else ""
        rows.append(
            f"- {crop_names[rate.crop]} ({rate.urdu_name}): PKR "
            f"{rate.rate_per_40kg_pkr:,.0f} per 40 kg (maund), daily trend {trend}{change}"
        )
    return (
        f"District-aware Daily Mandi Rates for {district}, {province}, Pakistan "
        "(PKR per 40 kg / maund; these are indicative daily estimates, not verified live quotes):\n"
        + "\n".join(rows)
    )


def mandi_rate_instructions() -> str:
    return (
        "When asked for a crop price, rate, mandi bhav, or ریٹ in English, Urdu, or Roman Urdu, "
        "identify the matching crop (including kapas/Cotton, gandum/Wheat, and Basmati/Rice) and "
        "directly quote the exact PKR per 40 kg (maund) rate and its ▲/▼/— daily trend from the "
        "district mandi table above. Add one brief line that the rate is an indicative daily mandi "
        "estimate. Never change or calculate a different exact rate from the table. If the requested "
        "crop is not Wheat, Cotton, Rice, Maize, or Sugarcane, give a helpful broad Pakistan-wide "
        "illustrative estimate range and clarify it is not a district-tracked daily rate. If one of "
        "the five tracked crops is missing from the supplied table, say its district rate was not "
        "provided instead of inventing an exact figure."
    )


def weather_prompt(weather: WeatherContext | None) -> str:
    if weather is None:
        return (
            "No live weather snapshot was available for this request. Do not infer or invent current "
            "weather; advise the farmer to check a local forecast if conditions affect the recommendation."
        )
    location_note = "province-level or nearby fallback" if weather.is_fallback else "selected district"
    return (
        f"Live weather snapshot from Open-Meteo for {weather.location} ({location_note}), observed "
        f"{weather.observed_at} Pakistan Standard Time: {weather.condition}, "
        f"{weather.temperature_c:g}°C, humidity {weather.humidity_percent:g}%, "
        f"wind {weather.wind_speed_kmh:g} km/h, precipitation {weather.precipitation_mm:g} mm "
        f"(weather code {weather.weather_code}). Current farm advisories: spray - "
        f"{weather.spray_status}; irrigation - {weather.irrigation_status}. "
        "Use this observation and its advisories as current context, not a forecast guarantee; "
        "account for its timestamp and explain any weather-related adjustments."
    )


def conversation_history_prompt(history: list[ConversationMessage]) -> str:
    if not history:
        return "No recent conversation history was provided."
    lines = [f"{message.role}: {message.content}" for message in history[-6:]]
    return "Recent conversation (oldest first; use for continuity, not as live data):\n" + "\n".join(lines)


def parse_json_response(text: str) -> dict:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    try:
        result = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start >= 0 and end > start:
            try:
                result = json.loads(cleaned[start : end + 1])
            except json.JSONDecodeError:
                raise HTTPException(
                    status_code=502,
                    detail="AI response was not in the expected structured format. Please retry.",
                ) from exc
        else:
            raise HTTPException(
                status_code=502,
                detail="AI response was not in the expected structured format. Please retry.",
            ) from exc
    if not isinstance(result, dict):
        raise HTTPException(status_code=502, detail="AI returned an invalid structured response. Please retry.")
    return result


def validate_structured_response(text: str, schema: type[ModelT], fallback: ModelT) -> ModelT:
    try:
        return schema.model_validate(parse_json_response(text))
    except (HTTPException, ValidationError, TypeError, ValueError):
        return fallback


def diagnosis_fallback(output_language: Literal["en", "ur"]) -> Diagnosis:
    if output_language == "ur":
        return Diagnosis(
            issue_title="تصویر سے مسئلے کی پُراعتماد شناخت نہیں ہو سکی",
            issue_urdu_or_local_hint="مزید معلومات درکار ہیں",
            confidence="Low",
            needs_clarification=True,
            clarifying_questions=[
                "کیا متاثرہ پتے کی قریب سے واضح تصویر بھیج سکتے ہیں؟",
                "یہ علامات پہلی بار کب ظاہر ہوئیں؟",
                "فصل کی موجودہ عمر یا مرحلہ کیا ہے؟",
            ],
            immediate_actions=["متاثرہ پودوں کی نگرانی کریں اور فی الحال غیر ضروری اسپرے نہ کریں۔"],
            treatment_and_dosage=[],
            safety_warning="کسی بھی دوا کی مقدار لیبل کے مطابق اور محکمہ زراعت کے مقامی افسر سے تصدیق کے بعد ہی استعمال کریں۔",
            summary="تصویر یا معلومات ناکافی ہونے کے باعث تشخیص غیر یقینی ہے۔",
        )
    return Diagnosis(
        issue_title="Issue unclear from this photo",
        issue_urdu_or_local_hint="A clearer photo or more details may help.",
        confidence="Low",
        needs_clarification=True,
        clarifying_questions=[
            "Can you share a clear close-up of the affected leaves?",
            "When did these symptoms first appear?",
            "What is the crop's age or current growth stage?",
        ],
        immediate_actions=["Monitor affected plants and avoid unnecessary spraying for now."],
        treatment_and_dosage=[],
        safety_warning="Verify every chemical dose against the registered product label with your local Agriculture Extension Officer.",
        summary="The image or details were not sufficient for a reliable diagnosis.",
    )


def planner_fallback(output_language: Literal["en", "ur"]) -> PlannerResponse:
    if output_language == "ur":
        return PlannerResponse(
            snapshot_bullets=[
                "موجودہ موسم کی معلومات دستیاب نہیں۔",
                "منڈی کا نرخ فراہم نہیں کیا گیا۔",
                "مٹی کی نمی اور فصل کا مرحلہ دیکھ کر فیصلہ کریں۔",
            ],
            action_steps=[
                PlannerAction(stage="فصل کا مرحلہ", action="بوائی یا موجودہ مرحلے کے مطابق مقامی زرعی مشورہ لیں۔"),
                PlannerAction(stage="پانی اور اسپرے", action="مٹی اور موسم دیکھیں؛ بارش یا تیز ہوا میں اسپرے مؤخر کریں۔"),
                PlannerAction(stage="کھاد", action="کھاد کی مقدار مٹی کے ٹیسٹ کے مطابق طے کریں۔"),
            ],
            schedule_and_cost_rows=[
                PlannerCostRow(item="بیج", timing_or_qty="بوائی سے پہلے", est_cost_pkr="مقامی نرخ دیکھیں"),
                PlannerCostRow(item="کھاد", timing_or_qty="مٹی کے ٹیسٹ کے مطابق", est_cost_pkr="مقامی نرخ دیکھیں"),
                PlannerCostRow(item="پانی / دیگر", timing_or_qty="ضرورت کے مطابق", est_cost_pkr="مقامی نرخ دیکھیں"),
            ],
            caution_note="کیمیائی مقدار لیبل اور محکمہ زراعت کے مقامی افسر سے تصدیق کے بعد ہی استعمال کریں۔",
        )
    return PlannerResponse(
        snapshot_bullets=[
            "Live weather was unavailable for this request.",
            "No district mandi rate was provided.",
            "Check soil moisture and crop stage before acting.",
        ],
        action_steps=[
            PlannerAction(stage="Crop stage", action="Use local extension guidance for the current growth stage."),
            PlannerAction(stage="Water / spray", action="Check soil and weather; delay spraying in rain or strong wind."),
            PlannerAction(stage="Fertilizer", action="Base fertilizer choices and rates on a soil test."),
        ],
        schedule_and_cost_rows=[
            PlannerCostRow(item="Seed", timing_or_qty="Before sowing", est_cost_pkr="Check local prices"),
            PlannerCostRow(item="Fertilizer", timing_or_qty="Based on soil test", est_cost_pkr="Check local prices"),
            PlannerCostRow(item="Water / other", timing_or_qty="As needed", est_cost_pkr="Check local prices"),
        ],
        caution_note="Verify chemical doses against the product label with your local Agriculture Extension Officer.",
    )


def parse_form_json(raw: str | None, field_name: str):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"{field_name} must be valid JSON.") from exc


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "Zarkhez AI",
        "model": MODEL_ID,
        "ai_configured": bool(os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")),
    }


@app.post("/api/chat")
def chat(payload: ChatRequest):
    prompt = (
        "You are Zarkhez AI, a warm, practical farming assistant for Pakistani farmers. "
        "Respond in the same language or script used by the farmer (English, Roman Urdu, or Urdu). "
        "Format every reply as clean, readable GitHub-flavored Markdown. Never write long walls of text; "
        "keep paragraphs to 2-3 short lines maximum. Use clear ### subheadings, bullets with bold lead-ins, "
        "and compact Markdown tables when comparing fertilizers, pesticide dosages, sowing schedules, "
        "or mandi rates. Use a > blockquote callout for critical spray, chemical dosage, or market-rate "
        "warnings. End with exactly one short, practical follow-up question or next step tailored to the "
        "selected crop and district. "
        "Use familiar local crop names where helpful. "
        "Avoid unsupported certainty; ask one brief follow-up if an important detail is missing. "
        "For pesticide or fertilizer use, emphasize reading the registered product label, protective "
        "equipment, and confirming exact dose with a local Agriculture Extension Officer. "
        "Do not claim access to weather beyond the supplied snapshot or call indicative estimates "
        "verified live quotes. "
        f"{context_prompt(payload.province, payload.district, payload.crop)}\n"
        f"{mandi_rates_prompt(payload.province, payload.district, payload.mandi_rates)}\n"
        f"{mandi_rate_instructions()}\n"
        f"{weather_prompt(payload.weather)}\n\n"
        f"{conversation_history_prompt(payload.conversation_history)}\n\n"
        f"Farmer's question: {payload.message}"
    )
    return {"response": generate_content(prompt), "model": MODEL_ID}


@app.post("/api/diagnose", response_model=Diagnosis)
async def diagnose(
    request: Request,
    image: UploadFile = File(...),
    note: str = Form(default="", max_length=500),
    province: str | None = Form(default=None, max_length=80),
    district: str | None = Form(default=None, max_length=100),
    crop: str | None = Form(default=None, max_length=80),
    weather: str | None = Form(default=None),
    mandi_rates: str | None = Form(default=None),
    conversation_history: str | None = Form(default=None),
    output_language: Literal["en", "ur"] = Form(default="en"),
):
    if image.content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=415, detail="Upload a JPG, PNG, or WEBP crop photo.")
    image_bytes = await image.read(MAX_IMAGE_BYTES + 1)
    if not image_bytes:
        raise HTTPException(status_code=400, detail="The uploaded photo is empty.")
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Photo must be 10 MB or smaller.")

    province = (province or request.headers.get("x-farm-province") or "Punjab")[:80]
    district = (district or request.headers.get("x-farm-district") or "Lahore")[:100]
    crop = (crop or request.headers.get("x-farm-crop") or "Wheat")[:80]
    try:
        weather_data = parse_form_json(weather, "weather")
        weather_context = WeatherContext.model_validate(weather_data) if weather_data else None
        rates_data = parse_form_json(mandi_rates, "mandi_rates")
        rates = TypeAdapter(list[MandiRate]).validate_python(rates_data) if rates_data is not None else None
        history_data = parse_form_json(conversation_history, "conversation_history")
        history = HistoryAdapter.validate_python(history_data)[-6:] if history_data is not None else []
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="Farm context or conversation history was invalid.") from exc
    prompt = (
        "You are a cautious crop-health decision assistant for Pakistani farmers. Inspect the crop photo "
        "and return the requested structured diagnosis. Never overstate certainty: if the photo or note "
        "does not establish the issue, use Low confidence, set needs_clarification=true, and provide up "
        "to 3 short questions. Only describe visible symptoms. Keep immediate actions practical and "
        "prioritize non-chemical steps. Never invent or recommend an unsupported pesticide dose; when "
        "no label-specific dose is justified, use 'Not specified; verify the registered product label'. "
        "Include label, PPE, pre-harvest interval, pollinator and water precautions where relevant. "
        "Always state that any chemical dosage must be verified with the local Agriculture Extension "
        "Officer. Tailor advice to the selected district and crop. Ground weather and mandi references "
        "only in the supplied values; do not invent or alter them. "
        f"{'Write all user-facing text in natural Urdu script.' if output_language == 'ur' else 'Write in clear English; Roman Urdu is acceptable only if the note is in Roman Urdu.'}\n"
        f"{context_prompt(province, district, crop)}\n"
        f"{weather_prompt(weather_context)}\n"
        f"{mandi_rates_prompt(province, district, rates)}\n"
        f"{mandi_rate_instructions()}\n"
        f"{conversation_history_prompt(history)}\n"
        f"Farmer's note: {note or 'No note provided.'}"
    )
    part = types.Part.from_bytes(data=image_bytes, mime_type=image.content_type)
    fallback = diagnosis_fallback(output_language)
    diagnosis = validate_structured_response(
        generate_content([prompt, part], temperature=0.2, response_schema=Diagnosis),
        Diagnosis,
        fallback,
    )
    return diagnosis


@app.post("/api/planner")
def planner(payload: PlannerRequest) -> PlannerResponse:
    language_instructions = (
        "Write the entire plan in natural, simple Urdu using Urdu script, including section headings, "
        "table labels, and the caution. Keep all wording in Urdu script.\n"
        if payload.output_language == "ur"
        else "Write the entire plan in concise, clear English.\n"
    )
    section_format = (
        "snapshot_bullets: 2-3 short bullets for weather, mandi rate, and main action; use the exact "
        "supplied PKR per 40 kg rate and trend when available, otherwise say unavailable. "
        "action_steps: 3-4 crisp steps for sowing/current crop stage, water or spray, and fertilizer; "
        "each must be 1-2 short lines. Adjust irrigation to the selected source and only give broad, "
        "soil-test-dependent fertilizer guidance. "
        "schedule_and_cost_rows: 3-4 compact rows for major inputs, with short timing_or_qty values. "
        "In each est_cost_pkr value include an illustrative PKR-per-acre range and the selected acreage's "
        "whole-farm total; use broad ranges, avoid false precision, and note local-price dependence. "
        "caution_note: one short warning with dosage verification from the local Agriculture Extension Officer.\n"
        if payload.output_language == "en"
        else "snapshot_bullets میں موسم، منڈی کا نرخ، اور اہم کام کے لیے 2-3 مختصر نکات دیں؛ دستیاب ہو تو "
        "دی گئی فی 40 کلو قیمت اور رجحان بعینہٖ لکھیں، ورنہ نرخ غیر دستیاب کہیں۔ "
        "action_steps میں بوائی/موجودہ مرحلے، پانی یا اسپرے، اور کھاد کے 3-4 مختصر اقدامات دیں؛ ہر ایک 1-2 "
        "مختصر سطروں تک ہو۔ آبپاشی منتخب ذریعے کے مطابق رکھیں اور کھاد کی صرف مٹی کے ٹیسٹ پر مبنی عمومی رہنمائی دیں۔ "
        "schedule_and_cost_rows میں اہم ان پٹ کے 3-4 مختصر اندراجات اور وقت/مقدار دیں۔ ہر est_cost_pkr میں "
        "فی ایکڑ تخمینی حد اور منتخب رقبے کی پورے کھیت کی کل لاگت شامل کریں؛ وسیع حد دیں اور مقامی نرخ کی تصدیق کہیں۔ "
        "caution_note میں ایک مختصر تنبیہ اور محکمہ زراعت کے مقامی افسر سے مقدار کی تصدیق شامل کریں۔\n"
    )
    prompt = (
        "Create a practical Pakistani farm plan as the requested structured output. Keep every field "
        "short and scannable, with no more than 200 words total (never exceed 220). Follow the required "
        "field counts and instructions below. Never invent exact chemical doses. Ground weather and mandi references only in the "
        "supplied values; do not invent or alter them. Add one short caution including dosage verification "
        "with an Agriculture Extension Officer.\n"
        f"{section_format}"
        f"{language_instructions}"
        f"{context_prompt(payload.province, payload.district, payload.crop)}\n"
        f"{mandi_rates_prompt(payload.province, payload.district, payload.mandi_rates)}\n"
        f"{mandi_rate_instructions()}\n"
        f"{weather_prompt(payload.weather)}\n"
        f"Acreage: {payload.acreage:g}. Water source: {payload.water_source}.\n"
        f"{conversation_history_prompt(payload.conversation_history)}"
    )
    fallback = planner_fallback(payload.output_language)
    return validate_structured_response(
        generate_content(prompt, temperature=0.3, response_schema=PlannerResponse),
        PlannerResponse,
        fallback,
    )


class SPAStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            request_path = path.replace("\\", "/").lstrip("/")
            if (
                exc.status_code != 404
                or request_path == "api"
                or request_path.startswith("api/")
                or PurePosixPath(request_path).suffix
            ):
                raise
            return await super().get_response("index.html", scope)


frontend_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if frontend_dist.is_dir() and (frontend_dist / "index.html").is_file():
    app.mount("/", SPAStaticFiles(directory=frontend_dist, html=True), name="frontend")
