# Hướng Dẫn Chạy Task - GPM Automation Tool (Quip)

## Yêu cầu trước khi chạy

1. **GPM Login** đang mở
2. **Node.js 18+** đã cài
3. Chạy `npm install` một lần
4. File `data/accounts.xlsx` đã điền đúng format
5. File `.env` đã cấu hình (copy từ `.env.sample`)

---

## Cấu hình .env

```env
QUIP_REFERRAL_URL=https://quest.quip.network/airdrop?referral_code=YOUR_CODE
WINDOW_WIDTH=1920
WINDOW_HEIGHT=1080
RETRY_ON_FAIL=1
```

`QUIP_REFERRAL_URL` là URL fallback khi cột `quip_url` trong Excel trống.
Không cần set `BROWSER_ZOOM` — tool tự tính zoom để xếp nhiều browser vào màn hình.

---

## Format Excel (`data/accounts.xlsx`)

| Cột | Header | Mô tả |
|-----|--------|-------|
| A | group | Tên group — dùng với `--group` |
| B | gpm_group_id | ID group trong GPM Login |
| C | profileName | Tên profile GPM (khớp chính xác) |
| D | wallet_password | Mật khẩu ví OKX/MetaMask |
| E | wallet_type | `okx` hoặc `metamask` |
| F | quip_url | Link Quip referral riêng (tuỳ chọn) |
| G | link ref | Link referral (tự điền bởi task `quip-ref`) |
| H | email | Email dùng cho quip.locker inscription |
| I | x | Twitter/X username hoặc email |
| J | pass | Twitter/X password |
| K | 2fa | Số điện thoại xác minh khi X yêu cầu |
| L | trang thai | Tự động ghi `suspend` nếu X bị khoá |

---

## Lấy Group ID trong GPM Login

```bash
curl http://127.0.0.1:19995/api/v3/groups
```

Lấy số `id` của group cần chạy, điền vào cột `gpm_group_id` trong Excel.

---

## Tham số CLI chung

| Tham số | Ví dụ | Mô tả |
|---------|-------|-------|
| `--task` | `--task quip-network` | Tên task cần chạy |
| `--group` | `--group incentiv` | Lọc theo group trong Excel |
| `--profiles` | `--profiles A0001,A0051` | Chạy profile cụ thể |
| `--range` | `--range A0001-A0400` | Chạy theo dải |
| `--exclude` | `--exclude A0051` | Loại trừ profile |
| `--resume` | `--resume` | Chạy lại các account fail lần trước |
| `-c` | `-c 5` | Số luồng chạy đồng thời |

---

## Task 1: `quip-network` ⭐ — Task chính, chạy hàng ngày

### Mô tả
Task tổng hợp — tự động thực hiện toàn bộ nhiệm vụ Quip trong một lần chạy.
Mỗi bước đều kiểm tra "đã làm chưa" trước khi thực hiện, an toàn khi chạy lại.

### Flow thực hiện

```
1. CHECK X LOGIN
   ├─ Vào x.com, kiểm tra đã login chưa
   ├─ Chưa login + có cột I/J → tự động login (dùng cột I=x, J=pass)
   │   └─ Nếu cần xác minh → dùng cột K=2fa
   ├─ Sau login → kiểm tra suspend
   │   └─ Suspend → ghi "suspend" vào cột L → logout → DỪNG
   └─ OK → tiếp tục

2. UNLOCK VÍ + VÀO QUIP
   ├─ Mở khóa OKX Wallet
   ├─ Vào quest.quip.network/airdrop
   └─ Connect wallet nếu chưa connect

3. KIỂM TRA CONNECT X
   ├─ Thấy nút "Connect X" → X chưa kết nối với Quip → DỪNG (lỗi x_not_connected)
   └─ Không thấy → X đã connect → tiếp tục

4. SIGN INSCRIPTION (quip.locker) — 1 lần
   ├─ Tìm nút "Sign Inscription" trên Quip
   ├─ Có → mở quip.locker/inscribe → connect wallet → điền email + desc random → ký OKX
   └─ Không có → bỏ qua (đã ký)

5. INSCRIBE & SHARE (account.quip.network) — 1 lần
   ├─ Tìm nút "Inscribe & Share" trên Quip
   ├─ Có → mở account.quip.network/inscribe → connect wallet nếu cần
   │   ├─ Tìm nút Share (link x.com/intent/tweet)
   │   ├─ Click Share → mở X → kiểm tra X đã login chưa
   │   ├─ Post tweet pre-filled → lấy link tweet
   │   └─ Quay về Quip → submit link → claim
   └─ Không có → bỏ qua (đã claim)

6. FOLLOW "GO TO ACCOUNT" (tất cả quest follow)
   ├─ Tìm tất cả link "Go to Account" trên Quip
   ├─ Mỗi link: click → tab X mở ra → follow → đóng tab → claim trên Quip
   ├─ X bị suspend trong lúc follow → logout → dừng follow
   └─ Lặp cho đến khi không còn link nào

7. CHECK IN hàng ngày
   ├─ Tìm nút "Check in"
   ├─ Có → click → đợi "Check-In Succeeded!"
   └─ Không có → đã check in hôm nay → bỏ qua

8. POST TWEET hàng ngày
   ├─ Kiểm tra Quip trước: "Submit Post" còn không?
   ├─ Không còn → đã claim → bỏ qua (không spam X)
   ├─ Còn → vào X → chọn bài random từ posts.txt → đăng
   │   → lấy link tweet → submit Quip → claim
   └─ Claim thành công → đợi 5-7 giây → đóng profile
```

### Lệnh chạy

```bash
# Test 1 profile
node index.js --task quip-network --profiles A0051 -c 1

# Chạy cả group
node index.js --task quip-network --group incentiv -c 5

# Chạy cả group, bỏ qua profile đã test
node index.js --task quip-network --group incentiv --exclude A0051 -c 5

# Chạy theo dải
node index.js --task quip-network --range A0001-A0400 -c 5

# Chạy lại account fail
node index.js --task quip-network --group incentiv --resume -c 5

# Script PowerShell (retry tự động 3 lần)
powershell -ExecutionPolicy Bypass -File run-quipnetwork.ps1
```

### Kết quả
- JSON: `results/quip-network_latest.json`
- Mỗi account: `status: success/fail` + `data` chi tiết từng bước
- Cột `trang thai` tự động ghi `suspend` nếu X bị khoá

---

## Task 2: `quip-ref` — Lấy referral link (chạy 1 lần)

### Mô tả
Lấy referral link của từng account → ghi vào cột `link ref` (cột G) trong Excel.
Chạy **1 lần duy nhất** vì link ref không đổi.

### Flow
1. Mở khóa OKX → vào `quest.quip.network/airdrop`
2. Wallet chưa connect → ghi `"not connected"` vào Excel, dừng
3. Click "Get My Referral Link" → copy link từ popup → ghi vào cột `link ref`

### Lệnh chạy

```bash
node index.js --task quip-ref --group incentiv -c 5
node index.js --task quip-ref --range A0001-A0400 -c 5
```

---

## Task 3: `quip-post` — Post tweet hàng ngày (standalone)

### Mô tả
Chỉ làm phần post tweet + claim điểm daily. Đã được **tích hợp vào `quip-network`** (bước 8).
Chỉ chạy standalone khi muốn làm riêng phần post.

### Flow
1. Mở khóa OKX → vào x.com/home
2. Chọn random 1 bài từ `src/tasks/quip-network/posts.txt` → đăng tweet
3. Lấy link tweet → vào `quest.quip.network/airdrop`
4. Submit Post → Claim → đợi "Great job!" (retry 1 lần nếu fail)

### Lệnh chạy

```bash
node index.js --task quip-post --range A0001-A0400 -c 8
node index.js --task quip-post --range A0001-A0400 --resume -c 8

# Script PowerShell
powershell -ExecutionPolicy Bypass -File run-quippost.ps1
```

Thêm/sửa nội dung tweet: `src/tasks/quip-network/posts.txt`

---

## Task 4: `quip-locker` — Ký Inscription (chạy 1 lần)

### Mô tả
Ký inscription trên `quip.locker/inscribe`. Đã được **tích hợp vào `quip-network`** (bước 4).
Chỉ chạy standalone khi cần ký riêng.

### Flow
1. Mở khóa OKX → vào Quip → click "Sign Inscription"
2. Mở `quip.locker/inscribe` → connect wallet OKX (EVM Networks)
3. Điền email (cột H) + mô tả random → click "Inscribe Without Signing"
4. Click "Sign and Inscribe" → confirm OKX popup → đợi "Signed" (retry tối đa 3 lần)

### Lệnh chạy

```bash
node index.js --task quip-locker --group incentiv -c 5
node index.js --task quip-locker --profiles A0001 -c 1
```

---

## Task 5: `concrete-checkin` — Check in Concrete hàng ngày

Check in tại `points.concrete.xyz/profile`.

```bash
node index.js --task concrete-checkin --group incentiv -c 5
node index.js --task concrete-checkin --range A0001-A0400 -c 5
```

---

## Lịch chạy gợi ý

| Task | Tần suất | Ghi chú |
|------|----------|---------|
| `quip-network` | Mỗi ngày | Gộp đủ tất cả nhiệm vụ Quip |
| `concrete-checkin` | Mỗi ngày | Chạy độc lập |
| `quip-ref` | 1 lần | Lấy link ref, lưu Excel |
| `quip-locker` | 1 lần | Ký inscription, không cần lặp |

---

## Xử lý lỗi thường gặp

| Lỗi | Nguyên nhân | Cách xử lý |
|-----|------------|------------|
| `GPM profile not found` | Tên profile Excel không khớp GPM | Kiểm tra cột `profileName` |
| `Failed to connect to GPM Login API` | GPM Login chưa mở | Mở GPM Login trước |
| `x_not_connected` | X chưa kết nối với Quip | Vào Quip thủ công, click Connect X |
| `suspend` (cột L) | Tài khoản X bị khoá | Kiểm tra tài khoản X |
| `session not created` | ChromeDriver không kết nối được | Kiểm tra profile trong GPM, thử lại |
| `EBUSY: resource busy` | File Excel đang mở | Đóng Excel trước khi chạy |
| `Share button not found` | Inscription chưa được tạo | Chạy `quip-locker` trước |
