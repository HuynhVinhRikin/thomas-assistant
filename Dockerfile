# Thomas Platform (landing cá nhân + API + trang /platform). Dependency duy nhất: @anthropic-ai/sdk (cho backend Anthropic).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js cli.js index.html login.html platform.html ./
COPY lib ./lib
COPY assets ./assets
COPY img ./img
COPY data/faq.json ./data/faq.json
COPY docker/platform-entrypoint.sh /usr/local/bin/platform-entrypoint
RUN chmod +x /usr/local/bin/platform-entrypoint
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
ENTRYPOINT ["platform-entrypoint"]
