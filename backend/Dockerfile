FROM python:3.12-slim AS runtime

WORKDIR /app

# ffmpeg — переупаковать записи встреч из браузера (длительность и перемотка), без перекодирования.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV PYTHONUNBUFFERED=1
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

FROM golang:1.26.8-bookworm AS track-build
WORKDIR /src
COPY --from=recorder go.mod go.sum ./
RUN go mod download
COPY --from=recorder *.go ./
RUN CGO_ENABLED=0 go build -trimpath -o /quazar-track-recorder .

FROM runtime AS with-track-recorder
COPY --from=track-build /quazar-track-recorder /usr/local/bin/quazar-track-recorder
COPY --from=recorder prepare.py requirements-vad.txt /opt/quazar-track-recorder/
RUN pip install --no-cache-dir -r /opt/quazar-track-recorder/requirements-vad.txt

FROM runtime AS default
