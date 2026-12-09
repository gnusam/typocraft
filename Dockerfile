# Image de dev : Node + Rust + dépendances Linux de Tauri 2 (mêmes paquets que .github/workflows/ci.yml).
# Base bookworm : sa glibc est plus ancienne que celle des distributions courantes, le binaire produit tourne donc sur l'hôte.
# Aucun COPY : le dépôt est monté par compose.yml.
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl file pkg-config mold \
      libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH
# mold : le link du binaire debug (près de 400 Mo) est la part dominante d'un build ; limité à cette image, la CI et Windows/macOS gardent leur linker.
ENV RUSTFLAGS="-C link-arg=-fuse-ld=mold"
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable -c clippy -c rustfmt

# Les volumes de cache héritent du propriétaire de ces dossiers (node = uid 1000).
RUN mkdir -p /usr/local/cargo/registry /home/node/.npm && chown -R node:node /usr/local/cargo /home/node/.npm

# Tests de bout en bout (web/e2e) : écran X virtuel, i3 comme sur le poste, vraies frappes par xdotool.
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth i3-wm xdotool x11-utils x11-xserver-utils imagemagick dbus dbus-x11 \
      libgl1-mesa-dri fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

USER node
WORKDIR /app
