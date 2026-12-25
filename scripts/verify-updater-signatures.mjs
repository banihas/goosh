#!/usr/bin/env node
// Verifies Tauri v2 minisign updater signatures and latest.json consistency.
//
// Usage:
//   node scripts/verify-updater-signatures.mjs --check-config [--config PATH]
//   node scripts/verify-updater-signatures.mjs [--config PATH] --asset FILE --sig FILE [--asset FILE --sig FILE ...]
//   node scripts/verify-updater-signatures.mjs [--config PATH] --manifest latest.json --dist DIR
//
// --config defaults to apps/desktop/src-tauri/tauri.conf.json in this repo.
// Exit code 0 = all checks passed, 1 = a signature or manifest check failed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = path.resolve(SCRIPT_DIR, '../apps/desktop/src-tauri/tauri.conf.json');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

class VerifyError extends Error {}

function fail(message) {
  throw new VerifyError(message);
}

function decodeBase64Strict(value, label) {
  const compact = value.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    fail(`${label} is not valid base64`);
  }
  const decoded = Buffer.from(compact, 'base64');
  if (decoded.length === 0) fail(`${label} is empty`);
  return decoded;
}

function readUpdaterConfig(configPath) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    fail(`Could not read Tauri config ${configPath}: ${error.message}`);
  }
  const updater = config?.plugins?.updater;
  if (!updater || typeof updater !== 'object') fail(`${configPath}: plugins.updater is missing`);
  const pubkey = updater.pubkey;
  if (typeof pubkey !== 'string' || pubkey.trim().length === 0) {
    fail(`${configPath}: plugins.updater.pubkey is missing or empty`);
  }
  const endpoints = updater.endpoints;
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    fail(`${configPath}: plugins.updater.endpoints must be a non-empty array`);
  }
  const httpsLatest = endpoints.filter(
    (endpoint) => typeof endpoint === 'string' && endpoint.startsWith('https://') && /\/latest\.json$/.test(endpoint),
  );
  if (httpsLatest.length === 0) {
    fail(`${configPath}: plugins.updater.endpoints must include an https://.../latest.json endpoint`);
  }
  return { config, pubkey: pubkey.trim(), endpoints };
}

function parsePublicKey(pubkeyBase64, configPath) {
  let box;
  try {
    box = decodeBase64Strict(pubkeyBase64, 'plugins.updater.pubkey').toString('utf8');
  } catch (error) {
    fail(`${configPath}: ${error.message}`);
  }
  const lines = box.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2) {
    fail(`${configPath}: plugins.updater.pubkey must be a base64 minisign public key box (two lines)`);
  }
  let raw;
  try {
    raw = decodeBase64Strict(lines[1], 'minisign public key line');
  } catch (error) {
    fail(`${configPath}: ${error.message}`);
  }
  if (raw.length !== 42) {
    fail(`${configPath}: minisign public key must be 42 bytes, got ${raw.length}`);
  }
  const algorithm = raw.subarray(0, 2).toString('latin1');
  if (algorithm !== 'Ed' && algorithm !== 'ED') {
    fail(`${configPath}: unsupported minisign public key algorithm (expected Ed25519)`);
  }
  const keyId = raw.subarray(2, 10);
  const publicKeyRaw = raw.subarray(10, 42);
  const keyObject = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyRaw]),
    format: 'der',
    type: 'spki',
  });
  return { keyId, keyObject, keyIdHex: keyId.toString('hex').toUpperCase() };
}

function parseSignatureFile(sigText, label) {
  const trimmed = sigText.trim();
  if (!trimmed) fail(`${label} is empty`);
  const boxBuffer = decodeBase64Strict(trimmed, label);
  const box = boxBuffer.toString('utf8');
  const lines = box.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines.length !== 4) {
    fail(`${label} does not contain a 4-line minisign signature box (base64 encoded)`);
  }
  if (!lines[2].startsWith('trusted comment: ')) {
    fail(`${label} is missing the minisign trusted comment line`);
  }
  const signatureRaw = decodeBase64Strict(lines[1], `${label} signature line`);
  if (signatureRaw.length !== 74) {
    fail(`${label} Ed25519 signature must decode to 74 bytes (algorithm + key id + signature), got ${signatureRaw.length}`);
  }
  const algorithm = signatureRaw.subarray(0, 2).toString('latin1');
  if (algorithm !== 'Ed' && algorithm !== 'ED') {
    fail(`${label}: unsupported minisign signature algorithm (expected Ed25519)`);
  }
  const keyId = signatureRaw.subarray(2, 10);
  const signature = signatureRaw.subarray(10, 74);
  const globalSignature = decodeBase64Strict(lines[3], `${label} global signature line`);
  if (globalSignature.length !== 64) {
    fail(`${label} minisign global signature must be 64 bytes, got ${globalSignature.length}`);
  }
  const trustedCommentBody = lines[2].slice('trusted comment: '.length);
  return {
    algorithm,
    keyId,
    signature,
    globalSignature,
    trustedComment: trustedCommentBody,
    untrustedComment: lines[0],
  };
}

function verifyParsedSignature(assetPath, parsed, publicKey) {
  if (!publicKey.keyId.equals(parsed.keyId)) {
    fail(
      `signature key id ${parsed.keyId.toString('hex').toUpperCase()} does not match configured updater pubkey ${publicKey.keyIdHex}`,
    );
  }
  let message;
  if (parsed.algorithm === 'ED') {
    const hash = crypto.createHash('blake2b512');
    const fd = fs.openSync(assetPath, 'r');
    try {
      const chunk = Buffer.allocUnsafe(1024 * 1024);
      let bytesRead;
      while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
        hash.update(chunk.subarray(0, bytesRead));
      }
    } finally {
      fs.closeSync(fd);
    }
    message = hash.digest();
  } else {
    // Legacy minisign (not prehashed): Ed25519 over the raw file bytes.
    message = fs.readFileSync(assetPath);
  }
  const ok = crypto.verify(null, message, publicKey.keyObject, parsed.signature);
  if (!ok) fail(`minisign signature does not match ${assetPath}`);
  const globalMessage = Buffer.concat([parsed.signature, Buffer.from(parsed.trustedComment, 'utf8')]);
  const globalOk = crypto.verify(null, globalMessage, publicKey.keyObject, parsed.globalSignature);
  if (!globalOk) fail(`minisign trusted comment is not covered by the global signature for ${assetPath}`);
}

function verifyAssetAndSig(assetPath, sigPath, publicKey) {
  if (!fs.existsSync(assetPath) || !fs.statSync(assetPath).isFile()) fail(`updater asset not found: ${assetPath}`);
  if (fs.statSync(assetPath).size === 0) fail(`updater asset is empty: ${assetPath}`);
  if (!fs.existsSync(sigPath) || !fs.statSync(sigPath).isFile()) fail(`updater signature file not found: ${sigPath}`);
  const sigText = fs.readFileSync(sigPath, 'utf8');
  const parsed = parseSignatureFile(sigText, sigPath);
  verifyParsedSignature(assetPath, parsed, publicKey);
  return { parsed, normalizedSignature: sigText.replace(/[\r\n]/g, '').trim() };
}

function parseArgs(argv) {
  const args = {
    config: DEFAULT_CONFIG,
    checkConfig: false,
    pairs: [],
    manifest: null,
    dist: null,
  };
  let currentAsset = null;
  let currentSig = null;
  const flushPair = () => {
    if (currentAsset || currentSig) {
      if (!currentAsset || !currentSig) fail('--asset and --sig must be provided together');
      args.pairs.push({ asset: currentAsset, sig: currentSig });
      currentAsset = null;
      currentSig = null;
    }
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) fail(`${arg} requires a value`);
      return argv[i];
    };
    switch (arg) {
      case '--config':
        args.config = path.resolve(next());
        break;
      case '--check-config':
        args.checkConfig = true;
        break;
      case '--asset':
        flushPair();
        currentAsset = path.resolve(next());
        break;
      case '--sig':
        currentSig = path.resolve(next());
        break;
      case '--manifest':
        args.manifest = path.resolve(next());
        break;
      case '--dist':
        args.dist = path.resolve(next());
        break;
      case '-h':
      case '--help':
        console.log(
          'Usage: verify-updater-signatures.mjs [--config PATH] (--check-config | --asset FILE --sig FILE ... | --manifest latest.json --dist DIR)',
        );
        process.exit(0);
        break;
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  flushPair();
  return args;
}

function verifyFromManifest(manifestPath, distDir, publicKey) {
  if (!fs.existsSync(manifestPath)) fail(`manifest not found: ${manifestPath}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(`invalid JSON in ${manifestPath}: ${error.message}`);
  }
  const platforms = manifest?.platforms;
  if (!platforms || typeof platforms !== 'object') fail(`${manifestPath}: platforms object is missing`);
  const names = Object.keys(platforms);
  if (names.length === 0) fail(`${manifestPath}: platforms is empty`);
  for (const name of names) {
    const entry = platforms[name];
    if (!entry || typeof entry.url !== 'string' || typeof entry.signature !== 'string' || !entry.signature) {
      fail(`${manifestPath}: platform ${name} must have non-empty url and signature strings`);
    }
    let assetName;
    try {
      assetName = decodeURIComponent(path.posix.basename(new URL(entry.url).pathname));
    } catch (error) {
      fail(`${manifestPath}: platform ${name} has an invalid url: ${entry.url}`);
    }
    const assetPath = path.join(distDir, assetName);
    const sigPath = `${assetPath}.sig`;
    const { normalizedSignature } = verifyAssetAndSig(assetPath, sigPath, publicKey);
    if (normalizedSignature !== entry.signature) {
      fail(`${manifestPath}: platform ${name} signature does not exactly match ${path.basename(sigPath)}`);
    }
    console.log(`OK ${name}: ${assetName} signature verified against plugin pubkey`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { config, pubkey, endpoints } = readUpdaterConfig(args.config);
  const publicKey = parsePublicKey(pubkey, args.config);

  if (args.checkConfig) {
    if (!config?.bundle || config.bundle.createUpdaterArtifacts !== true) {
      fail(`${args.config}: bundle.createUpdaterArtifacts must be true for updater builds`);
    }
    console.log(
      `OK updater config: pubkey ${publicKey.keyIdHex}, ${endpoints.length} endpoint(s), createUpdaterArtifacts=true`,
    );
    return;
  }

  if (args.pairs.length === 0 && !args.manifest) {
    fail('nothing to verify: pass --asset/--sig pairs, --manifest with --dist, or --check-config');
  }
  for (const pair of args.pairs) {
    verifyAssetAndSig(pair.asset, pair.sig, publicKey);
    console.log(`OK ${path.basename(pair.asset)}: minisign signature verified against plugin pubkey`);
  }
  if (args.manifest) {
    if (!args.dist) fail('--manifest requires --dist DIR');
    verifyFromManifest(args.manifest, args.dist, publicKey);
  }
}

try {
  main();
} catch (error) {
  if (error instanceof VerifyError) {
    console.error(`verify-updater-signatures: ${error.message}`);
  } else {
    console.error(`verify-updater-signatures: unexpected error: ${error?.stack ?? error}`);
  }
  process.exit(1);
}
