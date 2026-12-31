const store = new Map<string, string>();
let currentPin = '123456';

const LocalHttpServer = {
  startServer: (port: number, _rootDir: string) =>
    JSON.stringify({
      ok: true,
      port,
      pin: currentPin,
      expiresAtMs: Date.now() + 600000,
    }),
  rotatePairingPin: () => {
    currentPin = '654321';
    return JSON.stringify({
      pin: currentPin,
      expiresAtMs: Date.now() + 600000,
    });
  },
  stopServer: () => {},
  consumePairedAuth: () => '',
  setDiagnostics: (_json: string) => {},
  readStorage: (key: string) => store.get(key) ?? '',
  writeStorage: (key: string, value: string) => {
    store.set(key, value);
    return true;
  },
  deleteStorage: (key: string) => {
    store.delete(key);
    return true;
  },
};

export default LocalHttpServer;
