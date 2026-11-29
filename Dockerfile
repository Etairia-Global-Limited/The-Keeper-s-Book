# ---------- build stage ----------
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---------- runtime stage ----------
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=4000 RUN_SERVER=true RSA_KEY_DIR=/app/keys

# Generate keys once at image build, before app code, so this layer stays cached across code changes
COPY generate-keys.js ./generate-keys.js
RUN mkdir -p /app/keys \
 && node generate-keys.js /app/keys \
 && chown -R node:node /app/keys \
 && chmod 700 /app/keys \
 && rm generate-keys.js

COPY package*.json ./
RUN npm ci --omit=dev
# Replace nexus-portal with the folder name under dist/
COPY --from=build /app/dist ./dist

USER node
EXPOSE 4000
CMD ["node", "dist/nexus-portal/server/server.mjs"]