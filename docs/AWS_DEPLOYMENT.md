# Krikbuzz Live — AWS EC2 Deployment Guide

The currently deployed application uses Vercel projects:

- Frontend: `https://web-roan-sigma-18.vercel.app`
- API: `https://krikbuzz-api-five.vercel.app`
- Database: Neon PostgreSQL

This guide is for the alternative always-on AWS EC2/Docker deployment.

This guide deploys the **always-on backend** (2× Node/Express/WebSocket instances + PostgreSQL 16 + Redis 7 + Caddy auto-HTTPS/`wss://`) on **one AWS EC2 instance** — so WebSockets and the 2.5s `demo` simulator never sleep.

---

## Step 1 — Launch an AWS EC2 Instance
1. Go to **AWS Console → EC2 → Launch Instance**.
2. Choose **Ubuntu 24.04 LTS** (`x86_64`).
3. Instance type: **`t3.small`** (recommended for smooth Docker builds) or **`t3.micro`** (free-tier eligible; add a 2 GB swap file below).
4. **Security Group inbound rules:**
   - `SSH` (`22`) — My IP only
   - `HTTP` (`80`) — `0.0.0.0/0` (for Let's Encrypt certificate challenge)
   - `HTTPS` (`443`) — `0.0.0.0/0` (serves `https://` REST API & `wss://` WebSockets)
   - *Do **not** open ports `5432`, `6379`, `4000`, or `4001` publicly — they stay private inside Docker!*
5. Allocate/attach an **Elastic IP** and point a DNS `A` record (e.g., `api.your-domain.com`) to that IP.

---

## Step 2 — Install Docker & Clone the Repo on EC2
```bash
sudo apt update && sudo apt install -y git curl
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
newgrp docker

# (Optional for t3.micro 1 GB RAM: add 2 GB swap)
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

git clone https://github.com/CHANDAN-KUMAR-MOHANTY/India_AiOpen.git
cd India_AiOpen
```

---

## Step 3 — Configure `.env.prod` & Start the Stack
```bash
cp .env.prod.example .env.prod
nano .env.prod
```
Generate strong secrets:
```bash
openssl rand -base64 48   # paste into JWT_SECRET
openssl rand -base64 24   # paste into POSTGRES_PASSWORD
openssl rand -base64 18   # paste into ADMIN_PASSWORD
```
Set `API_DOMAIN=api.your-domain.com` and `CORS_ORIGIN=https://krikbuzz-live-topaz.vercel.app`.

Then launch all 5 containers (`postgres`, `redis`, `api-1`, `api-2`, `caddy`):
```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```

Verify status & health:
```bash
docker compose -f docker-compose.prod.yml ps
curl https://api.your-domain.com/api/health
# Expected: {"status":"ok"}
curl https://api.your-domain.com/api/matches/demo/balls?since=0 | head -c 300
```

---

## Step 4 — Connect Vercel Frontend to Your Live AWS Backend
In **Vercel Dashboard → `krikbuzz-live` → Settings → Environment Variables** (or tell me the URL and I'll set it via MCP!):
- `NEXT_PUBLIC_API_URL` = `https://api.your-domain.com`
- `NEXT_PUBLIC_WS_URL` = `wss://api.your-domain.com/ws`

Trigger a **Redeploy** on Vercel (because `NEXT_PUBLIC_*` variables are baked in at build time).

---

## Step 5 — Useful Day-2 Ops Commands
```bash
# Live logs
docker compose -f docker-compose.prod.yml logs -f api-1 api-2 caddy

# Pull updates from GitHub & rolling rebuild
git pull origin main
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build

# Check Redis Pub/Sub & PostgreSQL tables
docker exec -it krikbuzz-prod-postgres psql -U krikbuzz -d krikbuzz_live -c "SELECT * FROM v_match_scoreboard;"
docker exec -it krikbuzz-prod-redis redis-cli ping
```
