# syntax=docker/dockerfile:1
# Приложение расписания ОГУ: статика PWA + прокси к osu.ru + push-рассылка.
#
# Сборка:  docker build -t osu-schedule .
# Запуск:  docker run -d --name osu-schedule -p 8080:8080 \
#            -v osu_state:/app/state -v osu_cache:/app/.cache osu-schedule
#
# /app/state — VAPID-ключи и подписки: без тома они теряются при пересоздании
# контейнера, и все уведомления у людей отваливаются.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    VAPID_SUBJECT=mailto:post@mail.osu.ru

COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.mjs ./
COPY server ./server
COPY scraper ./scraper
COPY web ./web

# каталоги, в которые пишет сервис, должны принадлежать непривилегированному пользователю
RUN mkdir -p /app/state /app/.cache && chown -R node:node /app/state /app/.cache

USER node
EXPOSE 8080
VOLUME ["/app/state", "/app/.cache"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

CMD ["node", "server.mjs"]
