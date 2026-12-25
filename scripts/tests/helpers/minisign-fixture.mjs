#!/usr/bin/env node
// Test-only minisign key/signature generator for release script fixtures.
// Keys live only in a caller-provided temporary directory; never use for real releases.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function die(message) {
  console.error(`minisign-fixture: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: minisign-fixture.mjs generate --key-file FILE --pubkey-out FILE\n' +
          '       minisign-fixture.mjs sign --key-file FILE --asset FILE --sig-out FILE [--version V] [--legacy]',
      );
      process.exit(0);
    }
    if (!arg.startsWith('--')) die(`unexpected argument: ${arg}`);
    if (arg === '--legacy') {
      args.legacy = true;
      continue;
    }
    i += 1;
    if (i >= argv.length) die(`${arg} requires a value`);
    args[arg.slice(2)] = argv[i];
  }
  return args;
}

function privateKeyFromSeed(seed) {
  return crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

function publicKeyFromSeed(seed) {
  const privateKey = privateKeyFromSeed(seed);
  const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return { privateKey, publicRaw: spki.subarray(spki.length - 32) };
}

function generate(args) {
  if (!args['key-file'] || !args['pubkey-out']) die('generate requires --key-file and --pubkey-out');
  const seed = crypto.randomBytes(32);
  const keyId = crypto.randomBytes(8);
  const { publicRaw } = publicKeyFromSeed(seed);
  fs.writeFileSync(
    args['key-file'],
    `${JSON.stringify({ seed: seed.toString('base64'), keyId: keyId.toString('base64') }, null, 2)}\n`,
    { mode: 0o600 },
  );
  const pubBox = `untrusted comment: minisign public key: ${keyId.toString('hex').toUpperCase()}\n${Buffer.concat([
    Buffer.from('Ed', 'latin1'),
    keyId,
    publicRaw,
  ]).toString('base64')}\n`;
  const tauriPubkey = Buffer.from(pubBox, 'utf8').toString('base64');
  fs.writeFileSync(args['pubkey-out'], `${tauriPubkey}\n`);
}

function sign(args) {
  if (!args['key-file'] || !args.asset || !args['sig-out']) {
    die('sign requires --key-file, --asset, and --sig-out');
  }
  const keyData = JSON.parse(fs.readFileSync(args['key-file'], 'utf8'));
  const seed = Buffer.from(keyData.seed, 'base64');
  const keyId = Buffer.from(keyData.keyId, 'base64');
  if (seed.length !== 32 || keyId.length !== 8) die('invalid fixture key file');
  const { privateKey } = publicKeyFromSeed(seed);
  const data = fs.readFileSync(args.asset);
  const legacy = Object.prototype.hasOwnProperty.call(args, 'legacy');
  const signedPayload = legacy ? data : crypto.createHash('blake2b512').update(data).digest();
  const signature = crypto.sign(null, signedPayload, privateKey);
  if (signature.length !== 64) die('unexpected Ed25519 signature length');
  const fileName = path.basename(args.asset);
  const trusted = `timestamp:${Math.floor(Date.now() / 1000)}\tfile:${fileName}${
    args.version ? `\tversion:${args.version}` : ''
  }`;
  const globalSignature = crypto.sign(
    null,
    Buffer.concat([signature, Buffer.from(trusted, 'utf8')]),
    privateKey,
  );
  const box = [
    'untrusted comment: signature from tauri secret key',
    Buffer.concat([Buffer.from(legacy ? 'Ed' : 'ED', 'latin1'), keyId, signature]).toString('base64'),
    `trusted comment: ${trusted}`,
    globalSignature.toString('base64'),
  ].join('\n');
  fs.writeFileSync(args['sig-out'], Buffer.from(`${box}\n`, 'utf8').toString('base64'));
}

const [command, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
if (command === 'generate') generate(args);
else if (command === 'sign') sign(args);
else die(`unknown command: ${command ?? '(none)'}`);
