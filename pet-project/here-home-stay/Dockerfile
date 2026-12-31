# Homestay chat agent (Node >= 24 vì dùng node:sqlite có sẵn)
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev
COPY data/*.json ./data/
COPY docker-entrypoint.sh /usr/local/bin/homestay-entrypoint
RUN chmod +x /usr/local/bin/homestay-entrypoint
ENV NODE_ENV=production PORT=3200 DATABASE_PATH=/data/homestay.sqlite
COPY public ./public
COPY here-vt-crm ./here-vt-crm
EXPOSE 3200
ENTRYPOINT ["homestay-entrypoint"]
