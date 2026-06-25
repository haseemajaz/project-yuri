const { build } = require('electron-builder');
const path = require('path');
const fs = require('fs');

const appDir = __dirname;
const pkg = require('./package.json');

async function buildApp() {
  // Build options from package.json
  const buildOptions = pkg.build || {};

  // Define the afterPack hook to clean up daemon's node_modules (remove devDependencies)
  const afterPack = async (context) => {
    const appOutDir = context.appOutDir; // e.g., .../dist/mac-arm64/Yuri.app
    const resourcesDir = path.join(appOutDir, 'Contents', 'Resources');
    const daemonDir = path.join(resourcesDir, 'daemon');
    const nodeModulesDir = path.join(daemonDir, 'node_modules');

    if (!fs.existsSync(nodeModulesDir)) {
      console.log(`Daemon node_modules not found at ${nodeModulesDir}, skipping cleanup`);
      return;
    }

    // Read daemon's package.json to get devDependencies
    const daemonPkgPath = path.join(appDir, '..', '..', 'apps', 'daemon', 'package.json');
    let daemonPkg;
    try {
      daemonPkg = JSON.parse(fs.readFileSync(daemonPkgPath, 'utf8'));
    } catch (e) {
      console.warn(`Could not read daemon package.json at ${daemonPkgPath}: ${e.message}`);
      return;
    }

    const devDeps = daemonPkg.devDependencies || {};
    const devDepNames = Object.keys(devDeps);
    if (devDepNames.length === 0) {
      console.log('No devDependencies to prune in daemon');
      return;
    }

    console.log(`Pruning devDependencies from daemon node_modules: ${devDepNames.join(', ')}`);

    // Remove each devDependency from the node_modules directory
    for (const depName of devDepNames) {
      const depPath = path.join(nodeModulesDir, depName);
      if (fs.existsSync(depPath)) {
        try {
          fs.rmSync(depPath, { recursive: true, force: true });
          console.log(`Removed ${depPath}`);
        } catch (e) {
          console.warn(`Failed to remove ${depPath}: ${e.message}`);
        }
      }
      // Also remove scoped packages if they appear as a directory (e.g., @types/node)
      // Note: The above loop already handles scoped packages because depName includes the scope.
    }

    // Remove .bin directory if empty (optional)
    const binDir = path.join(nodeModulesDir, '.bin');
    if (fs.existsSync(binDir)) {
      try {
        fs.rmSync(binDir, { recursive: true, force: true });
        console.log(`Removed .bin directory`);
      } catch (e) {
        console.warn(`Failed to remove .bin directory: ${e.message}`);
      }
    }
  };

  // Run the build with the afterPack hook
  await build({
    ...buildOptions,
    afterPack
  });
}

buildApp().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});