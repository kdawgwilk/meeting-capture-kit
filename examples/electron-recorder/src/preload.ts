import { contextBridge, ipcRenderer } from 'electron';
import type { PermissionType } from 'meeting-capture-kit';

contextBridge.exposeInMainWorld('meetingCapture', {
  checkPermissions: () => ipcRenderer.invoke('mck:check-permissions'),
  requestPermission: (permission: PermissionType) =>
    ipcRenderer.invoke('mck:request-permission', permission),
  prepareDesktopAudio: () => ipcRenderer.invoke('mck:prepare-desktop-audio'),
  startRecording: (windowId: string) =>
    ipcRenderer.invoke('mck:start-recording', windowId),
  stopRecording: (windowId: string) =>
    ipcRenderer.invoke('mck:stop-recording', windowId),
  onEvent: (channel: string, listener: (payload: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) =>
      listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
