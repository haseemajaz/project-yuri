const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: node add-js-extensions.js <dist-dir>');
  process.exit(1);
}

function processFile(filePath) {
  let content = fs.readFileSync(filePath, 'utf8');
  const original = content;

  // Match: from './path' or from '../path' where path has no extension
  // Handles both single and double quotes
  content = content.replace(
    /(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g,
    (match, prefix, importPath, suffix) => {
      // Skip if path already has an extension (.js, .mjs, .cjs, .node)
      if (/\.\w+$/.test(importPath)) return match;
      return prefix + importPath + '.js' + suffix;
    }
  );

  if (content !== original) {
    fs.writeFileSync(filePath, content, 'utf8');
    return true;
  }
  return false;
}

function walk(dir) {
  let changed = 0;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      changed += walk(fullPath);
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
      if (processFile(fullPath)) {
        console.log(`  fixed: ${path.relative(process.cwd(), fullPath)}`);
        changed++;
      }
    }
  }
  return changed;
}

console.log(`Adding .js extensions in ${dir}...`);
const count = walk(dir);
console.log(`Done. Fixed ${count} file(s).`);
