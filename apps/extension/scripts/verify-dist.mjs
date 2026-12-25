import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const errors = [];

function fail(message) {
  errors.push(message);
}

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

if (!existsSync(dist)) {
  fail('dist/ does not exist; run the build first.');
} else {
  const manifestPath = join(dist, 'manifest.json');
  let manifest = null;
  if (!existsSync(manifestPath)) {
    fail('dist/manifest.json is missing.');
  } else {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      fail(`dist/manifest.json is not valid JSON: ${error.message}`);
    }
  }

  if (manifest) {
    if (manifest.manifest_version !== 3) fail('manifest_version must be 3.');
    if (manifest.name !== 'Goosh Web Clipper') fail('unexpected extension name.');
    if (manifest.version !== '0.1.0') fail('unexpected extension version.');
    if (manifest.description !== undefined && /https?:\/\//.test(manifest.description)) {
      fail('manifest description contains a remote URL.');
    }
    const permissions = [...(manifest.permissions ?? [])].sort().join(',');
    if (permissions !== 'activeTab,scripting,storage') {
      fail(`unexpected permissions: ${permissions || '(none)'}`);
    }
    for (const forbidden of [
      'host_permissions',
      'optional_host_permissions',
      'content_scripts',
      'background',
      'externally_connectable',
      'web_accessible_resources',
      'update_url',
      'content_security_policy',
    ]) {
      if (forbidden in manifest) fail(`manifest must not declare ${forbidden}.`);
    }
    const referencedFiles = [
      manifest.action?.default_popup,
      manifest.options_ui?.page,
      ...Object.values(manifest.icons ?? {}),
      ...Object.values(manifest.action?.default_icon ?? {}),
    ].filter(Boolean);
    for (const file of referencedFiles) {
      if (typeof file !== 'string' || !existsSync(join(dist, file))) {
        fail(`manifest references missing file: ${String(file)}`);
      }
    }
    if (manifest.action?.default_popup !== 'popup.html') {
      fail('action.default_popup must be popup.html.');
    }
  }

  const htmlFiles = walk(dist).filter((file) => file.endsWith('.html'));
  if (!htmlFiles.some((file) => file.endsWith('popup.html'))) fail('popup.html missing from dist.');
  if (!htmlFiles.some((file) => file.endsWith('options.html'))) fail('options.html missing from dist.');
  for (const file of htmlFiles) {
    const html = readFileSync(file, 'utf8');
    if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
      fail(`inline script found in ${file}`);
    }
    if (/\son[a-z]+\s*=/i.test(html)) fail(`inline event handler in ${file}`);
    if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(html)) {
      fail(`remote URL asset in ${file}`);
    }
    if (/<iframe\b/i.test(html)) fail(`iframe found in ${file}`);
  }

  const cssFiles = walk(dist).filter((file) => file.endsWith('.css'));
  for (const file of cssFiles) {
    const css = readFileSync(file, 'utf8');
    if (/url\(\s*["']?https?:\/\//i.test(css) || /@import\s+(?:url\()?["']?https?:\/\//i.test(css)) {
      fail(`remote CSS asset in ${file}`);
    }
  }

  const jsFiles = walk(dist).filter((file) => file.endsWith('.js'));
  if (!jsFiles.some((file) => file.endsWith('extractor.js'))) {
    fail('dist/extractor.js missing (needed for on-demand injection).');
  } else {
    const extractor = readFileSync(join(dist, 'extractor.js'), 'utf8');
    if (!extractor.includes('__gooshExtractClip')) {
      fail('extractor.js does not expose __gooshExtractClip.');
    }
    if (/\bimport\s*\(/.test(extractor) || /\bimport\s+.*\bfrom\b/.test(extractor)) {
      fail('extractor.js must be a self-contained classic script.');
    }
  }
  for (const file of jsFiles) {
    const js = readFileSync(file, 'utf8');
    if (/\beval\s*\(/.test(js)) fail(`eval() found in ${file}`);
    if (/new\s+Function\s*\(/.test(js)) fail(`new Function() found in ${file}`);
    if (/importScripts\s*\(/.test(js)) fail(`importScripts() found in ${file}`);
    if (/(?:telemetry|analytics|google-analytics|segment\.io|mixpanel)/i.test(js)) {
      fail(`telemetry/analytics reference in ${file}`);
    }
    if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(js) && file.endsWith('extractor.js')) {
      fail(`remote asset reference in ${file}`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`verify-dist: ${error}`);
  process.exit(1);
}
console.log('verify-dist: manifest, permissions, local assets, and CSP checks passed.');
