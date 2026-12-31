cmake_minimum_required(VERSION 3.15)

project(LocalHttpServer
        VERSION 1.0
        LANGUAGES CXX C)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# Fail at compile time for unresolved symbols. This can catch cases
# where we forget to add .cpp files to the CMake target shared object
# library. If your use case requires dynamic symbol linking, remove
# these lines.
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_link_options("LINKER:--no-undefined" "LINKER:-z,defs")
endif()

if (CMAKE_SYSTEM_NAME STREQUAL Android)
  add_compile_definitions(ANDROID)
endif()

set(HEADERS
  kepler/turbo-modules/generated/LocalHttpServerSpec.h
  kepler/turbo-modules/LocalHttpServer.h
)
set(SOURCES
    kepler/turbo-modules/generated/LocalHttpServerSpec.cpp
    kepler/turbo-modules/LocalHttpServer.cpp
    kepler/AutoLinkInit.cpp
)

set(VEGA_LOCAL_SERVER_STORAGE_DIR "/data/vegapulse" CACHE STRING "Private on-device storage directory")
option(VEGA_LOCAL_SERVER_APPSTORE_EDITION "Disable Spotify and Apple pairing at native boundary" OFF)

find_package(turbomoduleAPI CONFIG REQUIRED)
find_package(Threads REQUIRED)

kepler_add_turbo_module_library(LocalHttpServer SHARED ${HEADERS} ${SOURCES})

if (CMAKE_SYSTEM_NAME STREQUAL Android)
    list(APPEND LIBRARIES
        android log)
endif()
target_link_libraries(LocalHttpServer PRIVATE ${LIBRARIES} Threads::Threads)
target_compile_definitions(LocalHttpServer PRIVATE
    "VEGA_LOCAL_SERVER_STORAGE_DIR=\"${VEGA_LOCAL_SERVER_STORAGE_DIR}\"")
if(VEGA_LOCAL_SERVER_APPSTORE_EDITION)
  target_compile_definitions(LocalHttpServer PRIVATE VEGA_LOCAL_SERVER_APPSTORE_EDITION=1)
endif()

install(TARGETS LocalHttpServer)
