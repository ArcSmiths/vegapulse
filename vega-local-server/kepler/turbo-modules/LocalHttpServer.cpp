#include "LocalHttpServer.h"

#include <algorithm>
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
#include <functional>
#include <iterator>
#include <netinet/in.h>
#include <optional>
#include <poll.h>
#include <set>
#include <sstream>
#include <string_view>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif
#ifndef SOCK_CLOEXEC
#define SOCK_CLOEXEC 0
#endif
#ifndef VEGA_LOCAL_SERVER_STORAGE_DIR
#define VEGA_LOCAL_SERVER_STORAGE_DIR "/data/vegapulse"
#endif
#ifndef VEGA_LOCAL_SERVER_APPSTORE_EDITION
#define VEGA_LOCAL_SERVER_APPSTORE_EDITION 0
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
constexpr std::string_view kEmbedAssetName = "spotify-embed.html";
constexpr const char* kPrivateStorageDir = VEGA_LOCAL_SERVER_STORAGE_DIR;
static_assert(kPrivateStorageDir[0] == '/',
              "VEGA_LOCAL_SERVER_STORAGE_DIR must be an absolute path");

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

bool hasControlCharacter(const std::string& value) {
  for (unsigned char c : value) {
    if (c < 0x20 || c == 0x7F) return true;
  }
  return false;
}

// Matches String.prototype.trim(), so the app host never discards a value after the PIN is consumed.
bool isBlank(std::string_view text) {
  static constexpr std::string_view kSpaces[] = {
      u8" ",      u8"\u00A0", u8"\u1680", u8"\u2000", u8"\u2001", u8"\u2002", u8"\u2003",
      u8"\u2004", u8"\u2005", u8"\u2006", u8"\u2007", u8"\u2008", u8"\u2009", u8"\u200A",
      u8"\u2028", u8"\u2029", u8"\u202F", u8"\u205F", u8"\u3000", u8"\uFEFF"};
  while (!text.empty()) {
    const auto* space = std::find_if(std::begin(kSpaces), std::end(kSpaces), [&](std::string_view candidate) {
      return text.substr(0, candidate.size()) == candidate;
    });
    if (space == std::end(kSpaces)) return false;
    text.remove_prefix(space->size());
  }
  return true;
}

bool isAsciiDigit(char c) {
  return c >= '0' && c <= '9';
}

bool isHostLabelChar(char c) {
  return isAsciiDigit(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-' || c == '_';
}

// inet_pton(AF_INET) accepts leading zeros on some platforms, which browsers read as octal.
bool isIpv4Literal(std::string_view text) {
  for (int octet = 0; octet < 4; octet++) {
    const size_t length = octet == 3 ? text.size() : text.find('.');
    if (length == 0 || length == std::string_view::npos || length > 3) return false;
    int value = 0;
    for (char c : text.substr(0, length)) {
      if (!isAsciiDigit(c)) return false;
      value = value * 10 + (c - '0');
    }
    if (value > 255 || (length > 1 && text[0] == '0')) return false;
    text.remove_prefix(octet == 3 ? length : length + 1);
  }
  return true;
}

bool isIpv6Literal(const std::string& text) {
  struct in6_addr addr {};
  if (!std::all_of(text.begin(), text.end(), [](char c) { return isHexDigit(c) || c == ':' || c == '.'; }) ||
      inet_pton(AF_INET6, text.c_str(), &addr) != 1) {
    return false;
  }
  return text.find('.') == std::string::npos ||
         isIpv4Literal(std::string_view(text).substr(text.rfind(':') + 1));
}

// Browsers parse a host whose last label is numeric as an IPv4 address.
bool isNumericLabel(std::string_view label) {
  if (label.size() >= 2 && label[0] == '0' && (label[1] == 'x' || label[1] == 'X')) {
    return std::all_of(label.begin() + 2, label.end(), isHexDigit);
  }
  return std::all_of(label.begin(), label.end(), isAsciiDigit);
}

int punycodeDigit(char c) {
  if (c >= 'a' && c <= 'z') return c - 'a';
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (isAsciiDigit(c)) return c - '0' + 26;
  return -1;
}

bool isDecodedHostCodePoint(uint32_t cp) {
  if (cp < 0xA0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return false;
  std::string utf8;
  appendUtf8(utf8, cp);
  return !isBlank(utf8);
}

// RFC 3492 section 6.2 decoder for the text after "xn--". Every decoded code point is non-ASCII, and the literal
// ASCII ones are already limited to isHostLabelChar, so only validity and length are tracked, not positions.
bool isValidPunycodeLabel(std::string_view encoded) {
  constexpr uint32_t kMaxInt = INT32_MAX;
  const size_t delimiter = encoded.rfind('-');
  uint32_t length = delimiter == std::string_view::npos ? 0 : static_cast<uint32_t>(delimiter);
  size_t pos = length > 0 ? length + 1 : 0;
  if (pos >= encoded.size()) return false;

  uint32_t codePoint = 128;
  uint32_t index = 0;
  uint32_t bias = 72;
  while (pos < encoded.size()) {
    const uint32_t previousIndex = index;
    uint32_t weight = 1;
    for (uint32_t k = 36;; k += 36) {
      const int parsed = pos < encoded.size() ? punycodeDigit(encoded[pos++]) : -1;
      if (parsed < 0) return false;
      const uint32_t digit = static_cast<uint32_t>(parsed);
      if (digit > (kMaxInt - index) / weight) return false;
      index += digit * weight;
      const uint32_t threshold = k <= bias ? 1 : std::min<uint32_t>(k - bias, 26);
      if (digit < threshold) break;
      if (weight > kMaxInt / (36 - threshold)) return false;
      weight *= 36 - threshold;
    }

    length++;
    uint32_t delta = (index - previousIndex) / (previousIndex == 0 ? 700 : 2);
    delta += delta / length;
    bias = 0;
    for (; delta > 455; bias += 36) delta /= 35;
    bias += 36 * delta / (delta + 38);

    if (index / length > kMaxInt - codePoint) return false;
    codePoint += index / length;
    if (!isDecodedHostCodePoint(codePoint)) return false;
    index = index % length + 1;
  }
  return true;
}

bool isHostLabel(std::string_view label) {
  if (label.empty() || !std::all_of(label.begin(), label.end(), isHostLabelChar)) return false;
  return toLowerAscii(std::string(label.substr(0, 4))) != "xn--" || isValidPunycodeLabel(label.substr(4));
}

bool isHostName(std::string_view host) {
  std::string_view rest = host;
  if (!rest.empty() && rest.back() == '.') rest.remove_suffix(1);
  while (true) {
    const size_t dot = rest.find('.');
    const std::string_view label = rest.substr(0, dot);
    if (!isHostLabel(label)) return false;
    if (dot == std::string_view::npos) return !isNumericLabel(label) || isIpv4Literal(host);
    rest.remove_prefix(dot + 1);
  }
}

bool isPortNumber(const std::string& port) {
  if (port.empty() || port.size() > 5 || !std::all_of(port.begin(), port.end(), isAsciiDigit)) return false;
  const int value = std::stoi(port);
  return value > 0 && value <= 65535;
}

// Accepts http(s)://host[:port][/path]. Keep in step with isServerUrl in the VegaPulse app host.
bool isServerUrl(const std::string& url) {
  size_t authorityStart = 0;
  if (url.rfind("http://", 0) == 0) {
    authorityStart = 7;
  } else if (url.rfind("https://", 0) == 0) {
    authorityStart = 8;
  } else {
    return false;
  }
  if (hasControlCharacter(url) || url.find_first_of(" \\?#") != std::string::npos) {
    return false;
  }
  const std::string authority = url.substr(authorityStart, url.find('/', authorityStart) - authorityStart);

  size_t hostEnd = 0;
  if (!authority.empty() && authority[0] == '[') {
    const size_t close = authority.find(']');
    if (close == std::string::npos || !isIpv6Literal(authority.substr(1, close - 1))) return false;
    hostEnd = close + 1;
  } else {
    hostEnd = std::min(authority.find(':'), authority.size());
    if (!isHostName(authority.substr(0, hostEnd))) return false;
  }
  return hostEnd == authority.size() ||
         (authority[hostEnd] == ':' && isPortNumber(authority.substr(hostEnd + 1)));
}

enum class AuthFieldType {
  kNonBlankString,
  kPrintableString,
  kServerUrl,
  kPositiveNumber,
  kForbidden,
};

struct AuthField {
  std::string_view name;
  AuthFieldType type;
  bool required;
};

struct ProviderAuthSchema {
  std::string_view id;
  const AuthField* fields;
  size_t fieldCount;
};

#if !VEGA_LOCAL_SERVER_APPSTORE_EDITION
constexpr AuthField kSpotifyFields[] = {
    {"clientId", AuthFieldType::kNonBlankString, true},
    {"accessToken", AuthFieldType::kNonBlankString, true},
    {"refreshToken", AuthFieldType::kNonBlankString, true},
    {"expiresAt", AuthFieldType::kPositiveNumber, true},
};
constexpr AuthField kAppleFields[] = {
    {"developerToken", AuthFieldType::kNonBlankString, true},
    {"musicUserToken", AuthFieldType::kNonBlankString, true},
    {"storefront", AuthFieldType::kPrintableString, false},
    {"expiresAt", AuthFieldType::kPositiveNumber, false},
};
#endif
constexpr AuthField kJellyfinFields[] = {
    {"serverUrl", AuthFieldType::kServerUrl, true},
    {"accessToken", AuthFieldType::kNonBlankString, true},
    {"userId", AuthFieldType::kNonBlankString, true},
    {"deviceId", AuthFieldType::kNonBlankString, true},
    {"password", AuthFieldType::kForbidden, false},
};
constexpr AuthField kSubsonicFields[] = {
    {"serverUrl", AuthFieldType::kServerUrl, true},
    {"username", AuthFieldType::kNonBlankString, true},
    {"password", AuthFieldType::kNonBlankString, true},
};

// The Appstore edition omits these schemas, so handlePairRequest rejects both providers before it reads the PIN.
constexpr std::string_view kSpotifyProviderId = "spotify";
constexpr ProviderAuthSchema kProviderAuthSchemas[] = {
#if !VEGA_LOCAL_SERVER_APPSTORE_EDITION
    {kSpotifyProviderId, kSpotifyFields, std::size(kSpotifyFields)},
    {"apple", kAppleFields, std::size(kAppleFields)},
#endif
    {"jellyfin", kJellyfinFields, std::size(kJellyfinFields)},
    {"subsonic", kSubsonicFields, std::size(kSubsonicFields)},
};

const ProviderAuthSchema* findProviderAuthSchema(std::string_view provider) {
  for (const ProviderAuthSchema& schema : kProviderAuthSchemas) {
    if (schema.id == provider) return &schema;
  }
  return nullptr;
}

struct PairRequest {
  std::string pin;
  std::optional<std::string> provider;
  std::string authSlice;
};

// Strict bounded JSON parser owning its input string (no dangling references).
class MiniJsonParser {
public:
  explicit MiniJsonParser(std::string s) : s_(std::move(s)) {}

  bool parseTopLevelPair(PairRequest& out) {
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
        out.pin = std::move(parsedPin);
      } else if (key == "provider") {
        MiniJsonParser sub(s_.substr(valStart, valEnd - valStart));
        std::string parsedProvider;
        if (!sub.parseString(parsedProvider) || !sub.atEnd()) return false;
        out.provider = std::move(parsedProvider);
      } else if (key == "auth") {
        std::string slice = s_.substr(valStart, valEnd - valStart);
        if (slice.empty() || slice[0] != '{') return false;
        out.authSlice = std::move(slice);
      }
      skipWs();
      if (consume('}')) break;
      if (!consume(',')) return false;
    }
    return atEnd();
  }

  bool validateProviderAuthObject(const ProviderAuthSchema& schema) {
    pos_ = 0;
    std::set<std::string, std::less<>> seen;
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
      for (size_t i = 0; i < schema.fieldCount; i++) {
        const AuthField& field = schema.fields[i];
        if (key == field.name &&
            !isValidAuthFieldValue(field.type, s_.substr(valStart, valEnd - valStart))) {
          return false;
        }
      }
      skipWs();
      if (consume('}')) break;
      if (!consume(',')) return false;
    }
    if (!atEnd()) return false;
    for (size_t i = 0; i < schema.fieldCount; i++) {
      const AuthField& field = schema.fields[i];
      if (field.required && seen.find(field.name) == seen.end()) return false;
    }
    return true;
  }

  bool isValidJson() {
    pos_ = 0;
    if (!skipValue(1)) return false;
    return atEnd();
  }

private:
  static bool isValidAuthFieldValue(AuthFieldType type, const std::string& raw) {
    if (type == AuthFieldType::kForbidden) return false;
    if (type == AuthFieldType::kPositiveNumber) {
      if (raw.empty() || !std::isdigit(static_cast<unsigned char>(raw[0]))) return false;
      char* endPtr = nullptr;
      double number = std::strtod(raw.c_str(), &endPtr);
      return endPtr == raw.c_str() + raw.size() && std::isfinite(number) && number > 0.0;
    }
    MiniJsonParser sub(raw);
    std::string value;
    if (!sub.parseString(value) || !sub.atEnd()) return false;
    switch (type) {
      case AuthFieldType::kNonBlankString: return !isBlank(value) && !hasControlCharacter(value);
      case AuthFieldType::kPrintableString: return !hasControlCharacter(value);
      case AuthFieldType::kServerUrl: return isServerUrl(value);
      case AuthFieldType::kPositiveNumber:
      case AuthFieldType::kForbidden: break;
    }
    return false;
  }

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

// Returns the canonical path of a regular file under rootPrefix, or "" if it is missing or escapes the root.
std::string resolveContainedFile(const std::string& rootPrefix, const std::string& candidate) {
  char buf[PATH_MAX] = {0};
  if (realpath(candidate.c_str(), buf) == nullptr) return "";
  std::string resolved(buf);
  return resolved.rfind(rootPrefix, 0) == 0 && isRegularFile(resolved) ? resolved : "";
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
  PairRequest request;

  MiniJsonParser parser(body);
  if (!parser.parseTopLevelPair(request)) {
    statusOut = 400;
    responseBodyOut = R"({"ok":false,"error":"Invalid JSON payload"})";
    return false;
  }

  const ProviderAuthSchema* schema =
      findProviderAuthSchema(request.provider ? std::string_view(*request.provider) : kSpotifyProviderId);
  if (schema == nullptr) {
    statusOut = 400;
    responseBodyOut = R"({"ok":false,"error":"Unsupported provider"})";
    return false;
  }

  std::string providedPin = !headerPin.empty() ? headerPin : request.pin;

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

  MiniJsonParser authParser(request.authSlice);
  if (request.authSlice.empty() || !authParser.validateProviderAuthObject(*schema)) {
    statusOut = 400;
    responseBodyOut = R"({"ok":false,"error":"Missing or invalid auth fields"})";
    return false;
  }

  std::string pairedAuthJson =
      schema->id == kSpotifyProviderId
          ? request.authSlice
          : std::string("{\"provider\":\"").append(schema->id) + "\",\"auth\":" + request.authSlice + "}";

  {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!pinActive_ || !constantTimeEquals(pairingPin_, providedPin)) {
      statusOut = 403;
      responseBodyOut = R"({"ok":false,"error":"Pairing PIN already consumed"})";
      return false;
    }
    pairedAuthJson_ = std::move(pairedAuthJson);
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

  const std::string rootPrefix = resolvedRoot.back() == '/' ? resolvedRoot : resolvedRoot + "/";
  std::string resolvedFile = resolveContainedFile(rootPrefix, resolvedRoot + decodedPath);
  if (resolvedFile.empty() && !hasExtensionAfterLastSlash(decodedPath)) {
    resolvedFile = resolveContainedFile(rootPrefix, rootPrefix + "index.html");
  }

  // The embed page runs third-party script, so it has exactly one URL and no encoded or doubled-slash aliases.
  const std::string embedAsset(kEmbedAssetName);
  const bool isEmbedAlias = resolvedFile == rootPrefix + embedAsset && rawPath != "/" + embedAsset;
  if (resolvedFile.empty() || isEmbedAlias) {
    sendHttpResponse(clientFd, 404, "Not Found", "text/plain", "Not found", deadline,
                     method == "HEAD");
    return;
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
