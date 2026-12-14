FROM node:20-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY data/catalog.json ./data/catalog.json

ENV PORT=8000
ENV APP_DATA_DIR=/tmp/product-recommend
EXPOSE 8000

CMD ["node", "src/server.js"]
