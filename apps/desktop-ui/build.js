const { build } = require('electron-builder');
const path = require('path');
const fs = require('fs');

const appDir = __dirname; // apps/desktop-ui
const daemonPkgPath = path.join(appDir, '..', 'daemon', 'package.json');

// Read daemon's package.json to get devDependencies
let daemonPkg;
try {
  daemonPkg = JSON.parse(fs.readFileSync(daemonPkgPath, 'utf8'));
} catch (e) {
  console.error(`Failed to read daemon package.json at ${daemonPkgPath}:`, e);
  process.exit(1);
}
const devDeps = daemonPkg.devDependencies || {};
const devDepNames = Object.keys(devDeps);

async function buildApp() {
  await build({
    // The config from package.json's "build" field is used automatically
    afterPack: async (context) => {
      const appOutDir = context.appOutDir; // e.g., .../dist/mac-arm64/Yuri.app
      const resourcesDir = path.join(appOutDir, 'Contents', 'Resources');
      const daemonDir = path.join(resourcesDir, 'daemon');
      const nodeModulesDir = path.join(daemonDir, 'node_modules');

      if (!fs.existsSync(nodeModulesDir)) {
        console.log(`Daemon node_modules not found at ${nodeModulesDir}, skipping cleanup`);
        return;
      }

      console.log(`Cleaning daemon node_modules at ${nodeModulesDir}`);
      // Remove each devDependency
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
    }
  });
}

buildApp().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});