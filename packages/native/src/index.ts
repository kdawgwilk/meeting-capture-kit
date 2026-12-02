export type SupportedOs = 'darwin' | 'win32' | 'linux' | 'unsupported';

export interface NativeCapabilities {
  os: SupportedOs;
  arch: NodeJS.Architecture;
  nativeBinaryAvailable: boolean;
  supportsSystemAudioCapture: boolean;
  supportsAccessibilityInspection: boolean;
}

export function getNativeCapabilities(): NativeCapabilities {
  const platform = process.platform;
  const os: SupportedOs =
    platform === 'darwin' || platform === 'win32' || platform === 'linux'
      ? platform
      : 'unsupported';

  return {
    os,
    arch: process.arch,
    nativeBinaryAvailable: false,
    supportsSystemAudioCapture: os === 'darwin' || os === 'win32',
    supportsAccessibilityInspection: os === 'darwin' || os === 'win32',
  };
}
