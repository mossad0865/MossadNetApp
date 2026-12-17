import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mousaad.networkapp',
  appName: 'Mossad Net',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: true,
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#020617',
  },
};

export default config;
