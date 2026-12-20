FROM node:22-alpine
WORKDIR /app
COPY zaowu-server/package.json ./package.json
RUN npm install --omit=dev
COPY shared ./shared
COPY zaowu-server/auth-sso.js ./auth-sso.js
COPY zaowu-server/server.js ./server.js
ENV PORT=19620
ENV HOST=0.0.0.0
ENV ZAOWU_ROOM_CODE=""
ENV ZAOWU_DATA_DIR=/app/data
ENV TLS_ENABLED=0
VOLUME ["/app/data"]
EXPOSE 19620
CMD ["node", "server.js"]
