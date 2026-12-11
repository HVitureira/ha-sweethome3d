<#
.SYNOPSIS
    Enforces PR-gated branch protection ("CI Gate") on `master` across all three
    Smart Twin House repositories via GitHub REST API (`gh api`).

.DESCRIPTION
    Works on GitHub Free for all PUBLIC repositories. If a repository is private on
    a GitHub Free plan, GitHub returns HTTP 403 and this script reports it clearly
    without aborting the remaining repositories.

    Rules applied to `master`:
      - Require Pull Request before merging (contributors must always open a PR;
        0 external approvals required so a solo thesis maintainer can merge once CI passes)
      - Require status check `CI Gate` to pass AND branch to be up to date (`strict: true`)
      - Require conversation resolution before merging
      - Enforce rules for repository administrators (`enforce_admins: true`, override via -AllowAdminBypass)
      - Block force pushes and branch deletion

.EXAMPLE
    .\scripts\apply-branch-protection.ps1
    .\scripts\apply-branch-protection.ps1 -Owner HVitureira -Branch master
#>
[CmdletBinding()]
param(
    [string]$Owner = "HVitureira",
    [string]$Branch = "master",
    [string[]]$Repos = @("ha-sweethome3d", "smart-home-visualizer", "smart-home-thesis-intro"),
    [switch]$AllowAdminBypass
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Write-Error "GitHub CLI (gh) is required. Install from https://cli.github.com/ and run 'gh auth login'."
    exit 1
}

$enforceAdmins = -not $AllowAdminBypass.IsPresent

$payload = @{
    required_status_checks = @{
        strict   = $true
        contexts = @("CI Gate")
    }
    enforce_admins = $enforceAdmins
    required_pull_request_reviews = @{
        dismiss_stale_reviews           = $true
        require_code_owner_reviews      = $false
        required_approving_review_count = 0
    }
    restrictions                   = $null
    required_linear_history        = $false
    allow_force_pushes             = $false
    allow_deletions                = $false
    block_creations                = $false
    required_conversation_resolution = $true
} | ConvertTo-Json -Depth 6

Write-Host "==> Applying branch protection on '$Branch' (CI Gate required, enforce_admins=$enforceAdmins)"

$failures = 0
foreach ($repo in $Repos) {
    $full = "$Owner/$repo"
    Write-Host "`n--> Configuring $full ..."
    $tmp = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText($tmp, $payload, [System.Text.UTF8Encoding]::new($false))
        $out = gh api `
            --method PUT `
            -H "Accept: application/vnd.github+json" `
            -H "X-GitHub-Api-Version: 2022-11-28" `
            "/repos/$full/branches/$Branch/protection" `
            --input $tmp 2>&1

        if ($LASTEXITCODE -eq 0) {
            Write-Host "  OK   $full ($Branch protected; 'CI Gate' required for merge)" -ForegroundColor Green
        } elseif ($out -match "Upgrade to GitHub Pro|403") {
            Write-Warning "  SKIP $full is private on GitHub Free (branch protection requires a public repo or GitHub Pro)."
        } else {
            Write-Host "  FAIL $full : $out" -ForegroundColor Red
            $failures++
        }
    } finally {
        Remove-Item -Force -ErrorAction SilentlyContinue $tmp
    }
}

Write-Host ""
if ($failures -gt 0) {
    Write-Error "Branch protection completed with $failures error(s)."
    exit 1
}
Write-Host "==> Done. Verify in GitHub: Settings -> Branches -> Branch protection rules."
