FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8000 DB_PATH=/data/vibrant.db
WORKDIR /app
COPY index.html manifest.webmanifest sw.js icon.svg api-config.js ./
COPY backend ./backend
RUN mkdir -p /data
EXPOSE 8000
CMD ["python3", "backend/server.py"]
