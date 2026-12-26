# relulu-plugin-images Harness

This repository stores PNG image assets and provenance manifests for Relulu_jp Rust plugins.

## Cloud Verification

Run `bash scripts/cloud-verify.sh` on Linux `x86_64` before each commit or pull request.

- `.agents/environment.json` checks that `node` exists on `PATH` with no side effects.
- `.agents/verify.toml` defines `repo = "Relulujp/relulu-plugin-images"`, `default_branch = "main"`, `cloud_plane = "linux-x86_64"`, and `entrypoint = "bash scripts/cloud-verify.sh"`.
- `scripts/cloud-verify.sh` runs `node scripts/cloud-verify.mjs` and prints `[relulu-plugin-images] cloud-verify: PASS`.

`scripts/cloud-verify.mjs` uses Node 22 with zero npm dependencies and executes these checks:

- Validates every `**/*.png` file is non-empty, starts with PNG magic header `89504e470d0a1a0a`, and has a valid `IHDR` chunk with positive dimensions.
- Runs `relulu-forge probe` on each PNG when `relulu-forge` is on `PATH` to verify decode format, dimensions, and SHA-256 parity.
- Parses every `**/*.manifest.json` file as a valid JSON object.
- Verifies exact `output.sha256` match for every `monuments/*.png.manifest.json` against its committed PNG and fails closed on any mismatch.
- Reports the known `nexus/nexus-launcher.manifest.json` SHA-256 mismatch as a warning without rewriting the manifest.
- Runs read-only `gh release list` and `gh release view` against `Relulujp/relulu-plugin-images` when `gh` is available and authenticated, and logs Git-vs-Release asset count drift as informational warnings.

Offline or unauthenticated `gh` skips the release drift check without failing verification. Corrupt local PNG files, invalid JSON manifests, or `monuments/` SHA-256 mismatches fail verification with a non-zero exit code.

## Provenance Immutability

- Do not modify existing PNG assets.
- Do not modify existing `*.manifest.json` files or rewrite original `output.sha256` values.
- Known warning: `nexus/nexus-launcher.manifest.json` records `output.path` `W:\Design\relulu-ui\mocks\nexus-refine\assets\launcher-qwen\nexus-a-2.png` and `output.sha256` `0fbacee838225439f913d41df0201becb14fc2f0ca491f82faef5026ddc8396d`. The committed `nexus/nexus-launcher.png` has SHA-256 `945ae48039c6eeae064f9f7df46edf1cf08ad957c67d4672ddb252283172d501` because the committed icon is the transparent variant.

## Git-vs-Release Drift

GitHub Releases (`hestia`, `monuments`, `skins`, `nexus`, `backpack`) serve plugin assets. Read-only drift checks record known differences between Git PNG counts and Release asset counts:

- `hestia`: 51 Git PNGs vs 51 Release assets.
- `backpack`: 1 Git PNG vs 1 Release asset.
- `nexus`: 2 Git PNGs vs 3 Release assets (`nexus-launcher-256.png` exists only in the release).
- `skins`: 13 Git PNGs vs 28 Release assets (`*-320.png` thumbnails and `Scrap-King.png` exist only in the release).
- `monuments`: 17 Git PNGs vs 44 Release assets (`*.jpg` conversions and `custom_*` assets exist only in the release).

## Git Hygiene

- Stage changed files by explicit path (`git add -- <paths>`).
- Verify `git status` shows no stray files before committing.
- Never push directly to `main`.
