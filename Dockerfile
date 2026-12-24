FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY lib ./lib
COPY public ./public
# ALLOW_FROM is Home Assistant's ingress proxy, which handles the login.
ENV PORT=8099 DATA_DIR=/config OPTIONS_FILE=/data/options.json ALLOW_FROM=172.30.32.2
CMD ["node", "server.js"]
