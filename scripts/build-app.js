const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..');
// Determine where electron-builder puts the app resources
const distDir = path.join(appRoot, 'apps', 'desktop-ui', 'dist');
let resourcesDir = path.join(distDir, 'mac', 'Yuri.app', 'Contents', 'Resources');
// If not exists, try to find any .app directory
if (!fs.existsSync(resourcesDir)) {
  const possible = fs.readdirSync(distDir).filter(f => f.endsWith('.app'));
  if (possible.length) {
    const appPath = path.join(distDir, possible[0]);
    resourcesDir = path.join(appPath, 'Contents', 'Resources');
  }
}
console.log(`Resources directory: ${resourcesDir}`);

const daemonDestDir = path.join(resourcesDir, 'daemon');
if (!fs.existsSync(daemonDestDir)) {
  fs.mkdirSync(daemonDestDir, { recursive: true });
}

// Function to copy directory recursively
function copyDir(src, dest) {
  if (!fs.existsSync(src)) {
    console.warn(`Source ${src} does not exist, skipping`);
    return;
  }
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      // Skip .bin directory as it contains platform-specific scripts not needed
      if (entry.name === '.bin') return;
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// 1. Copy the daemon's compiled output (dist)
const daemonDistSrc = path.join(appRoot, 'apps', 'daemon', 'dist');
const daemonDistDest = path.join(daemonDestDir, 'dist');
console.log(`Copying daemon dist from ${daemonDistSrc} to ${daemonDistDest}`);
copyDir(daemonDistSrc, daemonDistDest);

// 2. Copy the daemon's node_modules, but we will prune devDependencies afterward
const daemonNodeModulesSrc = path.join(appRoot, 'apps', 'daemon', 'node_modules');
const daemonNodeModulesDest = path.join(daemonDestDir, 'node_modules');
console.log(`Copying daemon node_modules from ${daemonNodeModulesSrc} to ${daemonNodeModulesDest}`);
copyDir(daemonNodeModulesSrc, daemonNodeModulesDev);

// 3. Prune devDependencies from the copied node_modules
const daemonPackageJsonPath = path.join(appRoot, 'apps', 'daemon', 'package.json');
if (fs.existsSync(daemonPackageJsonPath)) {
  const daemonPackageJson = JSON.parse(fs.readFileSync(daemonPackageJsonPath, 'utf8'));
  const devDeps = daemonPackageJson.devDependencies || {};
  const devDepNames = Object.keys(devDeps);
  console.log(`Pruning devDependencies: ${devDepNames.join(', ')}`);
  const nodeModulesDir = daemonNodeModulesDest;
  if (fs.existsSync(nodeModulesDir)) {
    const entries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      // Skip scoped packages that are not in devDeps? We'll check by name.
      // Also skip .bin (already skipped in copy, but double-check)
      if (name === '.bin') {
        const binPath = path.join(nodeModulesDir, name);
        fs.rmSync(binPath, { recursive: true, force: true });
        continue;
      }
      // Check if this package is a devDependency
      if (devDepNames.includes(name)) {
        const depPath = path.join(nodeModulesDir, name);
        console.log(`Removing devDependency: ${name}`);
        fs.rmSync(depPath, { recursive: true, force: true });
      }
      // For scoped packages, e.g., @types/node, we need to check the scope.
      // However, the devDependencies might list @types/node, so the above will catch it.
      // If the devDependency is written as a scope (e.g., @types) we would need to check differently.
      // But typically, devDependencies are exact package names.
    }
  }
} else {
  console.warn(`Daemon package.json not found at ${daemonPackageJsonPath}`);
}

// 4. Ensure the daemon's main entry point exists (we expect the daemon to be started from dist/index.js)
//    But note: we copied the dist folder, so the main entry is at daemon/dist/index.js
//    We'll adjust the main process to look for daemon/dist/index.js
console.log('Finished preparing daemon resources.');