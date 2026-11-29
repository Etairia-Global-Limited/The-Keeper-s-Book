# ---------- build stage ----------
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .

RUN node generate-key.js /tmp/build-keys \
 && RSA_KEY_DIR=/tmp/build-keys npm run build

# ---------- runtime stage ----------
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=4000 RUN_SERVER=true RSA_KEY_DIR=/app/keys

COPY generate-key.js ./generate-key.js
RUN mkdir -p /app/keys \
 && node generate-key.js /app/keys \
 && chown -R node:node /app/keys \
 && chmod 700 /app/keys \
 && rm generate-key.js

COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist

USER node
EXPOSE 4000
CMD ["node", "dist/nexus-portal/server/server.mjs"]