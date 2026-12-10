# Build from the repository root, so the image also gets the knowledge base:
#   docker build -f apps/assistant/Dockerfile .
FROM python:3.14-slim

COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

# Same layout as the repository: config.py finds knowledge-base/ two levels up.
WORKDIR /app/apps/assistant

# Dependencies first, so a code change does not reinstall them.
COPY apps/assistant/pyproject.toml apps/assistant/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project

COPY apps/assistant/ ./
COPY knowledge-base/ /app/knowledge-base/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev

ENV PATH="/app/apps/assistant/.venv/bin:$PATH"

RUN useradd --create-home --uid 10001 assistant
USER assistant

# Load the knowledge base once with: docker compose run --rm assistant-worker assistant-ingest
CMD ["assistant-worker"]
