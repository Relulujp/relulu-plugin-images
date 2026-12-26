import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_SLUG = "Relulujp/relulu-plugin-images";
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KNOWN_MISMATCH_MANIFEST = "nexus/nexus-launcher.manifest.json";
const KNOWN_MISMATCH_PNG = "nexus/nexus-launcher.png";
const KNOWN_MISMATCH_SHA256 = "0fbacee838225439f913d41df0201becb14fc2f0ca491f82faef5026ddc8396d";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

const errors = [];
const warnings = [];

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function isInsideRoot(targetPath) {
  const resolved = path.resolve(targetPath);
  return resolved === repoRoot || resolved.startsWith(repoRoot + path.sep);
}

function walkFiles(dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === ".git") {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function commandExists(bin, args = ["--version"]) {
  const res = spawnSync(bin, args, {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 5000,
  });
  return !res.error && res.status === 0;
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function readPngIhdrDimensions(buffer) {
  if (buffer.length < 24) {
    return null;
  }
  const chunkLength = buffer.readUInt32BE(8);
  const chunkType = buffer.subarray(12, 16).toString("ascii");
  if (chunkLength !== 13 || chunkType !== "IHDR") {
    return null;
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width === 0 || height === 0) {
    return null;
  }
  return { width, height };
}

function verifyPngs(pngFiles, hasForge) {
  const shaByRel = new Map();
  const countByDir = new Map();
  const pngNamesByDir = new Map();
  let forgeChecked = 0;

  for (const fullPath of pngFiles) {
    const rel = toPosix(path.relative(repoRoot, fullPath));
    const topDir = rel.includes("/") ? rel.split("/")[0] : ".";
    countByDir.set(topDir, (countByDir.get(topDir) || 0) + 1);
    if (!pngNamesByDir.has(topDir)) {
      pngNamesByDir.set(topDir, []);
    }
    pngNamesByDir.get(topDir).push(path.basename(rel));

    const stat = fs.statSync(fullPath);
    if (stat.size <= 0) {
      errors.push(`PNG is empty: ${rel}`);
      continue;
    }

    const data = fs.readFileSync(fullPath);
    if (data.length < PNG_MAGIC.length || !data.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      errors.push(`Invalid PNG magic header: ${rel}`);
      continue;
    }

    const dims = readPngIhdrDimensions(data);
    if (!dims) {
      errors.push(`Invalid PNG IHDR chunk or zero dimensions: ${rel}`);
      continue;
    }

    const digest = sha256Hex(data);
    shaByRel.set(rel, digest);

    if (hasForge) {
      const probe = spawnSync("relulu-forge", ["probe", fullPath], {
        encoding: "utf8",
        stdio: "pipe",
        timeout: 15000,
      });
      if (probe.error || probe.status !== 0) {
        const detail = (probe.stderr || probe.stdout || probe.error?.message || "unknown error").trim();
        errors.push(`relulu-forge probe failed for ${rel}: ${detail}`);
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(probe.stdout);
      } catch (err) {
        errors.push(`relulu-forge probe returned invalid JSON for ${rel}: ${err.message}`);
        continue;
      }
      if (parsed.format !== "PNG") {
        errors.push(`relulu-forge probe format mismatch for ${rel}: got ${JSON.stringify(parsed.format)}`);
        continue;
      }
      if (!Number.isInteger(parsed.width) || !Number.isInteger(parsed.height) || parsed.width <= 0 || parsed.height <= 0) {
        errors.push(`relulu-forge probe invalid dimensions for ${rel}: ${parsed.width}x${parsed.height}`);
        continue;
      }
      if (parsed.width !== dims.width || parsed.height !== dims.height) {
        errors.push(
          `relulu-forge probe dimensions (${parsed.width}x${parsed.height}) disagree with IHDR (${dims.width}x${dims.height}) for ${rel}`
        );
        continue;
      }
      if (typeof parsed.sha256 === "string" && parsed.sha256.toLowerCase() !== digest) {
        errors.push(`relulu-forge probe sha256 mismatch for ${rel}: probe=${parsed.sha256} local=${digest}`);
        continue;
      }
      forgeChecked += 1;
    }
  }

  return { shaByRel, countByDir, pngNamesByDir, forgeChecked };
}

function verifyManifests(manifestFiles, shaByRel) {
  let monumentsChecked = 0;
  let monumentsMatched = 0;
  const manifestSummary = [];

  for (const fullPath of manifestFiles) {
    const rel = toPosix(path.relative(repoRoot, fullPath));
    let parsed;
    try {
      const raw = fs.readFileSync(fullPath, "utf8");
      parsed = JSON.parse(raw);
    } catch (err) {
      errors.push(`Invalid JSON in manifest ${rel}: ${err.message}`);
      continue;
    }

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`Manifest must be a JSON object: ${rel}`);
      continue;
    }

    const isMonument = rel.startsWith("monuments/") && rel.endsWith(".png.manifest.json");
    if (isMonument) {
      monumentsChecked += 1;
      const expectedPngRel = rel.slice(0, -".manifest.json".length);
      const expectedSha = parsed.output?.sha256;
      const outputPath = parsed.output?.path;

      if (typeof expectedSha !== "string" || !SHA256_HEX_RE.test(expectedSha)) {
        errors.push(`Monument manifest missing valid output.sha256: ${rel}`);
        continue;
      }
      if (typeof outputPath === "string" && toPosix(outputPath) !== expectedPngRel) {
        errors.push(`Monument manifest output.path (${outputPath}) does not match ${expectedPngRel}: ${rel}`);
        continue;
      }
      const targetFull = path.join(repoRoot, expectedPngRel);
      if (!isInsideRoot(targetFull) || !shaByRel.has(expectedPngRel)) {
        errors.push(`Monument PNG missing or invalid for manifest ${rel}: ${expectedPngRel}`);
        continue;
      }
      const actualSha = shaByRel.get(expectedPngRel);
      if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
        errors.push(
          `Monument SHA-256 mismatch for ${rel}: expected=${expectedSha.toLowerCase()} actual=${actualSha.toLowerCase()}`
        );
        continue;
      }
      monumentsMatched += 1;
      manifestSummary.push({ rel, status: "MATCH" });
      continue;
    }

    if (rel === KNOWN_MISMATCH_MANIFEST) {
      const expectedSha = parsed.output?.sha256;
      const outputPath = parsed.output?.path ?? "(unset)";
      const actualSha = shaByRel.get(KNOWN_MISMATCH_PNG);
      if (typeof expectedSha !== "string" || !SHA256_HEX_RE.test(expectedSha)) {
        errors.push(`Known manifest missing valid output.sha256: ${rel}`);
      } else if (!actualSha) {
        errors.push(`Missing PNG referenced by ${rel}: ${KNOWN_MISMATCH_PNG}`);
      } else if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
        const prefixNote = expectedSha.toLowerCase() === KNOWN_MISMATCH_SHA256 ? "known provenance mismatch" : "SHA-256 mismatch";
        warnings.push(
          `[known-provenance] ${rel} (${prefixNote}): manifest output.sha256=${expectedSha.toLowerCase()} output.path="${outputPath}" does not match committed ${KNOWN_MISMATCH_PNG} sha256=${actualSha.toLowerCase()}. Original manifest is preserved unchanged.`
        );
        manifestSummary.push({ rel, status: "KNOWN_MISMATCH_WARN" });
      } else {
        manifestSummary.push({ rel, status: "MATCH" });
      }
      continue;
    }

    const expectedSha = parsed.output?.sha256;
    if (typeof expectedSha === "string" && SHA256_HEX_RE.test(expectedSha) && rel.endsWith(".png.manifest.json")) {
      const expectedPngRel = rel.slice(0, -".manifest.json".length);
      const actualSha = shaByRel.get(expectedPngRel);
      if (actualSha && actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
        warnings.push(
          `[manifest-sha-drift] ${rel}: manifest output.sha256=${expectedSha.toLowerCase()} does not match ${expectedPngRel} sha256=${actualSha.toLowerCase()}.`
        );
        manifestSummary.push({ rel, status: "WARN_MISMATCH" });
        continue;
      }
    }
    manifestSummary.push({ rel, status: "VALID_JSON" });
  }

  return { monumentsChecked, monumentsMatched, manifestSummary };
}

function checkReleaseDrift(pngNamesByDir) {
  if (!commandExists("gh", ["--version"])) {
    warnings.push("[release-drift] skipped: gh CLI not found on PATH.");
    return;
  }

  const authCheck = spawnSync("gh", ["auth", "status"], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 8000,
  });
  if (authCheck.error || authCheck.status !== 0) {
    warnings.push("[release-drift] skipped: gh CLI is not authenticated or status check failed.");
    return;
  }

  const listRes = spawnSync(
    "gh",
    ["release", "list", "--repo", REPO_SLUG, "--limit", "100", "--json", "tagName"],
    {
      encoding: "utf8",
      stdio: "pipe",
      timeout: 15000,
    }
  );
  if (listRes.error || listRes.status !== 0) {
    const reason = (listRes.stderr || listRes.error?.message || "unknown error").trim().split("\n")[0];
    warnings.push(`[release-drift] skipped: unable to list releases (${reason}).`);
    return;
  }

  let releases;
  try {
    releases = JSON.parse(listRes.stdout);
  } catch (err) {
    warnings.push(`[release-drift] skipped: invalid JSON from gh release list (${err.message}).`);
    return;
  }

  const releaseTags = new Set();
  console.log("Release drift check (informational, read-only):");

  for (const relObj of releases) {
    const tag = relObj?.tagName;
    if (typeof tag !== "string" || tag.length === 0) {
      continue;
    }
    releaseTags.add(tag);

    const viewRes = spawnSync(
      "gh",
      ["release", "view", tag, "--repo", REPO_SLUG, "--json", "assets"],
      {
        encoding: "utf8",
        stdio: "pipe",
        timeout: 15000,
      }
    );
    if (viewRes.error || viewRes.status !== 0) {
      const reason = (viewRes.stderr || viewRes.error?.message || "unknown error").trim().split("\n")[0];
      warnings.push(`[release-drift] tag=${tag}: unable to view release (${reason}).`);
      continue;
    }

    let viewData;
    try {
      viewData = JSON.parse(viewRes.stdout);
    } catch (err) {
      warnings.push(`[release-drift] tag=${tag}: invalid JSON from gh release view (${err.message}).`);
      continue;
    }

    const releaseNames = (Array.isArray(viewData.assets) ? viewData.assets : [])
      .map((a) => a?.name)
      .filter((n) => typeof n === "string")
      .sort();
    const gitNames = (pngNamesByDir.get(tag) || []).slice().sort();

    const releaseSet = new Set(releaseNames);
    const gitSet = new Set(gitNames);
    const releaseOnly = releaseNames.filter((n) => !gitSet.has(n));
    const gitOnly = gitNames.filter((n) => !releaseSet.has(n));

    if (releaseOnly.length === 0 && gitOnly.length === 0) {
      console.log(`  - ${tag}: git=${gitNames.length} release=${releaseNames.length} (in sync)`);
    } else {
      console.log(`  - ${tag}: git=${gitNames.length} release=${releaseNames.length} (drift)`);
      const parts = [];
      if (releaseOnly.length > 0) {
        parts.push(`release-only(${releaseOnly.length}): ${releaseOnly.join(", ")}`);
      }
      if (gitOnly.length > 0) {
        parts.push(`git-only(${gitOnly.length}): ${gitOnly.join(", ")}`);
      }
      warnings.push(`[release-drift] ${tag}: git=${gitNames.length} release=${releaseNames.length}; ${parts.join("; ")}`);
    }
  }

  for (const dir of Array.from(pngNamesByDir.keys()).sort()) {
    if (dir !== "." && !releaseTags.has(dir)) {
      warnings.push(`[release-drift] local directory "${dir}/" has no matching GitHub release tag.`);
    }
  }
}

function findExecutableOnPath(name) {
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Continue searching PATH entries.
    }
  }
  return null;
}

function main() {
  const allFiles = walkFiles(repoRoot);
  const pngFiles = allFiles.filter((f) => f.toLowerCase().endsWith(".png"));
  const manifestFiles = allFiles.filter((f) => f.endsWith(".manifest.json"));

  if (pngFiles.length === 0) {
    errors.push("No PNG files found in repository.");
  }

  const forgeBin = findExecutableOnPath("relulu-forge");
  const useForge = forgeBin !== null;

  console.log(`Repository: ${REPO_SLUG}`);
  console.log(`relulu-forge probe: ${useForge ? "enabled" : "unavailable (magic + IHDR checks only)"}`);
  if (!useForge) {
    warnings.push("[relulu-forge] relulu-forge not found on PATH; skipped relulu-forge decode/dimensions probe.");
  }

  const { shaByRel, countByDir, pngNamesByDir, forgeChecked } = verifyPngs(pngFiles, useForge);
  const { monumentsChecked, monumentsMatched } = verifyManifests(manifestFiles, shaByRel);

  const dirSummary = Array.from(countByDir.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([dir, count]) => `${dir}=${count}`)
    .join(", ");

  console.log(`PNGs validated: ${shaByRel.size}/${pngFiles.length} (${dirSummary})`);
  if (useForge) {
    console.log(`relulu-forge probes passed: ${forgeChecked}/${pngFiles.length}`);
  }
  console.log(`Manifests parsed: ${manifestFiles.length}`);
  console.log(`Monument output.sha256 verified: ${monumentsMatched}/${monumentsChecked}`);

  checkReleaseDrift(pngNamesByDir);

  if (warnings.length > 0) {
    console.log(`Warnings (${warnings.length}):`);
    for (const w of warnings) {
      console.log(`  WARN ${w}`);
    }
  }

  if (errors.length > 0) {
    console.error(`Errors (${errors.length}):`);
    for (const e of errors) {
      console.error(`  ERROR ${e}`);
    }
    process.exit(1);
  }
}

main();
