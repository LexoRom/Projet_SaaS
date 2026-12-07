# Test de panne automatisé : arrête brutalement le primaire d'un replica set pendant que la
# sonde interroge l'application, puis redémarre le nœud.
#   powershell -ExecutionPolicy Bypass -File scripts\test-panne.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\test-panne.ps1 -Jeu shard2rs
param(
    [ValidateSet('shard1rs', 'shard2rs', 'cfgrs')]
    [string]$Jeu = 'shard1rs',
    [int]$Duree = 75
)

Set-Location (Split-Path $PSScriptRoot -Parent)

$membres = @{
    shard1rs = 'shard1-a:27018', 'shard1-b:27018', 'shard1-c:27018'
    shard2rs = 'shard2-a:27018', 'shard2-b:27018', 'shard2-c:27018'
    cfgrs    = 'cfg1:27019', 'cfg2:27019', 'cfg3:27019'
}

function Get-Primaire {
    $uri = "mongodb://$($membres[$Jeu] -join ',')/?replicaSet=$Jeu"
    $reponse = docker compose exec -T mongos mongosh --quiet $uri --eval "db.hello().primary"
    if ($LASTEXITCODE -ne 0) { throw "Impossible de trouver le primaire de $Jeu. La pile est-elle démarrée ?" }
    return ($reponse | Select-Object -Last 1).Trim().Split(':')[0]
}

$cible = Get-Primaire
Write-Host "Primaire actuel de $Jeu : $cible"

$sonde = Start-Process docker -ArgumentList "compose exec -T app node /scripts/sonde.mjs $Duree" -NoNewWindow -PassThru
try {
    Start-Sleep -Seconds 20
    Write-Host "`n>>> PANNE : docker compose kill $cible`n"
    docker compose kill $cible

    Start-Sleep -Seconds 30
    Write-Host "`n>>> Nouveau primaire de $Jeu : $(Get-Primaire)"
}
finally {
    Write-Host ">>> RETOUR : docker compose start $cible`n"
    docker compose start $cible
}

$sonde.WaitForExit()
Start-Sleep -Seconds 5
Write-Host "`n=== État des replica sets après le test ==="
docker compose exec -T mongos mongosh --quiet /scripts/replication.js
