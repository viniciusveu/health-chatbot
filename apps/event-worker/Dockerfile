FROM node:22-alpine

WORKDIR /usr/src/app

COPY package*.json ./

RUN npm install
RUN npm install @nestjs/cli --global 

COPY . .

# The Prisma client is generated code: build it for this image (Alpine).
RUN npx prisma generate
RUN npm run build

EXPOSE 3000

CMD [ "nest", "start", "event-worker", "--watch" ]