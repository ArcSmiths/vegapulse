#pragma once

#include "generated/LocalHttpServerSpec.h"

#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace LocalHttpServerTurboModule {

class LocalHttpServer : public LocalHttpServerSpec {
public:
  LocalHttpServer();
  ~LocalHttpServer() noexcept override;

  std::string startServer(double port, std::string rootDir) override;
  std::string rotatePairingPin() override;
  std::string startCompanionServer(double port = 18889) override;
  void stopCompanionServer() override;
  bool isCompanionRunning() override;
  void setCompanionState(std::string json) override;
  std::string consumeCompanionCommands() override;
#ifdef VEGAPULSE_NATIVE_TEST
  void expireCompanionForTest(bool idle);
#endif
  void stopServer() override;
  std::string consumePairedAuth() override;
  void setDiagnostics(std::string json) override;
  std::string readStorage(std::string key) override;
  bool writeStorage(std::string key, std::string value) override;
  bool deleteStorage(std::string key) override;

private:
  struct WorkerEntry {
    int clientFd{-1};
    bool finished{false};
    std::thread thread;
  };

  bool handlePairRequest(const std::string& headersLower, const std::string& body,
                         int& statusOut, std::string& responseBodyOut);
  std::pair<std::string, int64_t> rotatePinLocked();

  struct Listener {
    LocalHttpServer& owner;
    const bool lan;
    Listener(LocalHttpServer& server, bool companion) : owner(server), lan(companion) {}
    bool launch(int fd, const std::string& root);
    void stop();
    void drain();
    void runServerLoop(int listenFd, std::string resolvedRoot);
    void reapFinishedWorkers();
    void handleClient(int clientFd, const std::string& resolvedRoot);
    void sendHttpResponse(int clientFd, int status, const std::string& statusText,
                          const std::string& contentType, const std::string& body,
                          std::chrono::steady_clock::time_point deadline,
                          bool headOnly = false);
    std::atomic<bool> running_{false};
    std::atomic<int> serverFd_{-1};
    std::atomic<int> port_{0};
    std::thread serverThread_;
    std::mutex lifecycleMutex_;
    std::mutex workersMutex_;
    std::vector<std::unique_ptr<WorkerEntry>> workers_;
  };
  Listener loopback_{*this, false};
  Listener companion_{*this, true};
  struct CompanionState {
    std::string pin;
    std::chrono::steady_clock::time_point pinExpiry, idleExpiry;
    int failures{0};
    std::vector<std::string> sessions, commands;
    std::string state{"{}"};
  };
  std::mutex companionMutex_;
  CompanionState remote_;
  bool companionExpired();
  int companionRequest(const std::string& method, const std::string& path,
                       const std::string& headers, const std::string& body, std::string& response);

  std::mutex stateMutex_;
  std::string pairingPin_;
  std::string bridgeToken_;
  std::chrono::steady_clock::time_point pinExpiresAt_{};
  bool pinActive_{false};
  int failedPairAttempts_{0};
  std::string pairedAuthJson_;
  std::string diagnosticsJson_{"{}"};

  std::mutex storageMutex_;
  std::string storageDir_;
};

} // namespace LocalHttpServerTurboModule
