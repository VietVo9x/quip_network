# Hướng dẫn chạy task — GPM Automation Tool

## Yêu cầu trước khi chạy
- **GPM Login** đang mở và đã load profile
- **Node.js 18+** đã cài
- File `data/accounts.xlsx` đã điền đúng format
- `config.json` đã cấu hình đúng group ID

---

## Cú pháp chung

```bash
node index.js --task <tên-task> [filter] [options]
```

### Filter (chọn account)
| Option | Ví dụ | Mô tả |
|---|---|---|
| `--group <tên>` | `--group incentiv` | Chạy theo group trong Excel |
| `--profiles <ds>` | `--profiles A0001,A0051` | Chạy profile cụ thể |
| `--range <từ-đến>` | `--range A0001-A0400` | Chạy theo dải |
| `--resume` | `--resume` | Chạy lại các account fail lần trước |
| `--exclude <ds>` | `--exclude A0051,A0002` | Loại trừ profile |

### Options
| Option | Ví dụ | Mô tả |
|---|---|---|
| `-c <số>` | `-c 5` | Số luồng chạy đồng thời |
| `--driver <loại>` | `--driver selenium` | Driver: `selenium` hoặc `puppeteer` |

---

## Danh sách task

### `quip-network` — Task chính Quip (gộp tất cả)
**Flow tự động:**
1. Login X (từ cột I=`x`, J=`pass`, K=`2fa`) → check suspend → ghi cột L=`trang thai`
2. Unlock ví OKX → vào quest.quip.network/airdrop
3. Kiểm tra "Connect X" → nếu có → báo lỗi, bỏ qua account
4. Sign Inscription trên quip.locker
5. Inscribe & Share → Share X → post tweet → submit Quip → claim
6. Follow tất cả "Go to Account" (suspend → logout)
7. Check in hàng ngày
8. Post tweet hàng ngày → submit → claim → đợi 5-7s

```bash
# Chạy 1 account test
node index.js --task quip-network --profiles A0051 -c 1

# Chạy cả group, loại trừ account đã test
node index.js --task quip-network --group incentiv --exclude A0051 -c 5

# Chạy theo range
node index.js --task quip-network --range A0001-A0400 -c 5

# Retry các account fail
node index.js --task quip-network --range A0001-A0400 --resume -c 5

# Dùng script PowerShell (có retry tự động)
powershell -ExecutionPolicy Bypass -File run-quipnetwork.ps1
```

**Kết quả lưu tại:** `results/quip-network_latest.json`

---

### `quip-ref` — Lấy referral link
Lấy link referral của từng account → lưu vào cột `link ref` trong Excel.

```bash
node index.js --task quip-ref --range A0001-A0400 -c 5
node index.js --task quip-ref --group incentiv -c 5
```

> Chạy task này 1 lần, sau đó link ref được lưu vào Excel để dùng lại.

---

### `quip-post` — Post tweet hàng ngày (standalone)
Chỉ làm nhiệm vụ post tweet lên X + submit link + claim 100 điểm.

```bash
node index.js --task quip-post --range A0001-A0400 -c 8
node index.js --task quip-post --range A0001-A0400 --resume -c 8

# Dùng script PowerShell
powershell -ExecutionPolicy Bypass -File run-quippost.ps1
```

> Đã được tích hợp vào `quip-network`. Chỉ chạy standalone khi muốn làm riêng task post.

---

### `quip-locker` — Sign Inscription (standalone)
Ký inscription trên quip.locker → điền email + mô tả → sign OKX.

```bash
node index.js --task quip-locker --range A0001-A0400 -c 5
node index.js --task quip-locker --profiles A0001 -c 1
```

> Đã được tích hợp vào `quip-network`. Chỉ chạy standalone khi cần ký riêng.

---

### `concrete-checkin` — Check in Concrete hàng ngày
Check in tại points.concrete.xyz/profile.

```bash
node index.js --task concrete-checkin --range A0001-A0400 -c 5
node index.js --task concrete-checkin --group incentiv -c 5
```

---

### Các task khác
```bash
# Chainlink Faucet
node index.js --task chainlink-faucet --range A0001-A0050 -c 3

# GitHub signup
node index.js --task github-signup --profiles A0004 --group quip -c 1

# Google Search (test)
node index.js --task google-search --profiles A0001 -c 1
```

---

## Format Excel (`data/accounts.xlsx`)

| Cột | Header | Mô tả |
|---|---|---|
| A | group | Tên group (dùng với `--group`) |
| B | gpm_group_id | Group ID trong GPM Login |
| C | profileName | Tên profile (A0001, A0002...) |
| D | wallet_password | Mật khẩu ví OKX/MetaMask |
| E | wallet_type | `okx` hoặc `metamask` |
| F | quip_url | URL Quip referral riêng (tuỳ chọn) |
| G | link ref | Link referral (tự động điền bởi `quip-ref`) |
| H | email | Email dùng cho quip.locker |
| I | x | Twitter/X username hoặc email |
| J | pass | Twitter/X password |
| K | 2fa | Phone/2FA để xác minh login X |
| L | trang thai | Trạng thái (tự động ghi `suspend` nếu bị khoá) |

---

## Cấu hình `config.json`

```json
{
  "gpm": {
    "apiBase": "http://127.0.0.1:19995",
    "groupId": 49
  },
  "execution": {
    "maxConcurrent": 5,
    "driver": "selenium",
    "retryOnFail": 2,
    "delayBetweenProfiles": 2000
  },
  "wallet": {
    "type": "okx",
    "extensionId": "oaonnfepgafchfeggefgljggcbeejddn"
  }
}
```

> **groupId**: lấy từ URL khi mở group trong GPM Login.
> **extensionId**: kiểm tra lại mỗi khi update extension OKX/MetaMask.

---

## Xem kết quả

```bash
# Kết quả JSON mới nhất
cat results/quip-network_latest.json

# Đếm success/fail nhanh
node -e "
import fs from 'fs';
const r = JSON.parse(fs.readFileSync('results/quip-network_latest.json'));
const ok = r.filter(x=>x.status==='success').length;
console.log('Success:', ok, '| Fail:', r.length-ok, '| Total:', r.length);
" --input-type=module
```

---

## Lịch chạy hàng ngày (gợi ý)

| Task | Tần suất | Ghi chú |
|---|---|---|
| `quip-network` | Mỗi ngày | Gộp đủ checkin + post + follow |
| `concrete-checkin` | Mỗi ngày | Riêng biệt |
| `quip-ref` | 1 lần | Lấy link ref, lưu Excel |
| `quip-locker` | 1 lần | Ký inscription, lưu vĩnh viễn |
