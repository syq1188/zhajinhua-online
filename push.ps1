param(
    [string]$Msg = "update game logic"
)

$ErrorActionPreference = "Stop"

Write-Host ">>> Clearing git proxy settings..." -ForegroundColor Cyan
git config --unset http.proxy 2>$null
git config --unset https.proxy 2>$null

Write-Host ">>> Checking git status..." -ForegroundColor Cyan
git status -s

git add .

git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    Write-Host ">>> Committing changes: $Msg" -ForegroundColor Cyan
    git commit -m "$Msg"
} else {
    Write-Host ">>> No new changes to commit, checking push..." -ForegroundColor Yellow
}

$maxRetries = 3
for ($i = 1; $i -le $maxRetries; $i++) {
    Write-Host ">>> Pushing to origin/main (attempt $i/$maxRetries)..." -ForegroundColor Cyan
    git push origin main
    if ($LASTEXITCODE -eq 0) {
        Write-Host ">>> Push succeeded!" -ForegroundColor Green
        git status -sb
        exit 0
    }
    Write-Host ">>> Push failed, retrying in 2s..." -ForegroundColor Red
    Start-Sleep -Seconds 2
}

Write-Host ">>> Push failed after retries. Check network or proxy." -ForegroundColor Red
exit 1