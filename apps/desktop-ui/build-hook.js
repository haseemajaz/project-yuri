const path = require('path');
const fs = require('fs');

module.exports = async function (context) {
  const appOutDir = context.appOutDir; // e.g., .../dist/mac-arm64/Yuri.app
  const resourcesDir = path.join(appOutDir, 'Contents', 'Resources');
  const daemonDir = path.join(resourcesDir, 'daemon');
  const nodeModulesDir = path.join(daemonDir, 'node_modules');

  if (!fs.existsSync(nodeModulesDir)) {
    console.log(`Daemon node_modules not found at ${nodeModulesDir}, skipping cleanup`);
    return;
  }

  console.log(`Cleaning daemon node_modules at ${nodeModulesDir}`);

  // Get the daemon's package.json to read devDependencies
  // The daemon's package.json is located at: <project root>/apps/daemon/package.json
  // We need to compute the project root from the current file.
  // Since this file is in apps/desktop-ui/build-hook.js, we can go up two levels to get the project root.
  const appDir = path.resolve(__dirname, '..'); // apps/desktop-ui
  const projectRoot = path.resolve(appDir, '..'); // project root
  const daemonPkgPath = path.join(projectRoot, 'apps', 'daemon', 'package.json');
  let daemonPkg;
  try {
    daemonPkg = JSON.parse(fs.readFileSync(daemonPkgPath, 'utf8'));
  } catch (e) {
    console.warn(`Could not read daemon package.json at ${daemonPkgPath}: ${e.message}`);
    return;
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
        console.log(`Removed devDependency: ${depName}`);
      } catch (e) {
        console.warn(`Failed to remove ${depPath}: ${e.message}`);
      }
    }
  }

  // Remove .bin directory
  const binDir = path.join(nodeModulesDir, '.bin');
  if (fs.existsSync(binDir)) {
    try {
      fs.rmSync(binDir, { recursive: true, force: true });
      console.log('Removed .bin directory');
    } catch (e) {
      console.warn(`Failed to remove .bin directory: ${e.message}`);
    }
  }
};