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

  void runServerLoop(int listenFd, std::string resolvedRoot);
  void reapFinishedWorkers();
  void handleClient(int clientFd, const std::string& resolvedRoot);
  bool handlePairRequest(const std::string& headersLower, const std::string& body,
                         int& statusOut, std::string& responseBodyOut);
  void sendHttpResponse(int clientFd, int status, const std::string& statusText,
                        const std::string& contentType, const std::string& body,
                        std::chrono::steady_clock::time_point deadline,
                        bool headOnly = false);
  std::pair<std::string, int64_t> rotatePinLocked();

  std::atomic<bool> running_{false};
  std::atomic<int> serverFd_{-1};
  std::atomic<int> port_{0};
  std::thread serverThread_;
  std::mutex lifecycleMutex_;

  std::mutex workersMutex_;
  std::vector<std::unique_ptr<WorkerEntry>> workers_;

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
