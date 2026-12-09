# ⚔️ Anonim Bahs Arenasi (1v1 + Duel + Guruh Mini App + Team Voice Chat + Super-Admin)

**Node.js 12.22.3+** bilan to'liq mos (`telegraf@4.8.6`, `express@4.18.2`, `ws@7.5.10`, `sqlite3@5.1.6`).

## 💻 Mini App'ni Localhost'da test qilish (`http://localhost:3000`)

1. `.env` faylini sozlang:
```env
BOT_TOKEN=123456789:ABCdefGHIjklMNOpqrsTUVwxyz
ADMIN_IDS=123456789
AI_PROVIDER=gemini
AI_API_KEY=your_api_key
WEBAPP_PORT=3000
WEBAPP_URL=http://localhost:3000
DEV_MODE=true
DATABASE_URL=./data/debate.db
# Ixtiyoriy WebRTC TURN server (4G/5G NAT ortidan Voice Chat uchun):
TURN_URL=
TURN_USERNAME=
TURN_CREDENTIAL=
```
2. Bog'liqliklarni o'rnating va ishga tushiring:
```bash
npm install
npm start
```
3. Telegram guruhida `/newdebate` (yoki `/bahs`) bering (har bir guruhda bir vaqtda 1 ta faol lobbi cheklovi + 15 daqiqalik avto-muddat mavjud).
4. O'yinchi(lar) `👍 FOR` yoki `👎 AGAINST` ga qo'shilgach, `DEV_MODE=true` rejimida admin **⚡ Test uchun boshlash (Admin)** tugmasini bosib 1–2 kishi bilan ham boshlashi mumkin.
5. Bot har bir o'yinchining shaxsiy chatiga (DM) tayyor `http://localhost:3000/?matchId=...&devUserId=...` havolasini yuboradi (`DEV_MODE` faqat `localhost` / `127.0.0.1` dan ruxsat etiladi).

*(Production'da `WEBAPP_URL=https://...` va `DEV_MODE=false` qilib qo'ysangiz, Telegram avtomatik haqiqiy `web_app` tugmalarini ochadi.)*

## 🎯 Kunlik vazifa (Daily Quest)
- Har kuni **3 ta bahsda** qatnashgan foydalanuvchiga avtomatik **+15 ELO** bonus beriladi (`📊 Mening statistikam` da ko'rinadi).

## 👑 Super-Admin buyruqlari (`/admin`)
- `/admin` — To'liq boshqaruv paneli (`👥 Foydalanuvchilar` ro'yxati + `+25 / -25 / +100 / -100 ELO` tugmalari, Texnik rejim, Sozlamalar, Mavzular CRUD, Faol 1v1 & Guruh bahslari, Takliflar, Shikoyatlar, Bloklanganlar, Broadcast, Backup)
- `/user <id>` — Foydalanuvchi profili va tezkor ELO/Ban tugmalari
- `/ban <id> [sabab]` / `/unban <id>` / `/banned`
- `/setelo <id> <elo>` / `/setstats <id> <wins> <losses> <draws> <elo>`
- `/setduration <soniya>` / `/setelorules <win> <loss> <draw>` / `/setteam <min> <max>`
- `/addadmin <id>` / `/removeadmin <id>`
- `/backup` — `debate.db` bazasini Telegram'ga yuklab olish

## 🛡️ Xavfsizlik choralari
- **Timing-safe & Replay-protected Telegram Auth:** `crypto.timingSafeEqual` + 24 soatlik `auth_date` muddati.
- **Loopback-only `DEV_MODE`:** `devUserId` faqat `127.0.0.1` / `::1` dan qabul qilinadi.
- **Prompt Injection himoyasi:** AI Hakam transkripti `<transcript>` teglari ichida izolyatsiya qilinadi va ichki ko'rsatma sifatida bajarilmaydi.
- **WebSocket & HTTP himoyasi:** `maxPayload: 16KB`, per-socket rate limiting, WebRTC SDP/ICE validatsiyasi, HTTP security headerlar va `logs/app.log` xavfsizlik jurnali.
