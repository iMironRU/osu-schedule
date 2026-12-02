# Приложение + прокси к osu.ru одним контейнером.
# Сборка:  docker build -t osu-schedule .
# Запуск:  docker run -d --name osu-schedule -p 5173:5173 -v osu_cache:/app/.cache osu-schedule
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=5173

COPY server.mjs package.json ./
COPY web ./web

# справочники уже лежат в web/data (пересобираются отдельно: npm run data)
EXPOSE 5173

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:5173/api/health || exit 1

CMD ["node", "server.mjs"]
