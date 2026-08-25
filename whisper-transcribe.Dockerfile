# Railway `whisper-transcribe` service: a self-hosted whisper.cpp server,
# replacing the OpenAI Whisper API dependency. Same "this service needs a
# custom Dockerfile, not Railpack" pattern as backup.Dockerfile — but bound
# to it differently: this service points at this file via the service
# config field build.dockerfilePath, not the RAILWAY_DOCKERFILE_PATH
# variable backup.Dockerfile uses. See AGENTS.md's "Traps that cost hours".
#
# Built and run locally to verify before this was committed — see
# docs/superpowers/plans/2026-08-24-self-hosted-whisper.md for what that
# caught. Two things NOT to "simplify" away if you touch this file:
#
# 1. Runtime stage copies the whole build/bin/ dir, not just the
#    whisper-server binary. whisper-server dynamically links libwhisper.so
#    and libggml*.so — binary-only copies fail at container start with
#    "error while loading shared libraries".
# 2. -DGGML_NATIVE=OFF is required. Without it, ggml's CPU backend builds
#    with -march=native, baking in the BUILD machine's exact instruction
#    set. If Railway's build and runtime hosts ever differ in CPU
#    generation, that binary SIGILLs at runtime. OFF falls back to a fixed
#    SSE4.2/AVX/AVX2/FMA/BMI2/F16C baseline instead — present on
#    essentially any cloud x86_64 host, and still fast.
#
# --convert (below) shells out to the `ffmpeg` CLI via std::system() at
# request time — confirmed by reading whisper.cpp's server.cpp directly,
# not assumed from docs. It has nothing to do with the separate
# WHISPER_COMMON_FFMPEG cmake flag (a different, in-process libav* decode
# path this Dockerfile does NOT use). Without ffmpeg installed in this
# runtime stage, whisper-server checks for it at startup and calls a clean
# exit(0) — not a crash — if it's missing. A container that "ran fine and
# immediately stopped" on this service means: ffmpeg isn't in the image.

FROM debian:bookworm-slim AS build
WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake git ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

# Pinned to a specific release tag for reproducibility, not a moving branch.
RUN git clone --depth 1 --branch b4938 https://github.com/ggml-org/whisper.cpp.git .

RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF \
    && cmake --build build -j --config Release --target whisper-server

# Baked into the image at build time (not fetched at container start) —
# avoids a cold-start network dependency on every deploy, same reasoning
# backup.Dockerfile applies to its one-time setup.
RUN ./models/download-ggml-model.sh base ./models

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /build/build/bin/ /app/bin/
COPY --from=build /build/models/ggml-base.bin /app/models/ggml-base.bin
ENV LD_LIBRARY_PATH=/app/bin

EXPOSE 8080
CMD ["/app/bin/whisper-server", "--host", "::", "--port", "8080", "--convert", "-m", "/app/models/ggml-base.bin"]
