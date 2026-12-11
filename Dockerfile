FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY index.js ./
COPY pages ./pages
COPY static ./static

# Secrets (.env, private.key) are supplied at runtime, never baked into the image
USER node
EXPOSE 3000
CMD ["node", "index.js"]
