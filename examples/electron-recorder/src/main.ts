import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import {
  MeetingCaptureSdk,
  StubNativeBridge,
  type PermissionType,
} from 'meeting-capture-kit';

let mainWindow: BrowserWindow | null = null;
const sdk = new MeetingCaptureSdk();
const bridge = new StubNativeBridge();

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 680,
    title: 'meeting-capture-kit Recorder Example',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

async function setupSdk(): Promise<void> {
  await sdk.init({ nativeBridge: bridge });

  sdk.on('meeting-detected', (evt) =>
    sendToRenderer('mck:meeting-detected', evt)
  );
  sdk.on('meeting-closed', (evt) => sendToRenderer('mck:meeting-closed', evt));
  sdk.on('recording-started', (evt) =>
    sendToRenderer('mck:recording-started', evt)
  );
  sdk.on('recording-stopped', (evt) =>
    sendToRenderer('mck:recording-stopped', evt)
  );
  sdk.on('speaker-event', (evt) => sendToRenderer('mck:speaker-event', evt));
  sdk.on('transcript', (evt) => sendToRenderer('mck:transcript', evt));
  sdk.on('error', (evt) => sendToRenderer('mck:error', evt));

  ipcMain.handle('mck:check-permissions', () => sdk.checkPermissions());
  ipcMain.handle('mck:request-permission', (_evt, perm: PermissionType) =>
    sdk.requestPermission(perm)
  );
  ipcMain.handle('mck:prepare-desktop-audio', () =>
    sdk.prepareDesktopAudioRecording()
  );
  ipcMain.handle('mck:start-recording', (_evt, windowId: string) =>
    sdk.startRecording({ windowId })
  );
  ipcMain.handle('mck:stop-recording', (_evt, windowId: string) =>
    sdk.stopRecording(windowId)
  );
}

app.whenReady().then(async () => {
  await setupSdk();
  await createWindow();
});

app.on('window-all-closed', async () => {
  await sdk.shutdown();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
