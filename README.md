# Zarkhez AI — Smart Pakistani Farming Assistant

A voice-friendly React, TypeScript, and Tailwind application with a FastAPI backend. AI chat, image diagnosis, and farm planning use **Gemini `gemini-3.5-flash-lite`**.

## Requirements

- Node.js 18+ and npm
- Python 3.10+
- A Gemini API key available in the backend process as `GEMINI_API_KEY` (or `GOOGLE_API_KEY`)

Keep the key in your local `.env` or process environment; do not commit it. The backend reads environment variables from its process and does not print the key. If your `.env` variable has a different name, set `GEMINI_API_KEY` in the shell before starting the API.

## Run locally

From the project root:

```powershell
npm install
npm run build
```

In one PowerShell window, install and start the API:

```powershell
py -m venv .venv
.\.venv\Scripts\python -m pip install -r backend\requirements.txt
.\.venv\Scripts\python -m uvicorn backend.main:app --host 0.0.0.0 --port 8001
```

In another window, start the frontend:

```powershell
npm run dev
```

Open the Vite URL (normally `http://localhost:5173`). The Vite development proxy routes `/api` and `/health` to port 8001. FastAPI also permits the local Vite and preview origins through CORS.

To use a separately hosted API, set `VITE_API_URL` to its origin when building the frontend and set `FRONTEND_ORIGINS` for the backend to a comma-separated list of allowed origins.

## API

- `GET /health` — service status, configured model, and whether an API key is present (never returns the key).
- `POST /api/chat` — JSON: `{ "message", "province", "district", "crop", "weather" }`.
- `POST /api/diagnose` — image body (`image/jpeg`, `image/png`, or `image/webp`); optional farm context headers: `X-Farm-Province`, `X-Farm-District`, `X-Farm-Crop`. Maximum upload size is 10 MB.
- `POST /api/planner` — JSON: `{ "province", "district", "crop", "acreage", "water_source", "weather" }`.

The frontend displays a Pakistan Standard Time clock and fetches current conditions from Open-Meteo. It resolves the selected district with the Open-Meteo Geocoding API, falls back to the province capital if the district is not found, and refreshes weather every 15 minutes. A successful snapshot (location, observation time, temperature, humidity, wind speed, and condition) is included in chat and planner requests; if weather is unavailable, the assistant is told not to infer current conditions.

The browser's built-in speech recognition is used for microphone input. Browser support and microphone permission are required. Chemical advice is intentionally cautious and directs farmers to confirm product selection and exact dosage with their local Agriculture Extension Officer.
