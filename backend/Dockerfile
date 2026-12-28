FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# Install FFmpeg, DejaVu fallback fonts, and curl for optional brand Google Fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    fonts-dejavu-core \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install Cormorant Garamond & DM Sans TTFs for Reels typography (falls back to DejaVu if unavailable)
RUN mkdir -p /usr/local/share/fonts/reels && \
    (curl -fsSL "https://raw.githubusercontent.com/google/fonts/main/ofl/cormorantgaramond/CormorantGaramond%5Bwght%5D.ttf" -o /usr/local/share/fonts/reels/CormorantGaramond-Bold.ttf || true) && \
    (curl -fsSL "https://raw.githubusercontent.com/google/fonts/main/ofl/cormorantgaramond/CormorantGaramond-Italic%5Bwght%5D.ttf" -o /usr/local/share/fonts/reels/CormorantGaramond-Italic.ttf || true) && \
    (curl -fsSL "https://raw.githubusercontent.com/google/fonts/main/ofl/dmsans/DMSans%5Bopsz%2Cwght%5D.ttf" -o /usr/local/share/fonts/reels/DMSans-Regular.ttf || true)

WORKDIR /app

COPY requirements.txt ./
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY . .

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
