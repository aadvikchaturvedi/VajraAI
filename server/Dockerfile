FROM node:20-bookworm-slim
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/migrations ./migrations
COPY server/src ./src
COPY contracts /contracts
ENV CONTRACTS_DIR=/contracts
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
