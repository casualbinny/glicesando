# Deploying Glicesando for Free (Public Launch + Ko-fi)

Because browser tab-audio capture (`getDisplayMedia`) requires **HTTPS** outside `localhost` and multiplayer uses persistent **WebSockets**, the best **$0 (no credit card)** public setup is:

- **Frontend:** Cloudflare Pages or Vercel (instant global CDN, Solo loads immediately 24/7)
- **Multiplayer Relay:** Render Free Web Service (750 free hours/month, no per-message limits)

*(You can also run everything on Render alone as a single service — `server/index.ts` automatically serves `dist/` alongside `/ws` and `/health`.)*

---

## Step 1: Push Your Repo to GitHub
```bash
git init
git add .
git commit -m "Initial Glicesando release"
# Push to a GitHub repository
```

---

## Step 2: Deploy the WebSocket Server on Render (Free)
1. Sign in to [render.com](https://render.com) with GitHub (no credit card needed).
2. Click **New → Blueprint** (it auto-detects `render.yaml`) — or **New → Web Service** with:
   - **Runtime:** Node
   - **Build Command:** `npm ci && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
   - **Plan:** Free
3. Copy your deployed Render URL, e.g. `https://glicesando-relay.onrender.com`.
4. Verify `https://glicesando-relay.onrender.com/health` returns `{"status":"ok","rooms":0}`.

> **Free-tier sleep note:** Render Free spins down after 15 minutes of inactivity. Glicesando automatically pre-warms `/health` as soon as a player clicks **MULTIPLAYER** (or opens an invite link) and displays a `"Waking up multiplayer server..."` banner while retrying cleanly.

---

## Step 3: Deploy the Frontend on Cloudflare Pages or Vercel (Free)

### Option A: Cloudflare Pages (Recommended)
1. Sign in to [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages → Create → Pages → Connect to Git**.
2. Settings:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Add **Environment Variables**:
   - `VITE_WS_URL` = `https://glicesando-relay.onrender.com`
   - `VITE_KOFI_URL` = `https://ko-fi.com/yourhandle` *(optional — enables the Ko-fi button on Home & Settings)*
4. Deploy!

### Option B: Vercel
1. Sign in to [vercel.com](https://vercel.com) → **Add New Project** → select your GitHub repo.
2. Vite is auto-detected (`npm run build`, output `dist`).
3. Add **Environment Variables**:
   - `VITE_WS_URL` = `https://glicesando-relay.onrender.com`
   - `VITE_KOFI_URL` = `https://ko-fi.com/yourhandle` *(optional)*
4. Deploy!

---

## Step 4: Monetize with Ko-fi
1. Create a page at [ko-fi.com](https://ko-fi.com) and link PayPal or Stripe (0% Ko-fi platform fee on one-time tips).
2. Set `VITE_KOFI_URL=https://ko-fi.com/yourhandle` in your frontend host's environment variables and redeploy.
3. A **Support on Ko-fi ☕** button will automatically appear on the Home screen and inside the Settings/Pause modal.

---

## Upgrading Later (When Traffic Grows)
Once Ko-fi tips cover ~$5–$7/mo:
- Upgrade the Render service from Free → **Starter ($7/mo)** for instant zero-sleep multiplayer 24/7, or
- Migrate `server/RoomController.ts` onto **Cloudflare Workers + Durable Objects ($5/mo)** for global edge scaling.
