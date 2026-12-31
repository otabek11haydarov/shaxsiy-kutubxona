# Shaxsiy Kutubxona

O'zbek tilidagi shaxsiy mutolaa kundaligi, yillik choraklik reja (Q1–Q4), global kitob katalogi (`pg_trgm` qidiruv + Google Books / Open Library) va Google OAuth 2.0 bilan himoyalangan full-stack ilova.

## Texnologiyalar
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Recharts, `@react-oauth/google`
- **Backend:** FastAPI, SQLAlchemy 2.0 (async + `asyncpg`), Alembic, `google-auth`, `PyJWT` (`HttpOnly` cookie)
- **Ma'lumotlar bazasi & Storage:** Supabase PostgreSQL 17 (`pg_trgm`) + Supabase Storage (`book-covers`)
- **Deploy:** Frontend — Vercel (`vercel.json` orqali `/api/:path*` proxy), Backend — Render (`https://shaxsiy-kutubxona-api-docker.onrender.com`)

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

Backend Render da (`https://shaxsiy-kutubxona-api-docker.onrender.com`) ishlaydi, [vercel.json](./vercel.json) esa barcha `/api/:path*` so'rovlarini birinchi tomon (same-origin) proxy sifatida Render ga yo'naltiradi — shu sabab `HttpOnly; Secure; SameSite=Lax` cookie sessiyasi barcha brauzerlarda (shu jumladan Safari/iOS) muammosiz ishlaydi.

1. [vercel.com](https://vercel.com) → **Add New Project** → **`shaxsiy-kutubxona`** repozitoriyasini tanlang (`main` branch).
2. Vercel **Environment Variables** bo'limiga faqat quyidagini qo'shing:
   - `VITE_GOOGLE_CLIENT_ID` — Google Cloud OAuth 2.0 Web Client ID
   - *(Eslatma: `VITE_API_URL` qo'shish shart emas — productionda avtomatik `/api/v1` ishlatiladi va `vercel.json` uni Render ga uzatadi.)*
3. Render backend **Environment Variables** da `COOKIE_SECURE=true`, `ALLOW_ONLY_GMAIL=true`, `ADMIN_EMAILS=<your-admin>@gmail.com`, `SUPER_ADMIN_EMAIL=<your-super-admin>@gmail.com`, `GOOGLE_CLIENT_ID`, `JWT_SECRET_KEY`, `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET=book-covers`, `IG_USER_ID`, `IG_ACCESS_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID`, `GEMINI_API_KEY` va `CORS_ORIGINS=https://<loyihangiz>.vercel.app` sozlangan bo'lishi kerak.
4. Deploy tugagach, berilgan `https://<loyihangiz>.vercel.app` manzilini **Google Cloud Console → Credentials → OAuth 2.0 Client ID → Authorized JavaScript origins** ro'yxatiga qo'shib saqlang.
