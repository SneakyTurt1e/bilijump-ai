'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sourceDir = path.join(root, 'BilibiliAiSkip');
const distDir = path.join(root, 'dist');
const outputDir = path.join(distDir, 'BilibiliAiSkip');

function fail(message) {
  console.error(`Build failed: ${message}`);
  process.exit(1);
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    fail(`无法读取 ${path.relative(root, filePath)}: ${error.message}`);
  }
}

function listFiles(dir, base = dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listFiles(absolute, base));
    else if (entry.isFile()) result.push(path.relative(base, absolute).replaceAll(path.sep, '/'));
  }
  return result;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function main() {
  const pkg = readJson(path.join(root, 'package.json'));
  const manifest = readJson(path.join(sourceDir, 'manifest.json'));
  if (manifest.manifest_version !== 3) fail('manifest 必须使用 Manifest V3');
  if (manifest.version !== pkg.version) {
    fail(`manifest 版本 ${manifest.version} 与 package.json 版本 ${pkg.version} 不一致`);
  }

  const files = listFiles(sourceDir);
  const fileSet = new Set(files);
  const referenced = new Set(['manifest.json']);

  const requireFile = value => {
    if (typeof value !== 'string' || !value) fail('manifest 中存在空资源路径');
    if (value.includes('*')) {
      const pattern = new RegExp(`^${value.split('*').map(escapeRegExp).join('.*')}$`);
      if (!files.some(file => pattern.test(file))) fail(`缺少资源: ${value}`);
    } else if (!fileSet.has(value.replace(/^\.\//, ''))) {
      fail(`缺少资源: ${value}`);
    }
    referenced.add(value);
  };

  for (const script of manifest.content_scripts || []) {
    for (const file of [...(script.js || []), ...(script.css || [])]) requireFile(file);
  }
  requireFile(manifest.background?.service_worker);
  requireFile(manifest.action?.default_popup);
  for (const icon of Object.values(manifest.icons || {})) requireFile(icon);
  for (const icon of Object.values(manifest.action?.default_icon || {})) requireFile(icon);
  for (const entry of manifest.web_accessible_resources || []) {
    for (const resource of entry.resources || []) requireFile(resource);
  }

  const popupHtml = fs.readFileSync(path.join(sourceDir, 'popup.html'), 'utf8');
  for (const match of popupHtml.matchAll(/<script\s+[^>]*src="([^"]+)"/g)) requireFile(match[1]);
  for (const file of [...referenced].filter(name => !name.includes('*'))) {
    if (file === 'manifest.json') continue;
    if (!fileSet.has(file.replace(/^\.\//, '')) && file !== manifest.action?.default_popup) {
      fail(`缺少被引用的资源: ${file}`);
    }
  }

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  fs.cpSync(sourceDir, outputDir, { recursive: true });
  console.log(`Built ${path.relative(root, outputDir)} (v${manifest.version}, ${files.length} files)`);
}

try {
  main();
} catch (error) {
  fail(error.message);
}
