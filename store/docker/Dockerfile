# Test store only. The agent runs on the host against local Chrome (M5 adds a browser container).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src/store ./src/store
COPY store/seed ./store/seed
ENV STORE_HOST=0.0.0.0 STORE_PORT=4100
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- http://127.0.0.1:4100/healthz || exit 1
CMD ["npx", "tsx", "src/store/main.ts"]
