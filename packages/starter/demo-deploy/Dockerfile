FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install --no-save --ignore-scripts pg@8.23.1
COPY output ./.output
ENV HOST=0.0.0.0 PORT=8080 NODE_ENV=production
CMD ["node", ".output/server/index.mjs"]
