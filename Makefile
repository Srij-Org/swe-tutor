.PHONY: setup build run dev test test-ui test-live lint check stop launcher

# The tools scripts/install.sh downloads, for anyone without their own uv, Node or pnpm.
export PATH := $(PATH):$(CURDIR)/.tools/bin:$(CURDIR)/.tools/node/bin:$(CURDIR)/.tools/pnpm/node_modules/.bin

setup:
	@extra=; if grep -qx ml .tools/extras 2>/dev/null; then extra="--extra ml"; fi; uv sync $$extra
	pnpm -C frontend install
	pnpm -C frontend build

build:
	pnpm -C frontend build

# Builds the frontend first if it has never been built.
run:
	@test -f frontend/dist/index.html || pnpm -C frontend build
	uv run tutor

# API with auto-reload on :8765 plus the Vite dev server on :5173 (open that one).
dev:
	@trap 'kill 0' EXIT; uv run tutor --no-browser --reload & pnpm -C frontend dev

# Backend (pytest) and frontend (vitest) tests: fast and offline.
test:
	uv run pytest
	pnpm -C frontend test

# The browser tests (frontend/e2e/), in this computer's Chrome: a fresh build over a made-up learner, never your data.
test-ui:
	pnpm -C frontend exec playwright test

test-live:
	uv run pytest -m live -v --tb=short

lint:
	uv run ruff check src tests scripts
	pnpm -C frontend exec tsc -b
	pnpm -C frontend exec oxlint --quiet

check: lint test

stop:
	@pkill -if "$(CURDIR)/.venv/bin/tutor" && echo "Personal Tutor stopped." || echo "Personal Tutor isn't running."

launcher:
	bash scripts/make_launcher.sh
