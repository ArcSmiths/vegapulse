#include "LocalHttpServer.h"

#include <arpa/inet.h>
#include <cassert>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <netinet/in.h>
#include <regex>
#include <set>
#include <sstream>
#include <string>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

using LocalHttpServerTurboModule::LocalHttpServer;

namespace {

int gChecks = 0;

void check(bool cond, const char* expr, int line) {
  gChecks++;
  if (!cond) {
    std::cerr << "FAIL at line " << line << ": " << expr << "\n";
    std::exit(1);
  }
}

#define CHECK(expr) check((expr), #expr, __LINE__)

std::string extractJsonString(const std::string& json, const std::string& key) {
  std::regex re("\"" + key + "\"\\s*:\\s*\"([^\"]*)\"");
  std::smatch m;
  if (std::regex_search(json, m, re)) {
    return m[1].str();
  }
  return "";
}

bool containsJsonBoolTrue(const std::string& json, const std::string& key) {
  std::regex re("\"" + key + "\"\\s*:\\s*true");
  return std::regex_search(json, re);
}

int pickEphemeralPort() {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  CHECK(fd >= 0);
  struct sockaddr_in addr {};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  CHECK(bind(fd, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) == 0);
  socklen_t len = sizeof(addr);
  CHECK(getsockname(fd, reinterpret_cast<struct sockaddr*>(&addr), &len) == 0);
  int port = ntohs(addr.sin_port);
  close(fd);
  return port;
}

int connectLoopback(int port) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  CHECK(fd >= 0);
  struct sockaddr_in addr {};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(port));
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(fd, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0) {
    close(fd);
    return -1;
  }
  return fd;
}

struct HttpResp {
  int status{0};
  std::string raw;
  std::string body;
};

HttpResp sendRawHttp(int port, const std::string& rawRequest) {
  int fd = connectLoopback(port);
  CHECK(fd >= 0);
  size_t sent = 0;
  while (sent < rawRequest.size()) {
    ssize_t n = send(fd, rawRequest.data() + sent, rawRequest.size() - sent, MSG_NOSIGNAL);
    CHECK(n > 0);
    sent += static_cast<size_t>(n);
  }
  std::string out;
  char buf[4096];
  while (true) {
    ssize_t n = recv(fd, buf, sizeof(buf), 0);
    if (n <= 0) break;
    out.append(buf, static_cast<size_t>(n));
  }
  close(fd);

  HttpResp resp;
  resp.raw = out;
  if (out.size() >= 12 && out.compare(0, 5, "HTTP/") == 0) {
    size_t sp = out.find(' ');
    if (sp != std::string::npos) {
      resp.status = std::atoi(out.c_str() + sp + 1);
    }
  }
  size_t split = out.find("\r\n\r\n");
  if (split != std::string::npos) {
    resp.body = out.substr(split + 4);
  }
  return resp;
}

HttpResp httpGet(int port, const std::string& target) {
  return sendRawHttp(port, "GET " + target + " HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
}

HttpResp httpPostJson(int port, const std::string& target, const std::string& body,
                      const std::string& pinHeader = "") {
  std::ostringstream oss;
  oss << "POST " << target << " HTTP/1.1\r\n"
      << "Host: 127.0.0.1\r\n"
      << "Content-Type: application/json\r\n";
  if (!pinHeader.empty()) {
    oss << "X-Pairing-Pin: " << pinHeader << "\r\n";
  }
  oss << "Content-Length: " << body.size() << "\r\n"
      << "Connection: close\r\n\r\n"
      << body;
  return sendRawHttp(port, oss.str());
}

void writeTextFile(const std::string& path, const std::string& content) {
  std::ofstream ofs(path, std::ios::binary);
  CHECK(ofs.is_open());
  ofs << content;
}

std::string validAuthJson() {
  return R"({"clientId":"cid-test","accessToken":"tok-abc","refreshToken":"ref-xyz","expiresAt":1893456000000})";
}

void testStaticAndFraming(int port) {
  HttpResp health = httpGet(port, "/api/health");
  CHECK(health.status == 200);
  CHECK(health.body == R"({"status":"ok"})");

  HttpResp indexResp = httpGet(port, "/");
  CHECK(indexResp.status == 200);
  CHECK(indexResp.body.find("VEGAPULSE_INDEX") != std::string::npos);

  HttpResp embedResp = httpGet(port, "/spotify-embed.html");
  CHECK(embedResp.status == 200);
  CHECK(embedResp.body.find("EMBED_OK") != std::string::npos);

  HttpResp spaResp = httpGet(port, "/library/playlists");
  CHECK(spaResp.status == 200);
  CHECK(spaResp.body.find("VEGAPULSE_INDEX") != std::string::npos);

  HttpResp missingAsset = httpGet(port, "/assets/missing.js");
  CHECK(missingAsset.status == 404);

  HttpResp badMethod = sendRawHttp(port, "POST /index.html HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n");
  CHECK(badMethod.status == 405);

  CHECK(httpGet(port, "/../secret.txt").status == 400);
  CHECK(httpGet(port, "/%2e%2e/secret.txt").status == 400);
  CHECK(httpGet(port, "/foo\\bar").status == 400);
  CHECK(httpGet(port, "/bad%zz").status == 400);

  HttpResp dupCl = sendRawHttp(
      port,
      "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}");
  CHECK(dupCl.status == 400);

  HttpResp chunked = sendRawHttp(
      port,
      "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n");
  CHECK(chunked.status == 501);

  HttpResp tooLarge = sendRawHttp(
      port,
      "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 999999\r\n\r\n");
  CHECK(tooLarge.status == 413);

  HttpResp badCl = sendRawHttp(
      port,
      "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 12abc\r\n\r\n");
  CHECK(badCl.status == 413 || badCl.status == 400);

  HttpResp nonDigitCl = sendRawHttp(
      port,
      "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: abc\r\n\r\n");
  CHECK(nonDigitCl.status == 400);
}

void testDiagnostics(LocalHttpServer& server, int port) {
  server.setDiagnostics(R"({"sdkReady":true,"deviceId":"dev-1"})");
  HttpResp diag = httpGet(port, "/api/diag");
  CHECK(diag.status == 200);
  CHECK(diag.body == R"({"sdkReady":true,"deviceId":"dev-1"})");
}

void testPairingAndJsonValidation(LocalHttpServer& server, int port, const std::string& initialPin) {
  // Invalid raw UTF-8 sequences inside an otherwise valid auth object must be rejected with 400.
  auto authWithClientId = [](const std::string& cid) {
    return std::string(R"({"clientId":")") + cid +
           R"(","accessToken":"tok-abc","refreshToken":"ref-xyz","expiresAt":1893456000000})";
  };
  CHECK(httpPostJson(port, "/api/pair",
                     std::string(R"({"pin":")") + initialPin + R"(","auth":)" + authWithClientId("\x80") + "}").status == 400);
  CHECK(httpPostJson(port, "/api/pair",
                     std::string(R"({"pin":")") + initialPin + R"(","auth":)" + authWithClientId("\xC0\xAF") + "}").status == 400);
  CHECK(httpPostJson(port, "/api/pair",
                     std::string(R"({"pin":")") + initialPin + R"(","auth":)" + authWithClientId("\xED\xA0\x80") + "}").status == 400);
  CHECK(httpPostJson(port, "/api/pair",
                     std::string(R"({"pin":")") + initialPin + R"(","auth":)" + authWithClientId("\xE2\x82") + "}").status == 400);

  // Nesting depth > 16 must be rejected without stack overflow.
  std::string deep = R"({"pin":")" + initialPin + R"(","auth":)" + std::string(30, '[') + "1" + std::string(30, ']') + "}";
  CHECK(httpPostJson(port, "/api/pair", deep).status == 400);

  // Duplicate keys at top level and nested level (including unicode escape collision) must be rejected.
  CHECK(httpPostJson(port, "/api/pair", R"({"pin":"111111","pin":"222222","auth":{}})").status == 400);
  CHECK(httpPostJson(port, "/api/pair",
                     R"({"pin":")" + initialPin + R"(","auth":{"a":1,"\u0061":2}})").status == 400);

  // Trailing garbage must be rejected.
  CHECK(httpPostJson(port, "/api/pair",
                     R"({"pin":")" + initialPin + R"(","auth":)" + validAuthJson() + "} trailing").status == 400);

  // Valid PIN with invalid auth fields must be rejected with 400 without consuming PIN.
  CHECK(httpPostJson(port, "/api/pair",
                     R"({"pin":")" + initialPin + R"(","auth":{"clientId":"only"}})").status == 400);

  // Valid pairing succeeds once, returns via consumePairedAuth() once, and invalidates PIN.
  HttpResp okPair = httpPostJson(
      port, "/api/pair", R"({"pin":")" + initialPin + R"(","auth":)" + validAuthJson() + "}");
  CHECK(okPair.status == 200);
  std::string consumed = server.consumePairedAuth();
  CHECK(consumed.find("tok-abc") != std::string::npos);
  CHECK(server.consumePairedAuth().empty());

  // Reusing the same PIN must fail with 403.
  HttpResp reuse = httpPostJson(
      port, "/api/pair", R"({"pin":")" + initialPin + R"(","auth":)" + validAuthJson() + "}");
  CHECK(reuse.status == 403);

  // Rotate PIN, lock out after 10 failures, confirm 429, then recover via rotatePairingPin().
  std::string rotJson = server.rotatePairingPin();
  CHECK(containsJsonBoolTrue(rotJson, "ok"));
  std::string pin2 = extractJsonString(rotJson, "pin");
  CHECK(pin2.size() == 6);
  std::string wrongPin = (pin2 == "000000") ? "111111" : "000000";
  for (int i = 0; i < 10; i++) {
    HttpResp bad = httpPostJson(
        port, "/api/pair", R"({"pin":")" + wrongPin + R"(","auth":)" + validAuthJson() + "}");
    CHECK(bad.status == 403);
  }
  HttpResp locked = httpPostJson(
      port, "/api/pair", R"({"pin":")" + pin2 + R"(","auth":)" + validAuthJson() + "}");
  CHECK(locked.status == 429);

  std::string rot3 = server.rotatePairingPin();
  CHECK(containsJsonBoolTrue(rot3, "ok"));
  std::string pin3 = extractJsonString(rot3, "pin");
  CHECK(pin3.size() == 6);
  HttpResp recovered = httpPostJson(
      port, "/api/pair", R"({"pin":")" + pin3 + R"(","auth":)" + validAuthJson() + "}");
  CHECK(recovered.status == 200);
  CHECK(!server.consumePairedAuth().empty());
}

void testPrivateStorage(LocalHttpServer& server, const std::string& storageDir) {
  CHECK(!server.writeStorage("../escape", "nope"));
  CHECK(!server.writeStorage("bad key", "nope"));
  CHECK(server.readStorage("../escape").empty());
  CHECK(!server.deleteStorage("../escape"));

  CHECK(server.writeStorage("auth", validAuthJson()));
  CHECK(server.readStorage("auth") == validAuthJson());

  struct stat dirSt {};
  CHECK(stat(storageDir.c_str(), &dirSt) == 0);
  CHECK((dirSt.st_mode & 0777) == 0700);

  struct stat fileSt {};
  std::string authFile = storageDir + "/auth.json";
  CHECK(stat(authFile.c_str(), &fileSt) == 0);
  CHECK((fileSt.st_mode & 0777) == 0600);

  CHECK(server.deleteStorage("auth"));
  CHECK(server.readStorage("auth").empty());
  // Deleting an already-removed key must remain idempotent and sync directory.
  CHECK(server.deleteStorage("auth"));
}

void testShutdownWithStalledClients(const std::string& webRoot) {
  std::set<std::string> tokens;
  for (int i = 0; i < 10; i++) {
    int port = pickEphemeralPort();
    LocalHttpServer srv;
    std::string start = srv.startServer(port, webRoot);
    CHECK(containsJsonBoolTrue(start, "ok"));
    std::string token = extractJsonString(start, "bridgeToken");
    CHECK(token.size() == 32);
    tokens.insert(token);

    std::vector<int> stalled;
    for (int c = 0; c < 4; c++) {
      int fd = connectLoopback(port);
      if (fd >= 0) {
        const char partial[] = "GET /api/health HTTP/1.1\r\n";
        send(fd, partial, sizeof(partial) - 1, MSG_NOSIGNAL);
        stalled.push_back(fd);
      }
    }
    srv.stopServer();
    for (int fd : stalled) {
      close(fd);
    }
  }
  CHECK(tokens.size() == 10);
}

} // namespace

int main() {
  char tmpl[] = "/tmp/vegapulse-native-test.XXXXXX";
  char* baseDir = mkdtemp(tmpl);
  CHECK(baseDir != nullptr);
  std::string base(baseDir);
  std::string webRoot = base + "/web";
  std::string storageDir = base + "/storage";
  CHECK(mkdir(webRoot.c_str(), 0700) == 0);
  CHECK(mkdir(storageDir.c_str(), 0700) == 0);
  setenv("VEGAPULSE_TEST_STORAGE_DIR", storageDir.c_str(), 1);

  writeTextFile(webRoot + "/index.html", "<!doctype html><html><body>VEGAPULSE_INDEX</body></html>");
  writeTextFile(webRoot + "/spotify-embed.html", "<!doctype html><html><body>EMBED_OK</body></html>");

  {
    int port = pickEphemeralPort();
    LocalHttpServer server;
    std::string start = server.startServer(port, webRoot);
    CHECK(containsJsonBoolTrue(start, "ok"));
    std::string pin = extractJsonString(start, "pin");
    std::string token = extractJsonString(start, "bridgeToken");
    CHECK(pin.size() == 6);
    CHECK(token.size() == 32);

    testStaticAndFraming(port);
    testDiagnostics(server, port);
    testPairingAndJsonValidation(server, port, pin);
    testPrivateStorage(server, storageDir);
    server.stopServer();
  }

  testShutdownWithStalledClients(webRoot);

  // Best-effort cleanup of temp directory.
  std::string rmCmd = "rm -rf '" + base + "'";
  (void)std::system(rmCmd.c_str());

  std::cout << "LocalHttpServer native ASan/UBSan suite passed (" << gChecks << " checks)\n";
  return 0;
}
