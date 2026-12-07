# syntax=docker/dockerfile:1
# One image: Spring Boot serves the React SPA. Build from the repo root:  docker build -t cinefilm .
# linux/amd64 only (both Macs are Intel).

# --- 1. SPA ---------------------------------------------------------------------------------------------------------
FROM node:24-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
# --ignore-scripts: no dependency's install script runs while the image is built (none is needed on Linux).
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts
COPY frontend/ ./
RUN npm run build

# --- 2. Jar (SPA copied into Spring's static resources) --------------------------------------------------------------
FROM eclipse-temurin:25-jdk AS build
WORKDIR /build
COPY backend/ ./
COPY --from=web /web/dist/ src/main/resources/static/
# The image has no .git, so write the same git.properties the git-commit-id plugin writes in dev/CI from the build arg:
# /actuator/info then reports git.commit.id.full (the deploy smoke compares it with the tag's commit). The plugin does
# nothing without a .git directory, so it does not overwrite this. An empty arg (a plain local `docker build .`) skips it.
ARG GIT_COMMIT_SHA=
RUN if [ -n "$GIT_COMMIT_SHA" ]; then \
      printf '%s' "$GIT_COMMIT_SHA" | grep -qE '^[0-9a-f]{40}$' || { echo "GIT_COMMIT_SHA must be a 40-hex commit"; exit 1; }; \
      printf 'git.commit.id.full=%s\ngit.commit.id.abbrev=%s\n' "$GIT_COMMIT_SHA" "$(printf '%s' "$GIT_COMMIT_SHA" | cut -c1-7)" \
        > src/main/resources/git.properties; \
    fi
# Tests, coverage and SpotBugs are CI's job (ci.yml); this stage only packages.
RUN --mount=type=cache,target=/root/.m2 chmod +x mvnw && ./mvnw -B --no-transfer-progress -DskipTests package \
    && cp target/cinefilm-*.jar /build/app.jar

# --- 3. Speech map maker: a venv of hash-pinned wheels and the pinned `tiny` model --------------------------------------
# Same base as the runtime stage, so the venv's python (a symlink to /usr/bin/python3) is the runtime's own. The wheels
# are Linux x86_64 cp312 only; `--require-hashes --no-deps` installs exactly the locked files and nothing else. The
# build needs the network (PyPI, Hugging Face); the image never does at run time.
FROM eclipse-temurin:25-jre AS speechmap
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    python3 --version | grep -qE '^Python 3\.12\.'; \
    python3 -m venv /app/speechmap/venv
COPY scripts/speechmap/requirements.lock /tmp/requirements.lock
RUN set -eux; \
    /app/speechmap/venv/bin/python -m pip install --no-cache-dir --require-hashes --no-deps --only-binary=:all: \
        -r /tmp/requirements.lock; \
    /app/speechmap/venv/bin/python -m pip check; \
    rm -f /tmp/requirements.lock
# The tiny model at a pinned Hugging Face revision; each file's SHA-256 is checked and a mismatch stops the build.
RUN set -eux; \
    rev=d90ca5fe260221311c53c58e660288d3deb8d356; \
    dest=/app/speechmap/models/tiny; \
    mkdir -p "$dest"; \
    fetch() { \
      curl -fL --retry 3 -sS -o "$dest/$1" "https://huggingface.co/Systran/faster-whisper-tiny/resolve/$rev/$1"; \
      echo "$2  $dest/$1" | sha256sum -c - || { echo "SHA-256 MISMATCH for tiny/$1: refusing to continue" >&2; exit 1; }; \
    }; \
    fetch model.bin dcb76c6586fc06cbdac6dd21f14cfd129cc4cdd9dce19bf4ffa62e59cbe6e6d1; \
    fetch config.json a73a28cdfe1c43ccc7202fa333d1f89c202477271407ae9a7f19afa52039cac8; \
    fetch tokenizer.json fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab; \
    fetch vocabulary.txt 34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913
COPY scripts/speechmap/speech_map.py /app/speechmap/speech_map.py
# Root owns everything and nothing is writable: readable (and the venv runnable) by uid 1001.
RUN set -eux; chown -R root:root /app/speechmap; chmod -R go-w,a+rX /app/speechmap

# --- 4. Runtime: Ubuntu (noble) JRE, with ffmpeg/ffprobe and the legacy Intel VAAPI driver for later phases ---------
FROM eclipse-temurin:25-jre
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl tzdata ffmpeg i965-va-driver vainfo python3 \
    && rm -rf /var/lib/apt/lists/* \
    && python3 --version | grep -qE '^Python 3\.12\.' \
    && groupadd -g 1001 cinefilm \
    && useradd -u 1001 -g 1001 -r -M -s /usr/sbin/nologin cinefilm \
    && mkdir -p /app/logs /app/cache \
    && chown -R cinefilm:cinefilm /app

ENV TZ=Europe/London \
    SPRING_PROFILES_ACTIVE=prod

ARG APP_VERSION=dev
ARG GIT_COMMIT_SHA=
LABEL org.opencontainers.image.source="https://github.com/gregochr/cinefilm" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
ENV APP_VERSION=${APP_VERSION}

WORKDIR /app
COPY --from=build --chown=cinefilm:cinefilm /build/app.jar app.jar
# The speech map maker (run by the backend as a child process from D2b on): root-owned, read-only to uid 1001.
COPY --from=speechmap /app/speechmap /app/speechmap
USER cinefilm
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -fsS http://localhost:8080/actuator/health/container >/dev/null || exit 1

ENTRYPOINT ["java", "-jar", "/app/app.jar"]
