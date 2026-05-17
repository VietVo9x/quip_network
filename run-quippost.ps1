$TASK = "quip-post"
$RANGE = "A0001-A0400"
$CONCURRENT = 8

Write-Host "=== QuipPost: $RANGE | $CONCURRENT luong ===" -ForegroundColor Cyan

# Lan dau: chay toan bo range
Write-Host "`n[Run 1] Chay lan dau: --range $RANGE -c $CONCURRENT" -ForegroundColor Yellow
node index.js --task $TASK --range $RANGE -c $CONCURRENT

# Retry 1 lan neu co loi
Write-Host "`n[Retry 1/1] Chay lai cac account loi: --resume -c $CONCURRENT" -ForegroundColor Yellow
node index.js --task $TASK --range $RANGE --resume -c $CONCURRENT

Write-Host "`n=== Xong! Kiem tra logs/ de xem ket qua ===" -ForegroundColor Cyan
