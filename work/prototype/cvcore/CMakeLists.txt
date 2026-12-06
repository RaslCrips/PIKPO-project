cmake_minimum_required(VERSION 3.16)
project(cvcore CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# --- OpenCV ---
if(NOT OpenCV_DIR AND EXISTS "C:/opencv/build/OpenCVConfig.cmake")
  set(OpenCV_DIR "C:/opencv/build")
endif()
find_package(OpenCV REQUIRED)
message(STATUS "cvcore: OpenCV ${OpenCV_VERSION} at ${OpenCV_DIR}")

# --- output next to sources for easy discovery by the JS adapter ---
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY         ${CMAKE_SOURCE_DIR}/bin)
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_RELEASE ${CMAKE_SOURCE_DIR}/bin)
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_DEBUG   ${CMAKE_SOURCE_DIR}/bin)

add_executable(cvcore src/main.cpp)
target_include_directories(cvcore PRIVATE
  ${OpenCV_INCLUDE_DIRS}
  ${CMAKE_SOURCE_DIR}/third_party)
target_link_libraries(cvcore PRIVATE ${OpenCV_LIBS})

# --- модульные тесты ядра ---
add_executable(cvcore_tests tests/core_tests.cpp)
target_include_directories(cvcore_tests PRIVATE
  ${OpenCV_INCLUDE_DIRS}
  ${CMAKE_SOURCE_DIR}/third_party)
target_link_libraries(cvcore_tests PRIVATE ${OpenCV_LIBS})

# --- copy OpenCV runtime DLL(s) next to cvcore.exe ---
set(OCV_BIN "${OpenCV_DIR}/x64/vc16/bin")
file(GLOB OCV_DLLS "${OCV_BIN}/opencv_world*.dll")
foreach(dll ${OCV_DLLS})
  get_filename_component(fname "${dll}" NAME)
  if(fname MATCHES "d\\.dll$")
    continue()
  endif()
  add_custom_command(TARGET cvcore POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${dll}"
            "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
endforeach()
