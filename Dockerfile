# Erst alles bauen: Abhängigkeiten installieren und das Frontend bündeln
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

# Zur Laufzeit nur das Nötigste mitnehmen, ohne Entwicklungswerkzeuge
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
# package.json gehört dazu: In ihm steht "type": "module", ohne das der Server nicht liefe
COPY --from=build /app/package.json ./package.json
# Dagegen steht in build.json der Stand (Nummer des Commits), den das Programm beim Start
# und in der Zustandsprüfung nennt (server/version.js)
COPY --from=build /app/build.json ./build.json
COPY --from=build /app/server ./server
COPY --from=build /app/public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3005
CMD ["node", "server/index.js"]
