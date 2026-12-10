const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('high-dpi-support', '1');
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 640,
    show: false,
    frame: false,
    resizable: false,
    webPreferences: { offscreen: true, deviceScaleFactor: 1 },
  });
  win.webContents.setFrameRate(30);
  await win.loadFile(path.join(__dirname, 'social-preview.html'));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1280, height: 640 });
  const out = path.join(__dirname, '..', 'docs', 'assets', 'social-preview-1280x640.png');
  fs.writeFileSync(out, img.toPNG());
  const size = img.getSize();
  console.log(`SAVED ${out} ${size.width}x${size.height}`);
  app.quit();
}).catch((err) => {
  console.error('RENDER_FAIL', err && err.stack ? err.stack : err);
  app.exit(1);
});
