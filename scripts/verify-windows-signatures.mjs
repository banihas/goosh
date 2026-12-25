#!/usr/bin/env node
// Validates Authenticode signature metadata collected by verify-windows-release.ps1
// (Get-AuthenticodeSignature) without needing Windows to run the checks.
//
// Usage:
//   powershell ... | node scripts/verify-windows-signatures.mjs \
//     --expected-thumbprint <SHA1> [--expected-subject <substring>] [--input <json-file>]
import fs from 'node:fs';
import process from 'node:process';

class VerifyError extends Error {}

function fail(message) {
  throw new VerifyError(message);
}

function parseArgs(argv) {
  const args = { expectedThumbprint: '', expectedSubject: '', input: '-' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) fail(`${arg} requires a value`);
      return argv[i];
    };
    switch (arg) {
      case '--expected-thumbprint':
        args.expectedThumbprint = next();
        break;
      case '--expected-subject':
        args.expectedSubject = next();
        break;
      case '--input':
        args.input = next();
        break;
      case '-h':
      case '--help':
        console.log(
          'Usage: verify-windows-signatures.mjs --expected-thumbprint <SHA1> [--expected-subject <substring>] [--input <file|->]',
        );
        process.exit(0);
        break;
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function normalizeThumbprint(value) {
  return String(value ?? '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
}

function isIsoDate(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const time = Date.parse(value);
  return Number.isFinite(time);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const expectedThumbprint = normalizeThumbprint(args.expectedThumbprint);
  if (!/^[0-9A-F]{40}$/.test(expectedThumbprint)) {
    fail('--expected-thumbprint must be a 40-character SHA-1 certificate thumbprint');
  }
  const raw = args.input === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(args.input, 'utf8');
  if (!raw.trim()) fail('no signature metadata received on input');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`signature metadata is not valid JSON: ${error.message}`);
  }
  const records = Array.isArray(parsed) ? parsed : [parsed];
  if (records.length === 0) fail('no files were checked');

  const errors = [];
  for (const record of records) {
    const label = record?.path || '(unknown file)';
    const recordErrors = [];
    if (!record || typeof record !== 'object') {
      errors.push('record is not an object');
      continue;
    }
    const recordError = (message) => recordErrors.push(message);
    if (typeof record.path !== 'string' || record.path.length === 0) {
      errors.push('record has no path');
    }
    if (record.status !== 'Valid') {
      recordError(
        `${label}: Authenticode status is ${JSON.stringify(record.status)} (${record.statusMessage ?? 'no message'}); expected "Valid"`,
      );
    }
    if (!record.signerSubject) {
      recordError(`${label}: no signer certificate subject`);
    } else if (args.expectedSubject && !String(record.signerSubject).includes(args.expectedSubject)) {
      recordError(
        `${label}: signer subject ${JSON.stringify(record.signerSubject)} does not contain expected ${JSON.stringify(args.expectedSubject)}`,
      );
    }
    if (normalizeThumbprint(record.signerThumbprint) !== expectedThumbprint) {
      recordError(
        `${label}: signer thumbprint ${JSON.stringify(record.signerThumbprint)} does not match expected ${expectedThumbprint}`,
      );
    }
    if (!isIsoDate(record.signerNotAfter)) {
      recordError(`${label}: signer certificate expiry is missing or invalid`);
    }
    if (!record.timestamperSubject) {
      recordError(`${label}: signature is not timestamped (no TimeStamperCertificate)`);
    }
    if (!isIsoDate(record.timestamperNotAfter)) {
      recordError(`${label}: timestamp certificate expiry is missing or invalid`);
    }
    if (record.chainValid !== true) {
      recordError(`${label}: signer certificate chain did not build to a trusted root`);
    }
    let chainStatus = null;
    if (Array.isArray(record.chainStatus)) {
      chainStatus = record.chainStatus;
    } else if (typeof record.chainStatus === 'string') {
      // PowerShell ConvertTo-Json can unwrap a single-item array property.
      chainStatus = [record.chainStatus];
    }
    if (chainStatus === null) {
      recordError(`${label}: chain status list is missing`);
    } else {
      const badChain = chainStatus.filter((status) => status && status !== 'NoError');
      if (badChain.length > 0) {
        recordError(`${label}: certificate chain has errors: ${badChain.join(', ')}`);
      }
    }
    if (recordErrors.length === 0) {
      console.log(`OK ${label}: Authenticode ${record.status}, signer thumbprint ${expectedThumbprint}, timestamped`);
    } else {
      errors.push(...recordErrors);
    }
  }

  if (errors.length > 0) {
    for (const error of errors) console.error(`verify-windows-signatures: ${error}`);
    process.exit(1);
  }
}

try {
  main();
} catch (error) {
  if (error instanceof VerifyError) {
    console.error(`verify-windows-signatures: ${error.message}`);
  } else {
    console.error(`verify-windows-signatures: unexpected error: ${error?.stack ?? error}`);
  }
  process.exit(1);
}
