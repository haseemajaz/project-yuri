const fs = require('fs');
const path = require('path');

const src = process.argv[2];
if (!src) {
  console.error('Usage: node resolve-symlinks.js <source-dir>');
  process.exit(1);
}

function copyRecursiveSync(src, dest) {
  const stats = fs.statSync(src);
  if (stats.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    const entries = fs.readdirSync(src);
    for (const entry of entries) {
      copyRecursiveSync(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.copyFileSync(src, dest);
  }
}

function resolveSymlinks(dir, depth = 0) {
  if (depth > 10) return;
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(fullPath);
      const resolvedTarget = path.resolve(dir, target);
      if (!fs.existsSync(resolvedTarget)) {
        // Broken symlink - remove it
        fs.unlinkSync(fullPath);
        console.log(`Removed broken symlink: ${fullPath}`);
      } else {
        // Resolve the symlink by copying the target content
        const targetStats = fs.statSync(resolvedTarget);
        fs.unlinkSync(fullPath);
        if (targetStats.isDirectory()) {
          copyRecursiveSync(resolvedTarget, fullPath);
        } else {
          fs.copyFileSync(resolvedTarget, fullPath);
        }
        console.log(`Resolved symlink: ${fullPath} -> ${resolvedTarget}`);
      }
    } else if (entry.isDirectory()) {
      resolveSymlinks(fullPath, depth + 1);
    }
  }
}

// First, remove broken symlinks at the top level
const topLevel = fs.readdirSync(src, { withFileTypes: true });
for (const entry of topLevel) {
  const fullPath = path.join(src, entry.name);
  if (entry.isSymbolicLink()) {
    const target = fs.readlinkSync(fullPath);
    const resolvedTarget = path.resolve(src, target);
    if (!fs.existsSync(resolvedTarget)) {
      fs.unlinkSync(fullPath);
      console.log(`Removed broken symlink: ${fullPath}`);
    }
  }
}

// Then resolve remaining symlinks recursively, excluding .bin
function resolveSymlinksExcludingBin(dir, depth = 0) {
  if (depth > 10) return;
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.bin') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(fullPath);
      const resolvedTarget = path.resolve(dir, target);
      if (!fs.existsSync(resolvedTarget)) {
        fs.unlinkSync(fullPath);
        console.log(`Removed broken symlink: ${fullPath}`);
      } else {
        const targetStats = fs.statSync(resolvedTarget);
        fs.unlinkSync(fullPath);
        if (targetStats.isDirectory()) {
          copyRecursiveSync(resolvedTarget, fullPath);
        } else {
          fs.copyFileSync(resolvedTarget, fullPath);
        }
        console.log(`Resolved symlink: ${fullPath} -> ${resolvedTarget}`);
      }
    } else if (entry.isDirectory()) {
      resolveSymlinksExcludingBin(fullPath, depth + 1);
    }
  }
}

resolveSymlinksExcludingBin(src);
console.log('Done resolving symlinks');
