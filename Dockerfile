# pi-researcher 纯后端工具链镜像：Node22 + Python/venv + XeLaTeX + Poppler。
# 仓库代码不打进镜像，运行时挂载到 /app。
# 加速器拉不动 node:22-bookworm 时，可用本地已有镜像做底座：
#   docker build --build-arg BASE_IMAGE=<本地镜像> -t pi-researcher-backend:1 .
ARG BASE_IMAGE=node:22-bookworm
FROM ${BASE_IMAGE}

ARG APT_MIRROR=mirrors.tuna.tsinghua.edu.cn
ARG NPM_REGISTRY=https://registry.npmmirror.com

RUN (sed -i "s|deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources 2>/dev/null || true) \
 && (sed -i "s|archive.ubuntu.com|${APT_MIRROR}|g;s|security.ubuntu.com|${APT_MIRROR}|g" /etc/apt/sources.list 2>/dev/null || true) \
 && apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-venv python3-pip \
      texlive-xetex texlive-lang-chinese texlive-fonts-recommended texlive-latex-extra \
      fonts-noto-cjk \
      poppler-utils curl git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN npm config set registry "${NPM_REGISTRY}"

WORKDIR /app
COPY docker/entrypoint.sh /usr/local/bin/pin-entrypoint.sh
RUN chmod +x /usr/local/bin/pin-entrypoint.sh

ENV API_HOST=0.0.0.0 \
    API_PORT=3001

EXPOSE 3001
ENTRYPOINT ["/usr/local/bin/pin-entrypoint.sh"]
