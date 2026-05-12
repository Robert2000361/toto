# ── Stage 1: dependency builder ────────────────────────────────────────────────
# استخدام نسخة Alpine لتقليل الحجم وتسريع التحميل
FROM python:3.12-alpine AS deps

# تثبيت الأدوات اللازمة لبناء المكتبات (مثل psycopg2 أو المكتبات التي تحتاج C compiler)
RUN apk add --no-cache \
    build-base \
    postgresql-dev \
    gcc \
    curl \
    musl-dev \
    libffi-dev

WORKDIR /build

COPY requirements.txt .

# تحديث pip وتثبيت المكتبات في مسار المستخدم
RUN pip install --upgrade pip && \
    pip install --no-cache-dir --user -r requirements.txt

# ── Stage 2: production image ──────────────────────────────────────────────────
FROM python:3.12-alpine AS production

WORKDIR /app

# تثبيت مكتبات التشغيل الضرورية فقط (Runtime deps) 
# libpq ضرورية لتشغيل PostgreSQL مع بايثون
RUN apk add --no-cache \
    libpq \
    curl

# نسخ المكتبات التي تم بناؤها من مرحلة الـ deps
COPY --from=deps /root/.local /root/.local

# إعدادات البيئة
ENV PATH=/root/.local/bin:$PATH
ENV PYTHONPATH=/app
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

# نسخ ملفات المشروع
COPY . .

# إنشاء المجلدات اللازمة
RUN mkdir -p logs models

EXPOSE 8000

# أمر التشغيل
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]