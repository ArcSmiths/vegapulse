jest.mock('../src/turbo-modules/LocalHttpServer');

import LocalHttpServer from '../src/turbo-modules/LocalHttpServer';

describe('LocalHttpServer', () => {
  it('starts with the remote disabled and exposes its lifecycle', () => {
    expect(LocalHttpServer.isCompanionRunning()).toBe(false);
    expect(JSON.parse(LocalHttpServer.startCompanionServer(18889)).ok).toBe(
      true,
    );
    LocalHttpServer.setCompanionState('{}');
    expect(LocalHttpServer.consumeCompanionCommands()).toBe('[]');
    LocalHttpServer.stopCompanionServer();
    expect(LocalHttpServer.isCompanionRunning()).toBe(false);
  });

  it('exposes hardened loopback server, PIN rotation, diagnostics, and storage API', () => {
    expect(typeof LocalHttpServer.startServer).toBe('function');
    expect(typeof LocalHttpServer.rotatePairingPin).toBe('function');
    expect(typeof LocalHttpServer.stopServer).toBe('function');
    expect(typeof LocalHttpServer.consumePairedAuth).toBe('function');
    expect(typeof LocalHttpServer.setDiagnostics).toBe('function');
    expect(typeof LocalHttpServer.readStorage).toBe('function');
    expect(typeof LocalHttpServer.writeStorage).toBe('function');
    expect(typeof LocalHttpServer.deleteStorage).toBe('function');
  });
});
