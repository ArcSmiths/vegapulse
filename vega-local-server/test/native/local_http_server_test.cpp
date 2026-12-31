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
#include <utility>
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
  CHECK(httpGet(port, "/spotify-embed.html?v=1").status == 200);

  for (const char* alias : {"/%73potify-embed.html", "//spotify-embed.html", "/./spotify-embed.html",
                            "/spotify-embed%2Ehtml", "/%2Fspotify-embed.html", "/assets/../spotify-embed.html",
                            "/embed-alias.html", "/embed-alias"}) {
    HttpResp aliasResp = httpGet(port, alias);
    CHECK(aliasResp.status == 404 || aliasResp.status == 400);
    CHECK(aliasResp.body.find("EMBED_OK") == std::string::npos);
  }
  CHECK(httpGet(port, "/%73potify-embed.html").status == 404);
  CHECK(httpGet(port, "//spotify-embed.html").status == 404);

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

void testIndexSymlinkContainment(const std::string& base) {
  const std::string webRoot = base + "/web-symlink";
  const std::string indexPath = webRoot + "/index.html";
  const std::string outsidePath = base + "/outside.html";
  CHECK(mkdir(webRoot.c_str(), 0700) == 0);
  writeTextFile(outsidePath, "OUTSIDE_SECRET");
  writeTextFile(webRoot + "/real-index.html", "INSIDE_INDEX");

  auto expectBoth = [&](int status, const std::string& body) {
    int port = pickEphemeralPort();
    LocalHttpServer server;
    CHECK(containsJsonBoolTrue(server.startServer(port, webRoot), "ok"));
    for (const char* target : {"/", "/missing/route"}) {
      HttpResp resp = httpGet(port, target);
      CHECK(resp.status == status);
      CHECK(resp.body == body);
    }
    server.stopServer();
  };

  CHECK(symlink(outsidePath.c_str(), indexPath.c_str()) == 0);
  expectBoth(404, "Not found");

  CHECK(unlink(indexPath.c_str()) == 0);
  expectBoth(404, "Not found");

  CHECK(symlink("real-index.html", indexPath.c_str()) == 0);
  expectBoth(200, "INSIDE_INDEX");
}

void testDiagnostics(LocalHttpServer& server, int port) {
  server.setDiagnostics(R"({"sdkReady":true,"deviceId":"dev-1"})");
  HttpResp diag = httpGet(port, "/api/diag");
  CHECK(diag.status == 200);
  CHECK(diag.body == R"({"sdkReady":true,"deviceId":"dev-1"})");
}

std::string rotatePin(LocalHttpServer& server) {
  std::string rotated = server.rotatePairingPin();
  CHECK(containsJsonBoolTrue(rotated, "ok"));
  std::string pin = extractJsonString(rotated, "pin");
  CHECK(pin.size() == 6);
  return pin;
}

std::string pairBody(const std::string& pin, const std::string& providerJson, const std::string& auth) {
  return R"({"pin":")" + pin + R"(","provider":)" + providerJson + R"(,"auth":)" + auth + "}";
}

void expectPaired(LocalHttpServer& server, int port, const std::string& provider,
                  const std::string& auth) {
  std::string pin = rotatePin(server);
  HttpResp resp = httpPostJson(port, "/api/pair", pairBody(pin, "\"" + provider + "\"", auth), pin);
  CHECK(resp.status == 200);
  CHECK(resp.body == R"({"ok":true})");
  CHECK(server.consumePairedAuth() == R"({"provider":")" + provider + R"(","auth":)" + auth + "}");
  CHECK(server.consumePairedAuth().empty());
  CHECK(httpPostJson(port, "/api/pair", pairBody(pin, "\"" + provider + "\"", auth)).status == 403);
}

std::string jellyfinWithUrl(const std::string& url) {
  return R"({"serverUrl":")" + url + R"(","accessToken":"t","userId":"u","deviceId":"d"})";
}

void testServerUrlValidation(LocalHttpServer& server, int port) {
  for (const char* url : {"http://nas", "http://nas:4533/", "https://[fd00::1]:8920/jellyfin", "http://nas/a@b",
                          "http://nas:1", "http://nas:65535", "http://nas.local.", "http://my_nas-1.lan/a:b/",
                          "http://[::1]", "http://[::ffff:192.168.1.20]:8096", "http://192.168.1.20",
                          "http://xn--bcher-kva.example", "http://XN--BCHER-KVA.example:4533/music",
                          "https://xn--nxasmq6b.example", "http://xn--80ak6aa92e.com", "http://music.xn--p1ai.",
                          "http://xn--ls8h.example"}) {
    expectPaired(server, port, "jellyfin", jellyfinWithUrl(url));
  }

  std::string pin = rotatePin(server);
  auto expectRejected = [&](const std::string& body) {
    CHECK(httpPostJson(port, "/api/pair", body).status == 400);
    CHECK(server.consumePairedAuth().empty());
  };
  for (const char* url : {"", "nas:8096", "ftp://nas", "javascript:alert(1)", "file:///etc/passwd", "http:/nas",
                          "http://", "https://", "http:///path", "http://?q", "http://#f", "http://:8096",
                          "http://nas:", "http://nas:port", "http://nas:123456", "http://user:pw@nas", "http://@nas",
                          " http://nas", "http://na s", R"(http://nas/\\x)", R"(http://nas\\@evil)",
                          R"(http://nas/\r\nX: y)", R"(http://nas/\u007f)",
                          "http://[]", "http://[::1", "http://[::1]x", "http://[zz]", "http://nas.local?x=1",
                          "http://nas.local/#frag", "http://nas.local#frag", "http://nas/?", "http://nas:0",
                          "http://nas:00000", "http://nas:65536", "http://nas:99999", "http://nas:-1", "http://nas:+80",
                          "http://nas:80:80", "http://[a]", "http://[:]", "http://[:::]", "http://[1:2:3:4:5:6:7]",
                          "http://[1:2:3:4:5:6:7:8:9]", "http://[1::2::3]", "http://[12345::]", "http://[fe80::1%25en0]",
                          "http://[::1.2.3]", "http://[::1.2.3.256]", "http://[1.2.3.4]", "http://[::1]:",
                          "http://[::1]:0", "http://[::1]8096", "http://[[::1]]", "http://]", "http://na]s", "http://na[s",
                          "http://nas]:80", "http://::1", "http://fd00::1", "http://user@nas", "http://user:80@nas",
                          "http://user:pw@[::1]", "http://.", "http://a..b", "http://.nas", "http://na%73",
                          "http://na<s", "http://na|s", "http://n\u00e4s", "http://nas\u3000", "http://256.1.1.1",
                          "http://1.2.3", "http://1.2.3.4.5", "http://nas.80", "http://nas.0x1f", "http://01.2.3.4", "http://[::01.2.3.4]",
                          "HTTP://nas", "   ", R"(http://nas\t)", R"(http://n\u0000as)",
                          "http://xn--", "http://xn--/", "http://xn--a", "http://xn--a/", "http://XN--A", "http://xn---",
                          "http://xn--abc-", "http://xn--ab_c", "http://xn--9999999999",
                          "http://xn--99999999999999999999", "http://xn--bcher-kv", "http://xn--6a", "http://xn--p6j",
                          "http://xn--ib9b", "http://xn--zy0c", "http://nas.xn--a.example", "http://nas.xn--a."}) {
    expectRejected(pairBody(pin, R"("jellyfin")", jellyfinWithUrl(url)));
    expectRejected(pairBody(
        pin, R"("subsonic")", std::string(R"({"serverUrl":")") + url + R"(","username":"u","password":"p"})"));
  }

  CHECK(httpPostJson(port, "/api/pair", pairBody(pin, R"("jellyfin")", jellyfinWithUrl("http://nas"))).status == 200);
  CHECK(!server.consumePairedAuth().empty());
}

#if defined(VEGA_LOCAL_SERVER_APPSTORE_EDITION) && VEGA_LOCAL_SERVER_APPSTORE_EDITION
void testAppstorePairing(LocalHttpServer& server, int port) {
  const std::string apple = R"({"developerToken":"dev.jwt.sig","musicUserToken":"mut-1"})";
  const std::string jellyfin = jellyfinWithUrl("http://192.168.1.20:8096");
  const std::string subsonic = R"({"serverUrl":"https://music.example.com","username":"listener","password":"pw"})";

  const std::string pin = rotatePin(server);
  auto expectUnsupported = [&](const std::string& body, const std::string& pinHeader) {
    HttpResp resp = httpPostJson(port, "/api/pair", body, pinHeader);
    CHECK(resp.status == 400);
    CHECK(resp.body == R"({"ok":false,"error":"Unsupported provider"})");
    CHECK(server.consumePairedAuth().empty());
  };
  // More wrong-PIN attempts than the lockout allows, to prove the provider is rejected before the PIN is read.
  const std::string wrongPin = pin == "000000" ? "111111" : "000000";
  for (int attempt = 0; attempt < 12; attempt++) {
    const std::string& bodyPin = attempt == 0 ? pin : wrongPin;
    const std::string pinHeader = attempt == 0 ? pin : "";
    expectUnsupported(R"({"pin":")" + bodyPin + R"(","auth":)" + validAuthJson() + "}", pinHeader);
    expectUnsupported(pairBody(bodyPin, R"("")", validAuthJson()), pinHeader);
    expectUnsupported(pairBody(bodyPin, R"("spotify")", validAuthJson()), pinHeader);
    expectUnsupported(pairBody(bodyPin, R"("\u0073potify")", validAuthJson()), pinHeader);
    expectUnsupported(pairBody(bodyPin, R"("apple")", apple), pinHeader);
  }
  CHECK(httpPostJson(port, "/api/pair", pairBody(pin, R"("jellyfin")", jellyfin)).status == 200);
  CHECK(!server.consumePairedAuth().empty());

  expectPaired(server, port, "jellyfin", jellyfin);
  expectPaired(server, port, "subsonic", subsonic);

  const std::string lockedPin = rotatePin(server);
  const std::string lockoutPin = lockedPin == "000000" ? "111111" : "000000";
  for (int attempt = 0; attempt < 10; attempt++) {
    CHECK(httpPostJson(port, "/api/pair", pairBody(lockoutPin, R"("subsonic")", subsonic)).status == 403);
  }
  CHECK(httpPostJson(port, "/api/pair", pairBody(lockedPin, R"("subsonic")", subsonic)).status == 429);
  CHECK(server.consumePairedAuth().empty());
}
#else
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

void testMultiProviderPairing(LocalHttpServer& server, int port) {
  const std::string apple =
      R"({"developerToken":"dev.jwt.sig","musicUserToken":"mut-1","storefront":"us","expiresAt":1893456000000})";
  const std::string appleMinimal = R"({"developerToken":"dev.jwt.sig","musicUserToken":"mut-1"})";
  const std::string jellyfin =
      R"({"serverUrl":"http://192.168.1.20:8096","accessToken":"jf-tok","userId":"u-1","deviceId":"d-1"})";
  const std::string subsonic =
      R"({"serverUrl":"https://music.example.com/navidrome","username":"listener","password":"p\u00e4ss \"word\""})";

  expectPaired(server, port, "apple", apple);
  expectPaired(server, port, "apple", appleMinimal);
  expectPaired(server, port, "jellyfin", jellyfin);
  expectPaired(server, port, "subsonic", subsonic);

  // An explicit "spotify" provider keeps the legacy raw auth contract.
  std::string spotifyPin = rotatePin(server);
  CHECK(httpPostJson(port, "/api/pair", pairBody(spotifyPin, R"("spotify")", validAuthJson())).status == 200);
  CHECK(server.consumePairedAuth() == validAuthJson());

  // Every rejection below must return 400, deliver nothing, and leave the PIN usable.
  std::string pin = rotatePin(server);
  auto expectRejected = [&](const std::string& body) {
    CHECK(httpPostJson(port, "/api/pair", body).status == 400);
    CHECK(server.consumePairedAuth().empty());
  };

  for (const char* provider : {R"("tidal")", R"("")", R"("Apple")", R"("apple ")", R"("radio")",
                               R"("apple\u0000")", "1", "null", "true", R"(["apple"])", R"({"id":"apple"})"}) {
    expectRejected(pairBody(pin, provider, apple));
    expectRejected(pairBody(pin, provider, validAuthJson()));
  }
  expectRejected(R"({"pin":")" + pin + R"(","provider":"apple","provider":"spotify","auth":)" + apple + "}");
  expectRejected(R"({"pin":")" + pin + R"(","provider":"apple"})");
  expectRejected(pairBody(pin, R"("apple")", R"("token")"));
  expectRejected(pairBody(pin, R"("apple")", "{}"));

  // Credentials must match the declared provider.
  expectRejected(pairBody(pin, R"("apple")", validAuthJson()));
  expectRejected(pairBody(pin, R"("jellyfin")", subsonic));
  expectRejected(pairBody(pin, R"("spotify")", apple));
  expectRejected(R"({"pin":")" + pin + R"(","auth":)" + apple + "}");

  for (const char* auth : {
           R"({"developerToken":"d"})",
           R"({"musicUserToken":"m"})",
           R"({"developerToken":"","musicUserToken":"m"})",
           R"({"developerToken":"d","musicUserToken":7})",
           R"({"developerToken":"d","musicUserToken":"a\nb"})",
           R"({"developerToken":"d","musicUserToken":"m","storefront":1})",
           R"({"developerToken":"d","musicUserToken":"m","storefront":null})",
           R"({"developerToken":"d","musicUserToken":"m","expiresAt":0})",
           R"({"developerToken":"d","musicUserToken":"m","expiresAt":-5})",
           R"({"developerToken":"d","musicUserToken":"m","expiresAt":1e999})",
           R"({"developerToken":"d","musicUserToken":"m","expiresAt":"1893456000000"})",
           R"({"developerToken":"d","developerToken":"e","musicUserToken":"m"})",
           R"({"developerToken":"d","musicUserToken":"m","extra":{"a":1,"\u0061":2}})",
           R"({"developerToken":"d","musicUserToken":"m","extra":[{"n":{"k":1,"k":2}}]})",
       }) {
    expectRejected(pairBody(pin, R"("apple")", auth));
  }

  for (const char* auth : {
           R"({"accessToken":"t","userId":"u","deviceId":"d"})",
           R"({"serverUrl":"http://nas","userId":"u","deviceId":"d"})",
           R"({"serverUrl":"http://nas","accessToken":"t","deviceId":"d"})",
           R"({"serverUrl":"http://nas","accessToken":"t","userId":"u"})",
           R"({"serverUrl":"http://nas","accessToken":"t","userId":"u","deviceId":""})",
       }) {
    expectRejected(pairBody(pin, R"("jellyfin")", auth));
  }

  for (const char* auth : {
           R"({"username":"u","password":"p"})",
           R"({"serverUrl":"http://nas","password":"p"})",
           R"({"serverUrl":"http://nas","username":"u"})",
           R"({"serverUrl":"http://nas","username":"u","password":""})",
           R"({"serverUrl":"http://nas","username":"u","password":"a\u0000b"})",
           R"({"serverUrl":"ftp://nas","username":"u","password":"p"})",
       }) {
    expectRejected(pairBody(pin, R"("subsonic")", auth));
  }

  // Blank and control-character credentials are rejected for every required string of every provider.
  struct RequiredFields {
    const char* provider;
    std::vector<std::pair<std::string, std::string>> fields;
    const char* suffix;
  };
  const RequiredFields requiredFields[] = {
      {"spotify", {{"clientId", "c"}, {"accessToken", "a"}, {"refreshToken", "r"}}, R"(,"expiresAt":1893456000000)"},
      {"apple", {{"developerToken", "d"}, {"musicUserToken", "m"}}, ""},
      {"jellyfin", {{"serverUrl", "http://nas"}, {"accessToken", "t"}, {"userId", "u"}, {"deviceId", "d"}}, ""},
      {"subsonic", {{"serverUrl", "http://nas"}, {"username", "u"}, {"password", "p"}}, ""},
  };
  for (const RequiredFields& entry : requiredFields) {
    for (const auto& target : entry.fields) {
      for (const char* invalid : {"", " ", "   ", R"(\t)", R"( \n )", R"(\u00a0)", R"(\u3000\ufeff \u2028)", "\u2003",
                                  R"(a\u0000)", R"(a\r\nX-Evil: 1)", R"(a\u007f)"}) {
        std::string auth = "{";
        for (const auto& field : entry.fields) {
          const bool isTarget = field.first == target.first;
          auth += (auth.size() > 1 ? ",\"" : "\"") + field.first + R"(":")" + (isTarget ? invalid : field.second) + "\"";
        }
        auth += std::string(entry.suffix) + "}";
        expectRejected(pairBody(pin, std::string("\"") + entry.provider + "\"", auth));
      }
    }
  }
  expectRejected(R"({"pin":")" + pin +
                 R"(","auth":{"clientId":" ","accessToken":"a","refreshToken":"r","expiresAt":1893456000000}})");

  // Jellyfin passwords are exchanged for a token by the companion and must never reach the TV.
  for (const char* password : {R"("password":"pw")", R"("password":"")", R"("password":null)", R"("\u0070assword":"pw")"}) {
    expectRejected(pairBody(pin, R"("jellyfin")", jellyfin.substr(0, jellyfin.size() - 1) + "," + password + "}"));
  }

  for (const char* bytes : {"\x80", "\xC0\xAF", "\xED\xA0\x80", "\xE2\x82", "\xF5\x80\x80\x80"}) {
    std::string bad(bytes);
    expectRejected(pairBody(pin, R"("apple")", R"({"developerToken":"d","musicUserToken":")" + bad + R"("})"));
    expectRejected(pairBody(pin, R"("jellyfin")", jellyfinWithUrl("http://nas/" + bad)));
    expectRejected(pairBody(pin, "\"apple" + bad + "\"", apple));
    expectRejected(pairBody(
        pin, R"("subsonic")", R"({"serverUrl":"http://nas","username":"u","password":")" + bad + R"("})"));
  }

  std::string deepExtra = R"({"developerToken":"d","musicUserToken":"m","extra":)" + std::string(30, '[') + "1" +
                          std::string(30, ']') + "}";
  expectRejected(pairBody(pin, R"("apple")", deepExtra));

  CHECK(httpPostJson(port, "/api/pair", pairBody(pin, R"("apple")", apple)).status == 200);
  CHECK(!server.consumePairedAuth().empty());

  // Wrong-PIN lockout applies equally to provider payloads.
  std::string lockedPin = rotatePin(server);
  for (int i = 0; i < 10; i++) {
    CHECK(httpPostJson(port, "/api/pair", pairBody("000000", R"("jellyfin")", jellyfin)).status == 403);
  }
  CHECK(httpPostJson(port, "/api/pair", pairBody(lockedPin, R"("jellyfin")", jellyfin)).status == 429);
  CHECK(server.consumePairedAuth().empty());
}

#endif

void testExtendedStorage(LocalHttpServer& server, int port) {
  for (
      auto entry : std::vector<std::pair<std::string, std::string>>{
          {"plex", R"({"serverUrl":"https://nas","authToken":"t","clientId":"c","username":"alice"})"},
          {"audiobookshelf", R"({"serverUrl":"http://nas:123","token":"t","userId":"u"})"},
          {"podcasts",
           R"({"feeds":[{"id":"feed","url":"https://example.com/feed","title":"Test","author":"Host","artwork":"https://example.com/image"}],"progress":{"ep":{"positionMs":42.5,"durationMs":125,"updatedAt":0}},"favorites":["ep"]})"},
          {"ui_prefs",
           R"({"ambientTheme":"hifi","eqPreset":"tv","crossfadeSeconds":3,"replayGainEnabled":true,"oledDimOnSleep":false,"playbackRate":1.5})"}}) {
    auto provider = entry.first, value = entry.second;
    auto key = provider + (provider == "podcasts" ? "_prefs" : provider == "ui_prefs" ? "" : "_auth");
    CHECK(server.writeStorage(key, value));
    CHECK(server.readStorage(key) == value);
    auto pin = rotatePin(server);
    for (auto name : {"password", R"(\u0070assword)"}) {
      auto invalid = value.substr(0, value.size() - 1) + ",\"" + name + "\":true}";
      CHECK(!server.writeStorage(key, invalid));
      CHECK(httpPostJson(port, "/api/pair", pairBody(pin, "\"" + provider + "\"", invalid)).status ==
            400);
    }
    CHECK(server.readStorage(key) == value);
    expectPaired(server, port, provider, value);
  }
  CHECK(!server.writeStorage("plex_auth", R"({"serverUrl":"http://nas","authToken":"t"})"));
  CHECK(!server.writeStorage("audiobookshelf_auth", R"({"serverUrl":"http://xn--a","token":"t"})"));
  for (
      auto bad :
      {R"({"feeds":["https://example.com/rss"],"progress":{}})",
       R"({"feeds":[{"url":"https://example.com/rss","title":"T"}],"progress":{}})",
       R"({"feeds":[{"id":"a","url":"https://example.com/rss"}],"progress":{}})",
       R"({"feeds":[{"id":"a","url":"https://127.0.0.1","title":"T"}],"progress":{}})",
       R"({"feeds":[{"id":"a","url":"https://example.com","title":"T","artworkUrl":"https://example.com/a"}],"progress":{}})",
       R"({"feeds":[{"id":"a","url":"https://example.com","title":"T","artwork":"http://example.com/a"}],"progress":{}})",
       R"({"feeds":[{"id":"a","url":"https://example.com","title":"T","artwork":"https://nas.local/a"}],"progress":{}})",
       R"({"feeds":[],"progress":{"id":25}})",
       R"({"feeds":[],"progress":{"id":{"positionMs":1,"durationMs":2}}})",
       R"({"feeds":[],"progress":{"id":{"positionMs":-1,"durationMs":2,"updatedAt":0}}})",
       R"({"feeds":[],"progress":{"id":{"positionMs":0,"durationMs":"2","updatedAt":0}}})",
       R"({"feeds":[],"progress":{"id":{"positionMs":0,"durationMs":2,"updatedAt":1e999}}})",
       R"({"feeds":[],"progress":{},"favorites":[" "]})"}) {
    CHECK(!server.writeStorage("podcasts_prefs", bad));
  }
  std::string feeds, progress, favorites;
  for (int i = 0; i <= 500; ++i) {
    if (i <= 200) {
      feeds += std::string(i ? "," : "") + R"({"id":"a","url":"https://example.org","title":"T"})";
      favorites += i ? ",\"a\"" : "\"a\"";
    }
    progress +=
        (i ? ",\"" : "\"") + std::to_string(i) + R"(":{"positionMs":0,"durationMs":0,"updatedAt":1})";
    if (i == 199) {
      CHECK(server.writeStorage("podcasts_prefs", "{\"feeds\":[" + feeds +
                                                      "],\"progress\":{},\"favorites\":[" + favorites +
                                                      "]}"));
    }
    if (i == 499) {
      CHECK(server.writeStorage("podcasts_prefs", "{\"feeds\":[],\"progress\":{" + progress + "}}"));
    }
  }
  CHECK(!server.writeStorage("podcasts_prefs", "{\"feeds\":[" + feeds + "],\"progress\":{}}"));
  CHECK(!server.writeStorage("podcasts_prefs", "{\"feeds\":[],\"progress\":{" + progress + "}}"));
  CHECK(!server.writeStorage("podcasts_prefs",
                             "{\"feeds\":[],\"progress\":{},\"favorites\":[" + favorites + "]}"));
  for (size_t length : {2048, 2049}) {
    auto prefs = R"({"feeds":[],"progress":{},"favorites":[")" + std::string(length, 'a') + R"("]})";
    CHECK(server.writeStorage("podcasts_prefs", prefs) == (length == 2048));
  }
  CHECK(!server.writeStorage(
      "ui_prefs",
      R"({"ambientTheme":"classic","eqPreset":"tv","crossfadeSeconds":-1,"replayGainEnabled":true,"oledDimOnSleep":false,"playbackRate":1.5})"));
#if VEGA_LOCAL_SERVER_APPSTORE_EDITION
  for (auto key : {"apple_auth", "spotify_auth", "auth"}) {
    CHECK(!server.writeStorage(key, validAuthJson()));
    CHECK(server.readStorage(key).empty());
  }
  CHECK(!server.writeStorage("active_provider", "spotify"));
  CHECK(!server.writeStorage("active_provider", "apple"));
#endif
}

void testCompanion(LocalHttpServer& server, int loopback, const std::string& bridge) {
  CHECK(!server.isCompanionRunning());
  CHECK(!containsJsonBoolTrue(server.startCompanionServer(18888), "ok"));
  CHECK(!containsJsonBoolTrue(server.startCompanionServer(65536), "ok"));
  std::string pin, token;
  int port = 0;
  auto start = [&] {
    auto result = server.startCompanionServer(0);
    CHECK(containsJsonBoolTrue(result, "ok"));
    CHECK(result.find("bridgeToken") == std::string::npos);
    port = std::stoi(result.substr(result.find("\"port\":") + 7));
    CHECK(port > 0 && port != loopback);
    pin = extractJsonString(result, "pin");
    CHECK(std::regex_match(pin, std::regex("[0-9]{6}")));
    CHECK(extractJsonString(result, "url") ==
          "http://" + extractJsonString(result, "lanIp") + ":" + std::to_string(port) + "/");
  };
  start();
  auto page = httpGet(port, "/");
  CHECK(page.status == 200);
  CHECK(page.raw.find("Content-Security-Policy: default-src 'self'; script-src 'unsafe-inline'; "
                      "style-src 'unsafe-inline'; connect-src 'self'; img-src https: data:;") !=
        std::string::npos);
  CHECK(page.body.find("innerHTML") == std::string::npos);
  CHECK(page.body.find("textContent") != std::string::npos);
  CHECK(!std::regex_search(page.body, std::regex("<input[^>]*password", std::regex::icase)));
  CHECK(page.body.find(bridge) == std::string::npos);
  for (auto path :
       {"/api/pair", "/api/diag", "/api/storage", "/index.html", "/api/health", "/spotify-embed.html"})
    CHECK(httpGet(port, path).status == 404);
  auto auth = [&](const std::string& value) {
    return httpPostJson(port, "/api/companion/auth", "{\"pin\":\"" + value + "\"}");
  };
  auto request = [&](const std::string& command = "") {
    return sendRawHttp(port,
                       (command.empty() ? "GET /api/companion/state" : "POST /api/companion/command") +
                           std::string(" HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ") +
                           token + "\r\nContent-Type: application/json\r\nContent-Length: " +
                           std::to_string(command.size()) + "\r\n\r\n" + command);
  };
  token = bridge;
  CHECK(request().status == 401);
  CHECK(request("{}").status == 401);
  CHECK(httpGet(port, "/api/companion/state").status == 401);
  CHECK(httpPostJson(port, "/api/companion/auth", R"({"pin":"123456","\u0070in":"123456"})").status ==
        400);
  CHECK(auth("\xc0\xaf").status == 400);
  for (int i = 0; i < 5; i++)
    CHECK(auth(pin == "000000" ? "111111" : "000000").status == 403);
  CHECK(auth(pin).status == 429);
  start();
  std::set<std::string> tokens;
  std::string first, last;
  for (int i = 0; i < 5; i++) {
    auto login = auth(pin);
    CHECK(login.status == 200);
    token = extractJsonString(login.body, "token");
    CHECK(std::regex_match(token, std::regex("[0-9a-f]{32}")));
    CHECK(tokens.insert(token).second);
    if (!i) first = token;
    last = token;
  }
  server.expireCompanionForTest(false);
  CHECK(auth(pin).status == 403);
  for (auto& t : tokens) {
    token = t;
    CHECK(request().status == (t == first ? 401 : 200));
  }
  token = last;
  std::string safe = R"({"title":"</script>","volume":0.6})";
  server.setCompanionState(safe);
  server.setCompanionState(R"({"title":")" + bridge + R"("})");
  server.setCompanionState(R"({"bridge\u0054oken":"x"})");
  server.setCompanionState(R"({"title":{"token":"x"}})");
  server.setCompanionState("{\"title\":\"" + std::string(32768, 'x') + "\"}");
  CHECK(request().body == safe);
  for (auto body : {R"({"type":"next","payload":null})", R"({"type":"prev","type":"next"})",
                    R"({"type":"seek","positionMs":1.5})", R"({"type":"seek","positionMs":-1})",
                    R"({"type":"volume","volume":1e500})", R"({"type":"volume","volume":1.1})",
                    R"({"type":"play_radio_url","url":"file:///bad"})",
                    R"({"type":"play_podcast_rss","url":"http://[::1]/"})",
                    R"({"type":"setup_server_url","provider":"plex","serverUrl":"https://a:b@tv"})",
                    R"({"type":"unknown"})", R"({"type":"switch_provider","provider":"ui_prefs"})"})
    CHECK(request(body).status == 400);
  for (auto key : {"password", R"(\u0070assword)", "token", "authToken", "accessToken"})
    CHECK(request(std::string(
                      R"({"type":"setup_server_url","provider":"plex","serverUrl":"http://nas",")") +
                  key + "\":\"x\"}")
              .status == 400);
  CHECK(server.consumeCompanionCommands() == "[]");
  for (auto provider : {"spotify", "apple"}) {
    auto body = std::string(R"({"type":"switch_provider","provider":")") + provider + "\"}";
#if VEGA_LOCAL_SERVER_APPSTORE_EDITION
    CHECK(page.body.find(provider) == std::string::npos);
    CHECK(request(body).status == 400);
#else
    CHECK(page.body.find(provider) != std::string::npos);
    CHECK(request(body).status == 200);
#endif
  }
  server.consumeCompanionCommands();
  std::string queue = "[";
  for (auto body :
       {R"({"type":"toggle_play"})", R"({"type":"next"})", R"({"type":"prev"})",
        R"({"type":"seek","positionMs":500})", R"({"type":"volume","volume":0.5})",
        R"({"type":"switch_provider","provider":"podcasts"})",
        R"({"type":"ambient_theme","theme":"vinyl"})",
        R"({"type":"sleep_timer","mode":"end_of_track"})", R"({"type":"eq_preset","preset":"tv"})",
        R"({"type":"play_radio_url","url":"http://radio.local/live?q=1","name":"Station"})",
        R"({"type":"play_podcast_rss","url":"https://example.com/rss"})",
        R"({"type":"setup_server_url","provider":"audiobookshelf","serverUrl":"http://nas"})"}) {
    CHECK(request(body).status == 200);
    if (queue.size() > 1) queue += ",";
    queue += body;
  }
  CHECK(server.consumeCompanionCommands() == queue + "]");
  CHECK(server.consumeCompanionCommands() == "[]");
  for (int i = 0; i < 64; i++)
    CHECK(request(R"({"type":"next"})").status == 200);
  CHECK(request(R"({"type":"next"})").status == 429);
  server.expireCompanionForTest(true);
  for (int i = 0; i < 100 && server.isCompanionRunning(); i++)
    usleep(10000);
  CHECK(!server.isCompanionRunning());
  server.stopCompanionServer();
  CHECK(connectLoopback(port) < 0);
  start();
  CHECK(request().status == 401);
  CHECK(server.consumeCompanionCommands() == "[]");
  int stalled = connectLoopback(port);
  CHECK(stalled >= 0);
  std::thread restart([&] {
    for (int i = 0; i < 12; i++)
      server.startCompanionServer(0);
  });
  std::thread stop([&] {
    for (int i = 0; i < 12; i++)
      server.stopCompanionServer();
  });
  restart.join();
  stop.join();
  server.stopCompanionServer();
  close(stalled);
  CHECK(httpGet(loopback, "/api/health").status == 200);
}

void testCompileTimeStorageDir() {
  LocalHttpServer server;
  CHECK(server.writeStorage("example", "{}"));
  struct stat st {};
  CHECK(stat(VEGA_LOCAL_SERVER_STORAGE_DIR, &st) == 0);
  CHECK((st.st_mode & 0777) == 0700);
  CHECK(stat(VEGA_LOCAL_SERVER_STORAGE_DIR "/example.json", &st) == 0);
  CHECK((st.st_mode & 0777) == 0600);
  CHECK(server.deleteStorage("example"));
}

void testPrivateStorage(LocalHttpServer& server, const std::string& storageDir) {
  CHECK(!server.writeStorage("../escape", "nope"));
  CHECK(!server.writeStorage("bad key", "nope"));
  CHECK(server.readStorage("../escape").empty());
  CHECK(!server.deleteStorage("../escape"));

  CHECK(server.writeStorage("example", validAuthJson()));
  CHECK(server.readStorage("example") == validAuthJson());

  struct stat dirSt {};
  CHECK(stat(storageDir.c_str(), &dirSt) == 0);
  CHECK((dirSt.st_mode & 0777) == 0700);

  struct stat fileSt {};
  std::string authFile = storageDir + "/example.json";
  CHECK(stat(authFile.c_str(), &fileSt) == 0);
  CHECK((fileSt.st_mode & 0777) == 0600);

  CHECK(server.deleteStorage("example"));
  CHECK(server.readStorage("example").empty());
  // Deleting an already-removed key must remain idempotent and sync directory.
  CHECK(server.deleteStorage("example"));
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
  testCompileTimeStorageDir();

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
  CHECK(symlink("spotify-embed.html", (webRoot + "/embed-alias.html").c_str()) == 0);
  CHECK(symlink("spotify-embed.html", (webRoot + "/embed-alias").c_str()) == 0);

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
#if defined(VEGA_LOCAL_SERVER_APPSTORE_EDITION) && VEGA_LOCAL_SERVER_APPSTORE_EDITION
    testAppstorePairing(server, port);
#else
    testPairingAndJsonValidation(server, port, pin);
    testMultiProviderPairing(server, port);
#endif
    testServerUrlValidation(server, port);
    testPrivateStorage(server, storageDir);
    testExtendedStorage(server, port);
    testCompanion(server, port, token);
    server.stopServer();
  }

  testShutdownWithStalledClients(webRoot);
  testIndexSymlinkContainment(base);

  // Best-effort cleanup of temp directory.
  std::string rmCmd = "rm -rf '" + base + "'";
  (void)std::system(rmCmd.c_str());

  std::cout << "LocalHttpServer native ASan/UBSan suite passed (" << gChecks << " checks)\n";
  return 0;
}
