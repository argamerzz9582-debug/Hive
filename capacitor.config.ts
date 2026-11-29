import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'in.munderdifflin.office',
  appName: 'Munder Difflin',
  webDir: 'dist',
  backgroundColor: '#FFF8E7',
  androidStatusBar: {
    backgroundColor: '#FFF8E7',
    style: 'LIGHT'
  },
  android: {
    // Edge-to-edge: the app draws its own safe-area padding (CSS env()).
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false
  },
  server: {
    // Fully bundled — no remote server. androidScheme keeps relative base './' working.
    androidScheme: 'https'
  }
};

export default config;
