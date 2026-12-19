'use strict';
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'stub-preload.js'), contextIsolation: true,
      backgroundThrottling: false,
      additionalArguments: process.argv.includes('--update-probe') ? ['--update-probe'] : [],
    },
  });
  return win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}).catch((error) => { console.error(error); app.exit(1); });
