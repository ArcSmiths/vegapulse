import type {KeplerTurboModule} from '@amazon-devices/keplerscript-turbomodule-api';
import {TurboModuleRegistry} from '@amazon-devices/keplerscript-turbomodule-api';

export interface LocalHttpServer extends KeplerTurboModule {
  startServer: (port: number, rootDir: string) => string;
  startCompanionServer: (port: number) => string;
  stopCompanionServer: () => void;
  isCompanionRunning: () => boolean;
  setCompanionState: (json: string) => void;
  consumeCompanionCommands: () => string;
  rotatePairingPin: () => string;
  stopServer: () => void;
  consumePairedAuth: () => string;
  setDiagnostics: (json: string) => void;
  readStorage: (key: string) => string;
  writeStorage: (key: string, value: string) => boolean;
  deleteStorage: (key: string) => boolean;
}

export default TurboModuleRegistry.getEnforcing<LocalHttpServer>(
  'LocalHttpServer',
);
