#pragma once

#include <string>

namespace LocalHttpServerTurboModule {

class LocalHttpServerSpec {
protected:
  LocalHttpServerSpec() = default;
  virtual ~LocalHttpServerSpec() = default;

public:
  virtual std::string startServer(double port, std::string rootDir) = 0;
  virtual std::string rotatePairingPin() = 0;
  virtual std::string startCompanionServer(double port) = 0;
  virtual void stopCompanionServer() = 0;
  virtual bool isCompanionRunning() = 0;
  virtual void setCompanionState(std::string json) = 0;
  virtual std::string consumeCompanionCommands() = 0;
  virtual void stopServer() = 0;
  virtual std::string consumePairedAuth() = 0;
  virtual void setDiagnostics(std::string json) = 0;
  virtual std::string readStorage(std::string key) = 0;
  virtual bool writeStorage(std::string key, std::string value) = 0;
  virtual bool deleteStorage(std::string key) = 0;
};

} // namespace LocalHttpServerTurboModule
