const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..');
// Path to the built app resources (assuming darwin arm64)
// We'll search for the .app directory in dist
const distDir = path.join(appRoot, 'apps', 'desktop-ui', 'dist');
let appBundlePath = null;
const entries = fs.readdirSync(distDir);
for (const entry of entries) {
  if (entry.endsWith('.app')) {
    appBundlePath = path.join(distDir, entry);
    break;
  }
}
if (!appBundlePath) {
  console.error('Could not find .app bundle in', distDir);
  process.exit(1);
}
console.log(`App bundle: ${appBundlePath}`);

const resourcesDir = path.join(appBundlePath, 'Contents', 'Resources');
const daemonDir = path.join(resourcesDir, 'daemon');
const nodeModulesDir = path.join(daemonDir, 'node_modules');

if (!fs.existsSync(nodeModulesDir)) {
  console.log(`Daemon node_modules not found at ${nodeModulesDir}, nothing to clean`);
  process.exit(0);
}

console.log(`Cleaning daemon node_modules at ${nodeModulesDir}`);

// Read daemon's package.json to get devDependencies
const daemonPkgPath = path.join(appRoot, 'apps', 'daemon', 'package.json');
let daemonPkg;
try {
  daemonPkg = JSON.parse(fs.readFileSync(daemonPkgPath, 'utf8'));
} catch (e) {
  console.error(`Failed to read daemon package.json: ${e.message}`);
  process.exit(1);
}
const devDeps = daemonPkg.devDependencies || {};
const devDepNames = Object.keys(devDeps);
console.log(`Dev dependencies to remove: ${devDepNames.join(', ')}`);

// Remove each devDependency from node_modules
for (const depName of devDepNames) {
  const depPath = path.join(nodeModulesDir, depName);
  if (fs.existsSync(depPath)) {
    try {
      fs.rmSync(depPath, { recursive: true, force: true });
      console.log(`Removed ${depName}`);
    } catch (e) {
      console.warn(`Failed to remove ${depPath}: ${e.message}`);
    }
  }
}

// Also remove .bin directory
const binDir = path.join(nodeModulesDir, '.bin');
if (fs.existsSync(binDir)) {
  try {
    fs.rmSync(binDir, { recursive: true, force: true });
    console.log('Removed .bin directory');
  } catch (e) {
    console.warn(`Failed to remove .bin directory: ${e.message}`);
  }
}

console.log('Cleanup complete');