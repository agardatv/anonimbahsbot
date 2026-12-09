# ⚔️ Anonim Bahs Arenasi (Node.js 24.21.0+ & MongoDB)

**Node.js 24.21.0+** va **MongoDB** (`mongodb@^6.15.0`) uchun zamonaviy `async/await`, native `fetch()`, `AbortSignal.timeout`, `telegraf@^4.16.3`, `ws@^8.18.0` va `express@^4.21.2` asosida yozilgan.

## 🍃 MongoDB va Localhost'da ishga tushirish

1. `.env` faylini sozlang:
```env
BOT_TOKEN=123456789:ABCdefGHIjklMNOpqrsTUVwxyz
ADMIN_IDS=123456789
AI_PROVIDER=gemini
AI_API_KEY=your_api_key
WEBAPP_PORT=3000
WEBAPP_URL=http://localhost:3000
DEV_MODE=true
MONGODB_URI=mongodb://127.0.0.1:27017/anonim_bahs_arenasi
# Ixtiyoriy: agar URI ichida baza nomi bo'lmasa:
MONGODB_DB_NAME=
# Ixtiyoriy WebRTC TURN server (4G/5G NAT ortidan Voice Chat uchun):
TURN_URL=
TURN_USERNAME=
TURN_CREDENTIAL=
```
*(MongoDB Atlas uchun `MONGODB_URI=mongodb+srv://<user>:<password>@cluster.mongodb.net/anonim_bahs_arenasi?retryWrites=true&w=majority` ko'rinishida kiriting.)*

2. Bog'liqliklarni o'rnating va ishga tushiring:
```bash
npm install
npm start
```
3. Telegram guruhida `/newdebate` (yoki `/bahs`) bering.
4. O'yinchi(lar) `👍 FOR` yoki `👎 AGAINST` ga qo'shilgach, `DEV_MODE=true` rejimida admin **⚡ Test uchun boshlash (Admin)** tugmasini bosib 1–2 kishi bilan ham boshlashi mumkin.
5. Bot har bir o'yinchining shaxsiy chatiga (DM) tayyor `http://localhost:3000/?matchId=...&devUserId=...` havolasini yuboradi (`DEV_MODE` faqat `localhost` / `127.0.0.1` dan ruxsat etiladi).

## 🎯 Kunlik vazifa (Daily Quest)
- Har kuni **3 ta bahsda** qatnashgan foydalanuvchiga avtomatik **+15 ELO** bonus beriladi (`📊 Mening statistikam` da ko'rinadi).

## 👑 Super-Admin buyruqlari (`/admin`)
- `/admin` — To'liq boshqaruv paneli (`👥 Foydalanuvchilar` ro'yxati + `+25 / -25 / +100 / -100 ELO` tugmalari, Texnik rejim, Sozlamalar, Mavzular CRUD, Faol 1v1 & Guruh bahslari, Takliflar, Shikoyatlar, Bloklanganlar, Broadcast, MongoDB JSON Backup)
- `/user <id>` — Foydalanuvchi profili va tezkor ELO/Ban tugmalari
- `/ban <id> [sabab]` / `/unban <id>` / `/banned`
- `/setelo <id> <elo>` / `/setstats <id> <wins> <losses> <draws> <elo>`
- `/setduration <soniya>` / `/setelorules <win> <loss> <draw>` / `/setteam <min> <max>`
- `/addadmin <id>` / `/removeadmin <id>`
- `/backup` — MongoDB kolleksiyalarini (`users`, `topics`, `debate_sessions`, `group_debates`, `topic_suggestions`, `reports`, `settings`) JSON fayl sifatida Telegram'ga yuklab olish

## 🛡️ Xavfsizlik choralari
- **Timing-safe & Replay-protected Telegram Auth:** `crypto.timingSafeEqual` + 24 soatlik `auth_date` muddati (`URLSearchParams`).
- **Loopback-only `DEV_MODE`:** `devUserId` faqat `127.0.0.1` / `::1` dan qabul qilinadi.
- **Prompt Injection himoyasi:** AI Hakam transkripti `<transcript>` teglari ichida izolyatsiya qilinadi.
- **WebSocket & HTTP himoyasi:** `maxPayload: 16KB`, per-socket rate limiting, WebRTC SDP/ICE validatsiyasi, HTTP security headerlar va `logs/app.log` xavfsizlik jurnali.
