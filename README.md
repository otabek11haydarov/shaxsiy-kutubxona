# Shaxsiy Kutubxona

O'zbek tilidagi shaxsiy mutolaa kundaligi, yillik choraklik reja (Q1–Q4), global kitob katalogi (`pg_trgm` qidiruv + Google Books / Open Library) va Google OAuth 2.0 bilan himoyalangan full-stack ilova.

## Texnologiyalar
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Recharts, `@react-oauth/google`
- **Backend:** FastAPI, SQLAlchemy 2.0 (async + `asyncpg`), Alembic, `google-auth`, `PyJWT` (`HttpOnly` cookie)
- **Ma'lumotlar bazasi & Storage:** Supabase PostgreSQL 17 (`pg_trgm`) + Supabase Storage (`book-covers`)
- **Deploy:** Vercel (Vite SPA + `api/index.py` Python Serverless Function bitta domenda)

## Mahalliy ishga tushirish (Local Dev)

### 1. Backend
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
Copy-Item .env.example .env
# .env fayliga Supabase DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GOOGLE_CLIENT_ID va JWT_SECRET_KEY kiriting
.\.venv\Scripts\alembic.exe upgrade head
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload
```

### 2. Frontend
```powershell
npm install
Copy-Item .env.example .env
# .env fayliga VITE_GOOGLE_CLIENT_ID kiriting
npm run dev
```

## Vercel ga `main` branchdan yuklash (Deploy)

Loyiha [vercel.json](./vercel.json), [api/index.py](./api/index.py) va ildiz [requirements.txt](./requirements.txt) orqali **frontend va FastAPI backendni bitta HTTPS domenda** ishlatishga tayyorlangan (bu `HttpOnly; SameSite=Lax; Secure` cookie sessiyasi barcha brauzerlarda muammosiz ishlashini ta'minlaydi).

1. [vercel.com](https://vercel.com) → **Add New Project** → **`shaxsiy-kutubxona`** repozitoriyasini tanlang (`main` branch).
2. **Environment Variables** bo'limiga quyidagilarni qo'shing (Production & Preview):
   - `DATABASE_URL` — Supabase IPv4 Transaction Pooler URI (`:6543`)
   - `SUPABASE_URL` — `https://<project-ref>.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` — Supabase secret key
   - `SUPABASE_STORAGE_BUCKET` — `book-covers`
   - `GOOGLE_CLIENT_ID` — Google Cloud OAuth 2.0 Web Client ID
   - `VITE_GOOGLE_CLIENT_ID` — Xuddi shu Google Cloud OAuth 2.0 Web Client ID
   - `JWT_SECRET_KEY` — 64 belgili maxfiy hex kalit
   - `ALLOW_ONLY_GMAIL` — `true`
   - `COOKIE_SECURE` — `true` *(Vercel `VERCEL=1` muhitida avtomatik `Secure; HttpOnly; SameSite=Lax`, tashqi HTTPS FastAPI serverida `COOKIE_SECURE=true` bo'lganda esa avtomatik `Secure; HttpOnly; SameSite=None` ishlatiladi)*
   - `CORS_ORIGINS` — `https://<loyihangiz>.vercel.app` *(`https://shaxsiy-kutubxona*.vercel.app` hamda `VERCEL_URL` / `VERCEL_PROJECT_PRODUCTION_URL` avtomatik ruxsat etilgan)*
   - *(Eslatma: `VITE_API_URL` kiritilmasa, productionda avtomatik `/api/v1` ishlatiladi.)*
3. **Deploy** bosing va tayyor bo'lgan `https://<loyiha>.vercel.app` manzilini **Google Cloud Console → Credentials → OAuth 2.0 Client ID → Authorized JavaScript origins** ro'yxatiga qo'shib saqlang.
