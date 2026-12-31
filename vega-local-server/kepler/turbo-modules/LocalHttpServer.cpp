#include "LocalHttpServer.h"

#include <arpa/inet.h>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <fstream>
#include <netinet/in.h>
#include <poll.h>
#include <set>
#include <sstream>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif
#ifndef SOCK_CLOEXEC
#define SOCK_CLOEXEC 0
#endif

namespace LocalHttpServerTurboModule {
namespace {

constexpr size_t kMaxRequestBytes = 64 * 1024;
constexpr size_t kMaxStorageValueBytes = 64 * 1024;
constexpr size_t kMaxDiagnosticsBytes = 16 * 1024;
constexpr int kMaxFailedPairAttempts = 10;
constexpr int kMaxConcurrentWorkers = 8;
constexpr int kMaxNestingDepth = 16;
constexpr int kPinTtlSeconds = 600;
constexpr int kRequestDeadlineSeconds = 5;
constexpr const char* kPrivateStorageDir = "/data/vegapulse";

std::string jsonEscape(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 8);
  for (unsigned char c : input) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string toLowerAscii(std::string s) {
  for (char& c : s) {
    c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  }
  return s;
}

std::string trimAscii(const std::string& s) {
  size_t start = 0;
  while (start < s.size() && std::isspace(static_cast<unsigned char>(s[start]))) {
    start++;
  }
  size_t end = s.size();
  while (end > start && std::isspace(static_cast<unsigned char>(s[end - 1]))) {
    end--;
  }
  return s.substr(start, end - start);
}

bool readRandomBytes(unsigned char* out, size_t len) {
  int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
  if (fd < 0) {
    return false;
  }
  size_t got = 0;
  while (got < len) {
    ssize_t n = read(fd, out + got, len - got);
    if (n <= 0) {
      if (n < 0 && errno == EINTR) continue;
      close(fd);
      return false;
    }
    got += static_cast<size_t>(n);
  }
  close(fd);
  return true;
}

std::string generateSecureSixDigitPin() {
  constexpr uint32_t range = 900000u;
  constexpr uint32_t limit = (UINT32_MAX / range) * range;
  uint32_t value = 0;
  for (int attempt = 0; attempt < 32; attempt++) {
    unsigned char buf[4] = {0};
    if (!readRandomBytes(buf, sizeof(buf))) {
      return "";
    }
    std::memcpy(&value, buf, sizeof(value));
    if (value < limit) {
      return std::to_string(100000u + (value % range));
    }
  }
  return "";
}

std::string generateRandomHex(size_t bytesLen) {
  unsigned char buf[16] = {0};
  if (bytesLen > sizeof(buf)) bytesLen = sizeof(buf);
  if (!readRandomBytes(buf, bytesLen)) {
    return "";
  }
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(bytesLen * 2);
  for (size_t i = 0; i < bytesLen; i++) {
    out.push_back(kHex[(buf[i] >> 4) & 0xF]);
    out.push_back(kHex[buf[i] & 0xF]);
  }
  return out;
}

bool constantTimeEquals(const std::string& a, const std::string& b) {
  if (a.empty() || a.size() != b.size()) {
    return false;
  }
  unsigned char diff = 0;
  for (size_t i = 0; i < a.size(); i++) {
    diff |= static_cast<unsigned char>(a[i] ^ b[i]);
  }
  return diff == 0;
}

bool isValidStorageKey(const std::string& key) {
  if (key.empty() || key.size() > 64) {
    return false;
  }
  for (unsigned char c : key) {
    if (!std::isalnum(c) && c != '_' && c != '-') {
      return false;
    }
  }
  return true;
}

std::string resolveStorageDirPath() {
#ifdef VEGAPULSE_NATIVE_TEST
  if (const char* overrideDir = std::getenv("VEGAPULSE_TEST_STORAGE_DIR");
      overrideDir && overrideDir[0] != '\0') {
    return overrideDir;
  }
#endif
  return kPrivateStorageDir;
}

std::string ensurePrivateStorageDir() {
  const std::string dirPath = resolveStorageDirPath();
  struct stat st {};
  if (lstat(dirPath.c_str(), &st) != 0) {
    if (errno != ENOENT) {
      return "";
    }
    if (mkdir(dirPath.c_str(), 0700) != 0 && errno != EEXIST) {
      return "";
    }
    if (lstat(dirPath.c_str(), &st) != 0) {
      return "";
    }
  }
  if (!S_ISDIR(st.st_mode) || S_ISLNK(st.st_mode)) {
    return "";
  }
  if (st.st_uid != geteuid()) {
    return "";
  }
  if ((st.st_mode & 0077) != 0) {
    if (chmod(dirPath.c_str(), 0700) != 0) {
      return "";
    }
  }
  if (access(dirPath.c_str(), W_OK | X_OK) != 0) {
    return "";
  }
  return dirPath;
}

std::string getMimeType(const std::string& filePath) {
  size_t dot = filePath.find_last_of('.');
  if (dot == std::string::npos) return "application/octet-stream";
  std::string ext = toLowerAscii(filePath.substr(dot));
  if (ext == ".html" || ext == ".htm") return "text/html; charset=utf-8";
  if (ext == ".js" || ext == ".mjs") return "text/javascript; charset=utf-8";
  if (ext == ".css") return "text/css; charset=utf-8";
  if (ext == ".json") return "application/json; charset=utf-8";
  if (ext == ".svg") return "image/svg+xml";
  if (ext == ".png") return "image/png";
  if (ext == ".jpg" || ext == ".jpeg") return "image/jpeg";
  if (ext == ".webp") return "image/webp";
  if (ext == ".ico") return "image/x-icon";
  if (ext == ".woff2") return "font/woff2";
  if (ext == ".wasm") return "application/wasm";
  return "application/octet-stream";
}

bool urlDecode(const std::string& in, std::string& out) {
  out.clear();
  out.reserve(in.size());
  for (size_t i = 0; i < in.size(); i++) {
    char c = in[i];
    if (c == '%') {
      if (i + 2 >= in.size()) return false;
      auto hexVal = [](char h) -> int {
        if (h >= '0' && h <= '9') return h - '0';
        if (h >= 'a' && h <= 'f') return h - 'a' + 10;
        if (h >= 'A' && h <= 'F') return h - 'A' + 10;
        return -1;
      };
      int hi = hexVal(in[i + 1]);
      int lo = hexVal(in[i + 2]);
      if (hi < 0 || lo < 0) return false;
      char decoded = static_cast<char>((hi << 4) | lo);
      if (decoded == '\0') return false;
      out.push_back(decoded);
      i += 2;
    } else if (c == '\0') {
      return false;
    } else {
      out.push_back(c);
    }
  }
  return true;
}

bool hasPathTraversalSegment(const std::string& p) {
  if (p.find('\\') != std::string::npos) return true;
  size_t pos = 0;
  while (pos <= p.size()) {
    size_t slash = p.find('/', pos);
    std::string seg = p.substr(pos, slash == std::string::npos ? std::string::npos : slash - pos);
    if (seg == "..") return true;
    if (slash == std::string::npos) break;
    pos = slash + 1;
  }
  return false;
}

bool hasExtensionAfterLastSlash(const std::string& p) {
  size_t slash = p.find_last_of('/');
  size_t dot = p.find_last_of('.');
  return dot != std::string::npos && (slash == std::string::npos || dot > slash);
}

bool isHexDigit(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

void appendUtf8(std::string& out, uint32_t cp) {
  if (cp <= 0x7F) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FF) {
    out.push_back(static_cast<char>(0xC0 | ((cp >> 6) & 0x1F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0xFFFF) {
    out.push_back(static_cast<char>(0xE0 | ((cp >> 12) & 0x0F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0x10FFFF) {
    out.push_back(static_cast<char>(0xF0 | ((cp >> 18) & 0x07)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
}

bool parseHex4(const std::string& s, size_t pos, uint32_t& out) {
  if (pos + 4 > s.size()) return false;
  uint32_t val = 0;
  for (size_t i = 0; i < 4; i++) {
    char c = s[pos + i];
    if (!isHexDigit(c)) return false;
    val <<= 4;
    if (c >= '0' && c <= '9') val |= static_cast<uint32_t>(c - '0');
    else if (c >= 'a' && c <= 'f') val |= static_cast<uint32_t>(c - 'a' + 10);
    else val |= static_cast<uint32_t>(c - 'A' + 10);
  }
  out = val;
  return true;
}

// Strict bounded JSON parser owning its input string (no dangling references).
class MiniJsonParser {
public:
  explicit MiniJsonParser(std::string s) : s_(std::move(s)) {}

  bool parseTopLevelPair(std::string& outPin, std::string& outAuthSlice) {
    pos_ = 0;
    std::set<std::string> seen;
    skipWs();
    if (!consume('{')) return false;
    skipWs();
    if (peek() == '}') return false;
    while (true) {
      skipWs();
      std::string key;
      if (!parseString(key)) return false;
      if (!seen.insert(key).second) return false;
      skipWs();
      if (!consume(':')) return false;
      skipWs();
      size_t valStart = pos_;
      if (!skipValue(1)) return false;
      size_t valEnd = pos_;
      if (key == "pin") {
        MiniJsonParser sub(s_.substr(valStart, valEnd - valStart));
        std::string parsedPin;
        if (!sub.parseString(parsedPin) || !sub.atEnd()) return false;
        outPin = std::move(parsedPin);
      } else if (key == "auth") {
        std::string slice = s_.substr(valStart, valEnd - valStart);
        if (slice.empty() || slice[0] != '{') return false;
        outAuthSlice = std::move(slice);
      }
      skipWs();
      if (consume('}')) break;
      if (!consume(',')) return false;
    }
    return atEnd();
  }

  bool validateAuthObject() {
    pos_ = 0;
    std::set<std::string> seen;
    bool hasClientId = false;
    bool hasAccessToken = false;
    bool hasRefreshToken = false;
    bool hasExpiresAt = false;
    skipWs();
    if (!consume('{')) return false;
    skipWs();
    if (peek() == '}') return false;
    while (true) {
      skipWs();
      std::string key;
      if (!parseString(key)) return false;
      if (!seen.insert(key).second) return false;
      skipWs();
      if (!consume(':')) return false;
      skipWs();
      size_t valStart = pos_;
      if (!skipValue(1)) return false;
      size_t valEnd = pos_;
      std::string raw = trimAscii(s_.substr(valStart, valEnd - valStart));
      if (key == "clientId" || key == "accessToken" || key == "refreshToken") {
        MiniJsonParser sub(raw);
        std::string val;
        if (!sub.parseString(val) || !sub.atEnd() || val.empty()) return false;
        if (key == "clientId") hasClientId = true;
        if (key == "accessToken") hasAccessToken = true;
        if (key == "refreshToken") hasRefreshToken = true;
      } else if (key == "expiresAt") {
        if (raw.empty() || (!std::isdigit(static_cast<unsigned char>(raw[0])))) return false;
        char* endPtr = nullptr;
        double ts = std::strtod(raw.c_str(), &endPtr);
        if (endPtr != raw.c_str() + raw.size() || !std::isfinite(ts) || ts <= 0.0) {
          return false;
        }
        hasExpiresAt = true;
      }
      skipWs();
      if (consume('}')) break;
      if (!consume(',')) return false;
    }
    return atEnd() && hasClientId && hasAccessToken && hasRefreshToken && hasExpiresAt;
  }

  bool isValidJson() {
    pos_ = 0;
    if (!skipValue(1)) return false;
    return atEnd();
  }

private:
  char peek() const { return pos_ < s_.size() ? s_[pos_] : '\0'; }
  void skipWs() {
    while (pos_ < s_.size()) {
      char c = s_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
        pos_++;
      } else {
        break;
      }
    }
  }
  bool consume(char c) {
    if (peek() == c) {
      pos_++;
      return true;
    }
    return false;
  }
  bool atEnd() {
    skipWs();
    return pos_ == s_.size();
  }
  bool parseString(std::string& out) {
    if (!consume('"')) return false;
    out.clear();
    while (pos_ < s_.size()) {
      char c = s_[pos_++];
      if (c == '"') return true;
      if (c == '\\') {
        if (pos_ >= s_.size()) return false;
        char esc = s_[pos_++];
        switch (esc) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            uint32_t cp = 0;
            if (!parseHex4(s_, pos_, cp)) return false;
            pos_ += 4;
            if (cp >= 0xD800 && cp <= 0xDBFF) {
              if (pos_ + 6 > s_.size() || s_[pos_] != '\\' || s_[pos_ + 1] != 'u') return false;
              uint32_t low = 0;
              if (!parseHex4(s_, pos_ + 2, low) || low < 0xDC00 || low > 0xDFFF) return false;
              pos_ += 6;
              cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
            } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
              return false;
            }
            appendUtf8(out, cp);
            break;
          }
          default: return false;
        }
      } else if (static_cast<unsigned char>(c) < 0x20) {
        return false;
      } else if (static_cast<unsigned char>(c) >= 0x80) {
        uint8_t b0 = static_cast<uint8_t>(c);
        auto readCont = [&](uint8_t lo, uint8_t hi, uint8_t& outByte) -> bool {
          if (pos_ >= s_.size()) return false;
          uint8_t b = static_cast<uint8_t>(s_[pos_]);
          if (b < lo || b > hi) return false;
          pos_++;
          outByte = b;
          return true;
        };
        uint8_t b1 = 0;
        uint8_t b2 = 0;
        uint8_t b3 = 0;
        if (b0 >= 0xC2 && b0 <= 0xDF) {
          if (!readCont(0x80, 0xBF, b1)) return false;
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
        } else if (b0 == 0xE0) {
          if (!readCont(0xA0, 0xBF, b1) || !readCont(0x80, 0xBF, b2)) return false;
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
          out.push_back(static_cast<char>(b2));
        } else if ((b0 >= 0xE1 && b0 <= 0xEC) || (b0 >= 0xEE && b0 <= 0xEF)) {
          if (!readCont(0x80, 0xBF, b1) || !readCont(0x80, 0xBF, b2)) return false;
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
          out.push_back(static_cast<char>(b2));
        } else if (b0 == 0xED) {
          if (!readCont(0x80, 0x9F, b1) || !readCont(0x80, 0xBF, b2)) return false;
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
          out.push_back(static_cast<char>(b2));
        } else if (b0 == 0xF0) {
          if (!readCont(0x90, 0xBF, b1) || !readCont(0x80, 0xBF, b2) ||
              !readCont(0x80, 0xBF, b3)) {
            return false;
          }
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
          out.push_back(static_cast<char>(b2));
          out.push_back(static_cast<char>(b3));
        } else if (b0 >= 0xF1 && b0 <= 0xF3) {
          if (!readCont(0x80, 0xBF, b1) || !readCont(0x80, 0xBF, b2) ||
              !readCont(0x80, 0xBF, b3)) {
            return false;
          }
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
          out.push_back(static_cast<char>(b2));
          out.push_back(static_cast<char>(b3));
        } else if (b0 == 0xF4) {
          if (!readCont(0x80, 0x8F, b1) || !readCont(0x80, 0xBF, b2) ||
              !readCont(0x80, 0xBF, b3)) {
            return false;
          }
          out.push_back(static_cast<char>(b0));
          out.push_back(static_cast<char>(b1));
          out.push_back(static_cast<char>(b2));
          out.push_back(static_cast<char>(b3));
        } else {
          return false;
        }
      } else {
        out.push_back(c);
      }
    }
    return false;
  }
  bool skipObject(int depth) {
    if (depth > kMaxNestingDepth) return false;
    std::set<std::string> seen;
    skipWs();
    if (!consume('{')) return false;
    skipWs();
    if (consume('}')) return true;
    while (true) {
      skipWs();
      std::string key;
      if (!parseString(key)) return false;
      if (!seen.insert(key).second) return false;
      skipWs();
      if (!consume(':')) return false;
      if (!skipValue(depth + 1)) return false;
      skipWs();
      if (consume('}')) return true;
      if (!consume(',')) return false;
    }
  }
  bool skipValue(int depth) {
    if (depth > kMaxNestingDepth) return false;
    skipWs();
    char c = peek();
    if (c == '"') {
      std::string dummy;
      return parseString(dummy);
    }
    if (c == '{') {
      return skipObject(depth);
    }
    if (c == '[') {
      pos_++;
      skipWs();
      if (consume(']')) return true;
      while (true) {
        if (!skipValue(depth + 1)) return false;
        skipWs();
        if (consume(']')) return true;
        if (!consume(',')) return false;
      }
    }
    if (s_.compare(pos_, 4, "true") == 0) { pos_ += 4; return true; }
    if (s_.compare(pos_, 5, "false") == 0) { pos_ += 5; return true; }
    if (s_.compare(pos_, 4, "null") == 0) { pos_ += 4; return true; }
    if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) {
      if (c == '-') pos_++;
      if (!std::isdigit(static_cast<unsigned char>(peek()))) return false;
      if (peek() == '0') {
        pos_++;
        if (std::isdigit(static_cast<unsigned char>(peek()))) return false;
      } else {
        while (std::isdigit(static_cast<unsigned char>(peek()))) pos_++;
      }
      if (peek() == '.') {
        pos_++;
        if (!std::isdigit(static_cast<unsigned char>(peek()))) return false;
        while (std::isdigit(static_cast<unsigned char>(peek()))) pos_++;
      }
      if (peek() == 'e' || peek() == 'E') {
        pos_++;
        if (peek() == '+' || peek() == '-') pos_++;
        if (!std::isdigit(static_cast<unsigned char>(peek()))) return false;
        while (std::isdigit(static_cast<unsigned char>(peek()))) pos_++;
      }
      return true;
    }
    return false;
  }

  std::string s_;
  size_t pos_{0};
};

std::vector<std::string> findHeaderValues(const std::string& headersLower,
                                          const std::string& headerNameLower) {
  std::vector<std::string> values;
  std::string prefix = headerNameLower + ":";
  size_t lineStart = 0;
  while (lineStart < headersLower.size()) {
    size_t lineEnd = headersLower.find("\r\n", lineStart);
    std::string line = headersLower.substr(
        lineStart, lineEnd == std::string::npos ? std::string::npos : lineEnd - lineStart);
    if (line.rfind(prefix, 0) == 0) {
      values.push_back(trimAscii(line.substr(prefix.size())));
    }
    if (lineEnd == std::string::npos) break;
    lineStart = lineEnd + 2;
  }
  return values;
}

bool setSocketNonBlocking(int fd) {
  int flags = fcntl(fd, F_GETFL, 0);
  if (flags < 0) return false;
  return fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

int remainingTimeoutMs(std::chrono::steady_clock::time_point deadline) {
  auto now = std::chrono::steady_clock::now();
  if (now >= deadline) return 0;
  auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
  return ms > INT_MAX ? INT_MAX : static_cast<int>(ms);
}

ssize_t recvWithDeadline(int fd, char* buf, size_t len,
                         std::chrono::steady_clock::time_point deadline,
                         const std::atomic<bool>& running) {
  while (running.load()) {
    int timeoutMs = remainingTimeoutMs(deadline);
    if (timeoutMs <= 0) {
      errno = ETIMEDOUT;
      return -1;
    }
    int sliceMs = timeoutMs > 250 ? 250 : timeoutMs;
    struct pollfd pfd {};
    pfd.fd = fd;
    pfd.events = POLLIN;
    int pr = poll(&pfd, 1, sliceMs);
    if (pr < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    if (pr == 0) {
      continue;
    }
    if ((pfd.revents & POLLNVAL) != 0) {
      errno = EBADF;
      return -1;
    }
    ssize_t n = recv(fd, buf, len, MSG_DONTWAIT);
    if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) {
      continue;
    }
    return n;
  }
  errno = ECANCELED;
  return -1;
}

bool sendAllWithDeadline(int fd, const char* data, size_t len,
                         std::chrono::steady_clock::time_point deadline,
                         const std::atomic<bool>& running) {
  size_t sent = 0;
  while (sent < len && running.load()) {
    int timeoutMs = remainingTimeoutMs(deadline);
    if (timeoutMs <= 0) return false;
    int sliceMs = timeoutMs > 250 ? 250 : timeoutMs;
    struct pollfd pfd {};
    pfd.fd = fd;
    pfd.events = POLLOUT;
    int pr = poll(&pfd, 1, sliceMs);
    if (pr < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (pr == 0) {
      continue;
    }
    if ((pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) != 0) {
      return false;
    }
    ssize_t n = send(fd, data + sent, len - sent, MSG_NOSIGNAL | MSG_DONTWAIT);
    if (n < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      return false;
    }
    if (n == 0) {
      return false;
    }
    sent += static_cast<size_t>(n);
  }
  return sent == len;
}

bool isRegularFile(const std::string& path) {
  struct stat st {};
  if (stat(path.c_str(), &st) != 0) return false;
  return S_ISREG(st.st_mode);
}

std::string readFileBytes(const std::string& path, bool& ok) {
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs) {
    ok = false;
    return "";
  }
  std::ostringstream oss;
  oss << ifs.rdbuf();
  ok = !ifs.bad();
  return oss.str();
}

int64_t nowEpochMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

} // namespace

LocalHttpServer::LocalHttpServer() {
  storageDir_ = ensurePrivateStorageDir();
}

LocalHttpServer::~LocalHttpServer() noexcept {
  stopServer();
}

std::pair<std::string, int64_t> LocalHttpServer::rotatePinLocked() {
  std::string pin = generateSecureSixDigitPin();
  if (pin.empty()) {
    pinActive_ = false;
    pairingPin_.clear();
    return {"", 0};
  }
  pairingPin_ = pin;
  pinExpiresAt_ = std::chrono::steady_clock::now() + std::chrono::seconds(kPinTtlSeconds);
  pinActive_ = true;
  failedPairAttempts_ = 0;
  return {pin, nowEpochMs() + static_cast<int64_t>(kPinTtlSeconds) * 1000};
}

std::string LocalHttpServer::rotatePairingPin() {
  std::lock_guard<std::mutex> lock(stateMutex_);
  auto [pin, expiresAtMs] = rotatePinLocked();
  if (pin.empty()) {
    return R"({"ok":false,"error":"CSPRNG unavailable"})";
  }
  return std::string("{\"ok\":true,\"pin\":\"") + jsonEscape(pin) +
         "\",\"expiresAtMs\":" + std::to_string(expiresAtMs) + "}";
}

std::string LocalHttpServer::startServer(double portDouble, std::string rootDir) {
  std::lock_guard<std::mutex> lock(lifecycleMutex_);
  int port = static_cast<int>(portDouble);
  if (port < 1024 || port > 65535) {
    return R"({"ok":false,"error":"Invalid port range"})";
  }

  if (running_.load()) {
    std::lock_guard<std::mutex> sl(stateMutex_);
    auto [pin, expiresAtMs] = rotatePinLocked();
    if (pin.empty()) {
      return R"({"ok":false,"error":"CSPRNG unavailable"})";
    }
    if (bridgeToken_.empty()) {
      bridgeToken_ = generateRandomHex(16);
      if (bridgeToken_.empty()) {
        return R"({"ok":false,"error":"CSPRNG unavailable"})";
      }
    }
    return std::string("{\"ok\":true,\"port\":") + std::to_string(port_.load()) +
           ",\"pin\":\"" + jsonEscape(pin) + "\",\"expiresAtMs\":" +
           std::to_string(expiresAtMs) + ",\"bridgeToken\":\"" +
           jsonEscape(bridgeToken_) + "\"}";
  }

  char rootBuf[PATH_MAX] = {0};
  if (realpath(rootDir.c_str(), rootBuf) == nullptr) {
    std::string err = std::string("Root dir unavailable: ") + rootDir + " (" + std::strerror(errno) + ")";
    return std::string("{\"ok\":false,\"error\":\"") + jsonEscape(err) + "\"}";
  }
  std::string resolvedRoot(rootBuf);

  int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0) {
    return std::string("{\"ok\":false,\"error\":\"socket() failed: ") +
           jsonEscape(std::strerror(errno)) + "\"}";
  }
  if (!setSocketNonBlocking(fd)) {
    std::string err = std::string("fcntl(O_NONBLOCK) failed: ") + std::strerror(errno);
    close(fd);
    return std::string("{\"ok\":false,\"error\":\"") + jsonEscape(err) + "\"}";
  }

  int opt = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

  struct sockaddr_in addr {};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = htons(static_cast<uint16_t>(port));

  if (bind(fd, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0) {
    std::string err = std::string("bind() failed: ") + std::strerror(errno);
    close(fd);
    return std::string("{\"ok\":false,\"error\":\"") + jsonEscape(err) + "\"}";
  }

  if (listen(fd, 16) != 0) {
    std::string err = std::string("listen() failed: ") + std::strerror(errno);
    close(fd);
    return std::string("{\"ok\":false,\"error\":\"") + jsonEscape(err) + "\"}";
  }

  std::string bridgeToken = generateRandomHex(16);
  if (bridgeToken.empty()) {
    close(fd);
    return R"({"ok":false,"error":"CSPRNG unavailable"})";
  }

  std::string pin;
  int64_t expiresAtMs = 0;
  {
    std::lock_guard<std::mutex> sl(stateMutex_);
    auto pair = rotatePinLocked();
    pin = pair.first;
    expiresAtMs = pair.second;
    if (!pin.empty()) {
      bridgeToken_ = bridgeToken;
    }
  }
  if (pin.empty()) {
    close(fd);
    return R"({"ok":false,"error":"CSPRNG unavailable"})";
  }

  serverFd_.store(fd);
  port_.store(port);
  running_.store(true);
  serverThread_ = std::thread([this, fd, resolvedRoot]() {
    runServerLoop(fd, resolvedRoot);
  });

  return std::string("{\"ok\":true,\"port\":") + std::to_string(port) +
         ",\"pin\":\"" + jsonEscape(pin) + "\",\"expiresAtMs\":" +
         std::to_string(expiresAtMs) + ",\"bridgeToken\":\"" +
         jsonEscape(bridgeToken) + "\"}";
}

void LocalHttpServer::stopServer() {
  std::lock_guard<std::mutex> lock(lifecycleMutex_);
  running_.store(false);
  int fd = serverFd_.exchange(-1);
  if (fd >= 0) {
    shutdown(fd, SHUT_RDWR);
  }
  {
    std::lock_guard<std::mutex> wlock(workersMutex_);
    for (const auto& entry : workers_) {
      if (entry->clientFd >= 0) {
        shutdown(entry->clientFd, SHUT_RDWR);
      }
    }
  }
  if (serverThread_.joinable()) {
    serverThread_.join();
  }
  if (fd >= 0) {
    close(fd);
  }
  std::vector<std::unique_ptr<WorkerEntry>> remaining;
  {
    std::lock_guard<std::mutex> wlock(workersMutex_);
    for (const auto& entry : workers_) {
      if (entry->clientFd >= 0) {
        shutdown(entry->clientFd, SHUT_RDWR);
      }
    }
    remaining = std::move(workers_);
    workers_.clear();
  }
  for (auto& entry : remaining) {
    if (entry->thread.joinable()) {
      entry->thread.join();
    }
    if (entry->clientFd >= 0) {
      close(entry->clientFd);
      entry->clientFd = -1;
    }
  }
  {
    std::lock_guard<std::mutex> sl(stateMutex_);
    bridgeToken_.clear();
  }
}

std::string LocalHttpServer::consumePairedAuth() {
  std::lock_guard<std::mutex> lock(stateMutex_);
  std::string out = std::move(pairedAuthJson_);
  pairedAuthJson_.clear();
  return out;
}

void LocalHttpServer::setDiagnostics(std::string json) {
  if (json.size() > kMaxDiagnosticsBytes) {
    return;
  }
  MiniJsonParser parser(json);
  if (!parser.isValidJson()) {
    return;
  }
  std::lock_guard<std::mutex> lock(stateMutex_);
  diagnosticsJson_ = std::move(json);
}

std::string LocalHttpServer::readStorage(std::string key) {
  if (!isValidStorageKey(key)) return "";
  std::lock_guard<std::mutex> lock(storageMutex_);
  if (storageDir_.empty()) {
    storageDir_ = ensurePrivateStorageDir();
  }
  if (storageDir_.empty()) return "";
  std::string fullPath = storageDir_ + "/" + key + ".json";
  struct stat st {};
  if (lstat(fullPath.c_str(), &st) != 0 || !S_ISREG(st.st_mode) || S_ISLNK(st.st_mode)) {
    return "";
  }
  bool ok = false;
  std::string data = readFileBytes(fullPath, ok);
  return ok ? data : "";
}

bool LocalHttpServer::writeStorage(std::string key, std::string value) {
  if (!isValidStorageKey(key) || value.size() > kMaxStorageValueBytes) return false;
  std::lock_guard<std::mutex> lock(storageMutex_);
  if (storageDir_.empty()) {
    storageDir_ = ensurePrivateStorageDir();
  }
  if (storageDir_.empty()) return false;

  std::string randSuffix = generateRandomHex(8);
  if (randSuffix.empty()) return false;
  std::string tmpPath = storageDir_ + "/." + key + "." + randSuffix + ".tmp";
  std::string finalPath = storageDir_ + "/" + key + ".json";

  int fd = open(tmpPath.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return false;

  size_t written = 0;
  while (written < value.size()) {
    ssize_t n = write(fd, value.data() + written, value.size() - written);
    if (n <= 0) {
      if (n < 0 && errno == EINTR) continue;
      close(fd);
      unlink(tmpPath.c_str());
      return false;
    }
    written += static_cast<size_t>(n);
  }

  if (fsync(fd) != 0) {
    close(fd);
    unlink(tmpPath.c_str());
    return false;
  }
  if (close(fd) != 0) {
    unlink(tmpPath.c_str());
    return false;
  }
  if (rename(tmpPath.c_str(), finalPath.c_str()) != 0) {
    unlink(tmpPath.c_str());
    return false;
  }
  int dirFd = open(storageDir_.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (dirFd < 0) return false;
  int dirSync = fsync(dirFd);
  int dirClose = close(dirFd);
  return dirSync == 0 && dirClose == 0;
}

bool LocalHttpServer::deleteStorage(std::string key) {
  if (!isValidStorageKey(key)) return false;
  std::lock_guard<std::mutex> lock(storageMutex_);
  if (storageDir_.empty()) {
    storageDir_ = ensurePrivateStorageDir();
  }
  if (storageDir_.empty()) return false;
  std::string finalPath = storageDir_ + "/" + key + ".json";
  if (unlink(finalPath.c_str()) != 0 && errno != ENOENT) {
    return false;
  }
  int dirFd = open(storageDir_.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (dirFd < 0) return false;
  int dirSync = fsync(dirFd);
  int dirClose = close(dirFd);
  return dirSync == 0 && dirClose == 0;
}

void LocalHttpServer::reapFinishedWorkers() {
  std::vector<std::unique_ptr<WorkerEntry>> done;
  {
    std::lock_guard<std::mutex> wlock(workersMutex_);
    auto it = workers_.begin();
    while (it != workers_.end()) {
      if ((*it)->finished) {
        done.push_back(std::move(*it));
        it = workers_.erase(it);
      } else {
        ++it;
      }
    }
  }
  for (auto& entry : done) {
    if (entry->thread.joinable()) {
      entry->thread.join();
    }
  }
}

void LocalHttpServer::runServerLoop(int listenFd, std::string resolvedRoot) {
  while (running_.load()) {
    struct pollfd pfd {};
    pfd.fd = listenFd;
    pfd.events = POLLIN;
    int pr = poll(&pfd, 1, 250);
    if (pr < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (pr == 0) {
      reapFinishedWorkers();
      continue;
    }
    if ((pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) != 0) {
      break;
    }

    struct sockaddr_in clientAddr {};
    socklen_t clientLen = sizeof(clientAddr);
    int clientFd = accept(listenFd, reinterpret_cast<struct sockaddr*>(&clientAddr), &clientLen);
    if (clientFd < 0) {
      if (!running_.load() || errno == EBADF || errno == EINVAL) {
        break;
      }
      if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
        continue;
      }
      continue;
    }
    reapFinishedWorkers();

    int flags = fcntl(clientFd, F_GETFD, 0);
    if (flags >= 0) fcntl(clientFd, F_SETFD, flags | FD_CLOEXEC);
    if (!setSocketNonBlocking(clientFd)) {
      close(clientFd);
      continue;
    }

    bool busy = false;
    {
      std::lock_guard<std::mutex> wlock(workersMutex_);
      if (!running_.load() || workers_.size() >= kMaxConcurrentWorkers) {
        busy = true;
      } else {
        auto entry = std::make_unique<WorkerEntry>();
        entry->clientFd = clientFd;
        WorkerEntry* rawEntry = entry.get();
        workers_.push_back(std::move(entry));
        try {
          rawEntry->thread = std::thread([this, rawEntry, clientFd, resolvedRoot]() {
            handleClient(clientFd, resolvedRoot);
            std::lock_guard<std::mutex> wl(workersMutex_);
            if (rawEntry->clientFd >= 0) {
              close(rawEntry->clientFd);
              rawEntry->clientFd = -1;
            }
            rawEntry->finished = true;
          });
        } catch (...) {
          workers_.pop_back();
          close(clientFd);
        }
      }
    }

    if (busy) {
      if (running_.load()) {
        auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(100);
        sendHttpResponse(clientFd, 503, "Service Unavailable", "text/plain", "Server busy",
                         deadline);
      }
      close(clientFd);
    }
  }
}

void LocalHttpServer::sendHttpResponse(int clientFd, int status, const std::string& statusText,
                                       const std::string& contentType, const std::string& body,
                                       std::chrono::steady_clock::time_point deadline,
                                       bool headOnly) {
  std::ostringstream oss;
  oss << "HTTP/1.1 " << status << " " << statusText << "\r\n"
      << "Content-Type: " << contentType << "\r\n"
      << "Content-Length: " << body.size() << "\r\n"
      << "Cache-Control: no-cache\r\n"
      << "X-Content-Type-Options: nosniff\r\n"
      << "Connection: close\r\n\r\n";
  std::string header = oss.str();
  if (!sendAllWithDeadline(clientFd, header.data(), header.size(), deadline, running_)) {
    return;
  }
  if (!headOnly && !body.empty()) {
    sendAllWithDeadline(clientFd, body.data(), body.size(), deadline, running_);
  }
}

bool LocalHttpServer::handlePairRequest(const std::string& headersLower, const std::string& body,
                                        int& statusOut, std::string& responseBodyOut) {
  auto headerPins = findHeaderValues(headersLower, "x-pairing-pin");
  std::string headerPin = headerPins.empty() ? "" : headerPins[0];
  std::string bodyPin;
  std::string authSlice;

  MiniJsonParser parser(body);
  if (!parser.parseTopLevelPair(bodyPin, authSlice)) {
    statusOut = 400;
    responseBodyOut = R"({"ok":false,"error":"Invalid JSON payload"})";
    return false;
  }

  std::string providedPin = !headerPin.empty() ? headerPin : bodyPin;

  {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!pinActive_ || pairingPin_.empty()) {
      statusOut = 403;
      responseBodyOut = R"({"ok":false,"error":"No active pairing PIN. Generate a new PIN on TV."})";
      return false;
    }
    if (std::chrono::steady_clock::now() > pinExpiresAt_) {
      pinActive_ = false;
      pairingPin_.clear();
      statusOut = 403;
      responseBodyOut = R"({"ok":false,"error":"Pairing PIN expired. Generate a new PIN on TV."})";
      return false;
    }
    if (failedPairAttempts_ >= kMaxFailedPairAttempts) {
      statusOut = 429;
      responseBodyOut = R"({"ok":false,"error":"Too many failed attempts. Generate a new PIN on TV."})";
      return false;
    }
    if (!constantTimeEquals(pairingPin_, providedPin)) {
      failedPairAttempts_++;
      statusOut = 403;
      responseBodyOut = R"({"ok":false,"error":"Invalid pairing PIN"})";
      return false;
    }
  }

  MiniJsonParser authParser(authSlice);
  if (authSlice.empty() || !authParser.validateAuthObject()) {
    statusOut = 400;
    responseBodyOut = R"({"ok":false,"error":"Missing or invalid auth fields"})";
    return false;
  }

  {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!pinActive_ || !constantTimeEquals(pairingPin_, providedPin)) {
      statusOut = 403;
      responseBodyOut = R"({"ok":false,"error":"Pairing PIN already consumed"})";
      return false;
    }
    pairedAuthJson_ = authSlice;
    // Single-use PIN invalidation immediately after accepting credentials.
    pinActive_ = false;
    pairingPin_.clear();
    failedPairAttempts_ = 0;
  }

  statusOut = 200;
  responseBodyOut = R"({"ok":true})";
  return true;
}

void LocalHttpServer::handleClient(int clientFd, const std::string& resolvedRoot) {
  auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(kRequestDeadlineSeconds);

  std::string raw;
  raw.reserve(2048);
  char buf[4096];
  size_t headerEnd = std::string::npos;
  size_t contentLength = 0;

  while (raw.size() < kMaxRequestBytes) {
    ssize_t n = recvWithDeadline(clientFd, buf, sizeof(buf), deadline, running_);
    if (n <= 0) break;
    raw.append(buf, static_cast<size_t>(n));
    if (headerEnd == std::string::npos) {
      headerEnd = raw.find("\r\n\r\n");
      if (headerEnd != std::string::npos) {
        size_t firstLineEnd = raw.find("\r\n");
        std::string headersLower = (firstLineEnd == std::string::npos || firstLineEnd >= headerEnd)
                                       ? ""
                                       : toLowerAscii(raw.substr(firstLineEnd + 2, headerEnd - (firstLineEnd + 2)));
        auto teValues = findHeaderValues(headersLower, "transfer-encoding");
        if (!teValues.empty()) {
          sendHttpResponse(clientFd, 501, "Not Implemented", "application/json",
                           R"({"ok":false,"error":"Transfer-Encoding not supported"})", deadline);
          return;
        }
        auto clValues = findHeaderValues(headersLower, "content-length");
        if (clValues.size() > 1) {
          sendHttpResponse(clientFd, 400, "Bad Request", "application/json",
                           R"({"ok":false,"error":"Duplicate Content-Length header"})", deadline);
          return;
        }
        if (clValues.size() == 1) {
          const std::string& clStr = clValues[0];
          if (clStr.empty() || !std::isdigit(static_cast<unsigned char>(clStr[0]))) {
            sendHttpResponse(clientFd, 400, "Bad Request", "application/json",
                             R"({"ok":false,"error":"Invalid Content-Length"})", deadline);
            return;
          }
          char* endPtr = nullptr;
          errno = 0;
          unsigned long long parsed = std::strtoull(clStr.c_str(), &endPtr, 10);
          if (errno != 0 || endPtr != clStr.c_str() + clStr.size() || parsed > kMaxRequestBytes) {
            sendHttpResponse(clientFd, 413, "Payload Too Large", "application/json",
                             R"({"ok":false,"error":"Payload too large"})", deadline);
            return;
          }
          contentLength = static_cast<size_t>(parsed);
        }
      }
    }
    if (headerEnd != std::string::npos && raw.size() >= headerEnd + 4 + contentLength) {
      break;
    }
  }

  if (headerEnd == std::string::npos) {
    return;
  }

  std::string headersBlock = raw.substr(0, headerEnd);
  size_t firstLineEnd = headersBlock.find("\r\n");
  std::string requestLine = headersBlock.substr(0, firstLineEnd);
  std::string headersLower = firstLineEnd == std::string::npos
                                 ? ""
                                 : toLowerAscii(headersBlock.substr(firstLineEnd + 2));

  std::istringstream rls(requestLine);
  std::string method, target;
  rls >> method >> target;
  if (method.empty() || target.empty()) {
    sendHttpResponse(clientFd, 400, "Bad Request", "application/json", R"({"ok":false})", deadline);
    return;
  }

  size_t qpos = target.find('?');
  std::string rawPath = qpos == std::string::npos ? target : target.substr(0, qpos);
  std::string decodedPath;
  if (!urlDecode(rawPath, decodedPath) || hasPathTraversalSegment(decodedPath)) {
    sendHttpResponse(clientFd, 400, "Bad Request", "text/plain", "Bad path", deadline);
    return;
  }

  if (decodedPath == "/api/health" && (method == "GET" || method == "HEAD")) {
    sendHttpResponse(clientFd, 200, "OK", "application/json", R"({"status":"ok"})", deadline,
                     method == "HEAD");
    return;
  }

  if (decodedPath == "/api/diag" && (method == "GET" || method == "HEAD")) {
    std::string diag;
    {
      std::lock_guard<std::mutex> lock(stateMutex_);
      diag = diagnosticsJson_;
    }
    sendHttpResponse(clientFd, 200, "OK", "application/json", diag, deadline, method == "HEAD");
    return;
  }

  if (decodedPath == "/api/pair") {
    if (method != "POST") {
      sendHttpResponse(clientFd, 405, "Method Not Allowed", "application/json",
                       R"({"ok":false,"error":"Method not allowed"})", deadline);
      return;
    }
    if (raw.size() < headerEnd + 4 + contentLength) {
      sendHttpResponse(clientFd, 400, "Bad Request", "application/json",
                       R"({"ok":false,"error":"Incomplete request body"})", deadline);
      return;
    }
    std::string body = raw.substr(headerEnd + 4, contentLength);
    int status = 500;
    std::string respBody;
    handlePairRequest(headersLower, body, status, respBody);
    const char* text = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 403 ? "Forbidden" : "Too Many Requests";
    sendHttpResponse(clientFd, status, text, "application/json", respBody, deadline);
    return;
  }

  if (method != "GET" && method != "HEAD") {
    sendHttpResponse(clientFd, 405, "Method Not Allowed", "text/plain", "Method not allowed", deadline);
    return;
  }

  if (decodedPath == "/" || decodedPath.empty()) {
    decodedPath = "/index.html";
  }

  std::string candidate = resolvedRoot + decodedPath;
  char fileBuf[PATH_MAX] = {0};
  std::string resolvedFile;
  if (realpath(candidate.c_str(), fileBuf) != nullptr) {
    resolvedFile = fileBuf;
  }

  std::string rootPrefix = resolvedRoot.back() == '/' ? resolvedRoot : resolvedRoot + "/";
  bool insideRoot = !resolvedFile.empty() &&
                    (resolvedFile == resolvedRoot || resolvedFile.rfind(rootPrefix, 0) == 0);

  if (!insideRoot || !isRegularFile(resolvedFile)) {
    if (hasExtensionAfterLastSlash(decodedPath)) {
      sendHttpResponse(clientFd, 404, "Not Found", "text/plain", "Not found", deadline,
                       method == "HEAD");
      return;
    }
    resolvedFile = rootPrefix + "index.html";
    if (!isRegularFile(resolvedFile)) {
      sendHttpResponse(clientFd, 404, "Not Found", "text/plain", "Missing index.html", deadline,
                       method == "HEAD");
      return;
    }
  }

  bool ok = false;
  std::string content = readFileBytes(resolvedFile, ok);
  if (!ok) {
    sendHttpResponse(clientFd, 500, "Internal Server Error", "text/plain", "Failed to read asset",
                     deadline);
    return;
  }

  sendHttpResponse(clientFd, 200, "OK", getMimeType(resolvedFile), content, deadline,
                   method == "HEAD");
}

} // namespace LocalHttpServerTurboModule
