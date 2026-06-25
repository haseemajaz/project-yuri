// electron-builder.config.js
const path = require('path');

module.exports = {
  "appId": "com.yuri.app",
  "productName": "Yuri",
  "copyright": "Copyright © 2025 Yuri",
  "mac": {
    "target": "dmg",
    "icon": "app-logo-512.png",
    "category": "public.app-category.developer-tools",
    "hardenedRuntime": false,
    "identity": null,
    "extendInfo": {
      "NSHighResolutionCapable": true,
      "LSApplicationCategoryType": "public.app-category.developer-tools"
    }
  },
  "win": {
    "target": "nsis",
    "icon": "app-logo-512.png"
  },
  "linux": {
    "target": "AppImage",
    "icon": "app-logo-512.png",
    "category": "Development"
  },
  "nsis": {
    "oneClick": false,
    "allowToChangeInstallationDirectory": true,
    "createDesktopShortcut": true,
    "createStartMenuShortcut": true
  },
  "extraResources": [
    {
      "from": "../daemon/dist",
      "to": "daemon/dist"
    },
    {
      "from": "../daemon/package.json",
      "to": "daemon/package.json"
    }
  ]
};
