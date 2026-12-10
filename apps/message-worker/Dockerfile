FROM node:26-alpine

WORKDIR /usr/src/app

COPY package*.json ./

# The lockfile, as in CI. The project's own Nest CLI runs the app: a global
# one would bring its own TypeScript and check the code with the wrong version.
RUN npm ci

COPY . .

# The Prisma client is generated code, not in git: generate it before the build.
RUN npx prisma generate
RUN npm run build

EXPOSE 4000

CMD ["npx", "nest", "start", "message-worker", "--watch"]
