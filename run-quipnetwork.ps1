$TASK = "quip-network"
$RANGE = "A0001-A0400"
$CONCURRENT = 8
$MAX_RETRY = 3

Write-Host "=== QuipNetwork: $RANGE | $CONCURRENT luong | retry toi da $MAX_RETRY lan ===" -ForegroundColor Cyan

# Lan dau: chay toan bo range
Write-Host "`n[Run 1] Chay lan dau: --range $RANGE -c $CONCURRENT" -ForegroundColor Yellow
node index.js --task $TASK --range $RANGE -c $CONCURRENT

# Retry loop
for ($i = 1; $i -le $MAX_RETRY; $i++) {
    Write-Host "`n[Retry $i/$MAX_RETRY] Chay lai cac account loi: --resume -c $CONCURRENT" -ForegroundColor Yellow
    node index.js --task $TASK --range $RANGE --resume -c $CONCURRENT
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[Retry $i] Hoan thanh, kiem tra log de xem con loi khong." -ForegroundColor Green
    }
}

Write-Host "`n=== Xong! Kiem tra logs/ de xem ket qua ===" -ForegroundColor Cyan
