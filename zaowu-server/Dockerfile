FROM node:22-alpine
WORKDIR /app
COPY zaowu-server/package.json ./package.json
RUN npm install --omit=dev
COPY shared ./shared
COPY zaowu-server/server.js ./server.js
ENV PORT=19620
ENV ZAOWU_ROOM_CODE=ZW-TEAM
ENV ZAOWU_DATA_DIR=/app/data
VOLUME ["/app/data"]
EXPOSE 19620
CMD ["node", "server.js"]
