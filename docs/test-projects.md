# Test Projects for MindGraph Multi-Repo Merging

Real C++ projects on GitHub with clear three-layer dependency relationships
(application -> middleware/library -> foundation) suitable for testing
MindGraph's cross-repo include resolution and graph merging.

---

## Candidate 1: Oat++ Web Framework Ecosystem (RECOMMENDED)

**Why it's the best candidate:**
- All three repos are maintained by the same org (consistent style)
- Zero external dependencies at the foundation layer
- Explicit `find_package()` CMake dependencies between layers
- Clear `#include` chains across repo boundaries
- Reasonable size (~1-5 MB each)
- Pure modern C++ (C++11/14/17)

### Layer Relationship

```
Layer 3 (application):  oatpp/oatpp-starter
        |
        | #include "oatpp-swagger/..." + find_package(oatpp-swagger)
        v
Layer 2 (middleware):   oatpp/oatpp-swagger
        |
        | #include "oatpp/..." + find_package(oatpp)
        v
Layer 1 (foundation):   oatpp/oatpp
```

### Repos

| Layer | Repo URL | Stars | Size | Description |
|-------|----------|-------|------|-------------|
| Foundation | https://github.com/oatpp/oatpp | ~8.6k | ~5 MB | Zero-dependency C++ web framework core |
| Middleware | https://github.com/oatpp/oatpp-swagger | ~107 | ~1 MB | OpenApi 3.0 docs + Swagger UI module |
| Application | https://github.com/oatpp/oatpp-starter | ~79 | <1 MB | Simple-API starter project |

### Include Dependencies

- `oatpp-swagger` includes: `#include "oatpp/core/Types.hpp"`, `#include "oatpp/web/server/api/ApiController.hpp"`
- `oatpp-starter` includes: `#include "oatpp/network/Server.hpp"`, `#include "oatpp-swagger/Controller.hpp"`

### group_config.json

```json
{
  "name": "oatpp-ecosystem",
  "repos": [
    {
      "id": "oatpp",
      "path": "./oatpp",
      "layer": "foundation",
      "include_paths": ["src/"]
    },
    {
      "id": "oatpp-swagger",
      "path": "./oatpp-swagger",
      "layer": "middleware",
      "include_paths": ["src/"]
    },
    {
      "id": "oatpp-starter",
      "path": "./oatpp-starter",
      "layer": "application",
      "include_paths": ["src/", "lib/"]
    }
  ],
  "cross_repo_includes": [
    {
      "from": "oatpp-swagger",
      "to": "oatpp",
      "mapping": { "oatpp/": "./oatpp/src/oatpp/" }
    },
    {
      "from": "oatpp-starter",
      "to": "oatpp",
      "mapping": { "oatpp/": "./oatpp/src/oatpp/" }
    },
    {
      "from": "oatpp-starter",
      "to": "oatpp-swagger",
      "mapping": { "oatpp-swagger/": "./oatpp-swagger/src/oatpp-swagger/" }
    }
  ]
}
```

### Clone Commands

```bash
mkdir oatpp-ecosystem && cd oatpp-ecosystem
git clone --depth 1 https://github.com/oatpp/oatpp.git
git clone --depth 1 https://github.com/oatpp/oatpp-swagger.git
git clone --depth 1 https://github.com/oatpp/oatpp-starter.git
# Place group_config.json in this directory
```

---

## Candidate 2: ROS 2 Core Stack

**Why it's a good candidate:**
- Textbook layered architecture (documented officially)
- Very clear separation: C utilities -> C client lib -> C++ client lib
- Each layer has explicit `package.xml` dependencies
- Large community, well-maintained

**Downsides:**
- Larger repos (rclcpp is ~10+ MB)
- More complex build system (ament/colcon)
- Additional transitive deps (rmw, rosidl) make isolation harder

### Layer Relationship

```
Layer 3 (application):  ros2/rclcpp        (C++ client library)
        |
        | #include "rcl/rcl.h" + depends on rcl
        v
Layer 2 (middleware):   ros2/rcl           (C client library core)
        |
        | #include "rcutils/..." + depends on rcutils
        v
Layer 1 (foundation):   ros2/rcutils       (C utility functions & data structures)
```

### Repos

| Layer | Repo URL | Stars | Size | Description |
|-------|----------|-------|------|-------------|
| Foundation | https://github.com/ros2/rcutils | ~80 | ~2 MB | Common C functions and data structures |
| Middleware | https://github.com/ros2/rcl | ~164 | ~5 MB | Library to support language-specific ROS client libraries |
| Application | https://github.com/ros2/rclcpp | ~780 | ~15 MB | ROS Client Library for C++ |

Bonus application layer: https://github.com/ros2/demos (~647 stars) - demo nodes using rclcpp.

### Include Dependencies

- `rcl` includes: `#include "rcutils/allocator.h"`, `#include "rcutils/logging.h"`
- `rclcpp` includes: `#include "rcl/rcl.h"`, `#include "rcl/node.h"`

### group_config.json

```json
{
  "name": "ros2-core-stack",
  "repos": [
    {
      "id": "rcutils",
      "path": "./rcutils",
      "layer": "foundation",
      "include_paths": ["include/"]
    },
    {
      "id": "rcl",
      "path": "./rcl",
      "layer": "middleware",
      "include_paths": ["rcl/include/"]
    },
    {
      "id": "rclcpp",
      "path": "./rclcpp",
      "layer": "application",
      "include_paths": ["rclcpp/include/"]
    }
  ],
  "cross_repo_includes": [
    {
      "from": "rcl",
      "to": "rcutils",
      "mapping": { "rcutils/": "./rcutils/include/rcutils/" }
    },
    {
      "from": "rclcpp",
      "to": "rcl",
      "mapping": { "rcl/": "./rcl/rcl/include/rcl/" }
    },
    {
      "from": "rclcpp",
      "to": "rcutils",
      "mapping": { "rcutils/": "./rcutils/include/rcutils/" }
    }
  ]
}
```

### Clone Commands

```bash
mkdir ros2-core-stack && cd ros2-core-stack
git clone --depth 1 https://github.com/ros2/rcutils.git
git clone --depth 1 https://github.com/ros2/rcl.git
git clone --depth 1 https://github.com/ros2/rclcpp.git
```

---

## Candidate 3: fmt + spdlog + Game Engine (Hazel)

**Why it's interesting:**
- Very popular libraries (23k+ and 29k+ stars)
- Clear formatting -> logging -> application pipeline
- spdlog explicitly depends on fmt (bundles or links externally)

**Downsides:**
- spdlog bundles fmt internally (vendored), so the cross-repo boundary is soft
- Hazel vendors all deps as git submodules (not truly "separate" at build time)
- Hazel is large (~50+ MB with submodules)

### Layer Relationship

```
Layer 3 (application):  TheCherno/Hazel     (game engine + sandbox app)
        |
        | #include <spdlog/spdlog.h>
        v
Layer 2 (middleware):   gabime/spdlog       (fast C++ logging)
        |
        | #include <fmt/core.h>, #include <fmt/format.h>
        v
Layer 1 (foundation):   fmtlib/fmt          (modern formatting library)
```

### Repos

| Layer | Repo URL | Stars | Size | Description |
|-------|----------|-------|------|-------------|
| Foundation | https://github.com/fmtlib/fmt | ~23.7k | ~5 MB | Modern C++ formatting library, no deps |
| Middleware | https://github.com/gabime/spdlog | ~29.3k | ~3 MB | Fast C++ logging library (uses fmt) |
| Application | https://github.com/TheCherno/Hazel | ~10k+ | ~50 MB | Game engine using spdlog + glm |

### group_config.json

```json
{
  "name": "fmt-spdlog-hazel",
  "repos": [
    {
      "id": "fmt",
      "path": "./fmt",
      "layer": "foundation",
      "include_paths": ["include/"]
    },
    {
      "id": "spdlog",
      "path": "./spdlog",
      "layer": "middleware",
      "include_paths": ["include/"]
    },
    {
      "id": "hazel",
      "path": "./hazel",
      "layer": "application",
      "include_paths": ["Hazel/src/", "Hazel/vendor/spdlog/include/"]
    }
  ],
  "cross_repo_includes": [
    {
      "from": "spdlog",
      "to": "fmt",
      "mapping": { "fmt/": "./fmt/include/fmt/" }
    },
    {
      "from": "hazel",
      "to": "spdlog",
      "mapping": { "spdlog/": "./spdlog/include/spdlog/" }
    }
  ]
}
```

---

## Candidate 4: Graphics Pipeline (GLM + Assimp + LearnOpenGL)

**Why it's interesting:**
- Classic graphics programming stack
- Very clear math -> asset-loading -> application pipeline
- LearnOpenGL explicitly #includes both GLM and Assimp headers

**Downsides:**
- Assimp is large (~90 MB)
- GLM is header-only (no .cpp files to graph)
- LearnOpenGL is a tutorial repo (many independent examples, not one app)

### Layer Relationship

```
Layer 3 (application):  JoeyDeVries/LearnOpenGL
        |
        | #include <assimp/Importer.hpp>, #include <glm/glm.hpp>
        v
Layer 2 (middleware):   assimp/assimp       (3D model import library)
        |
        | (uses zlib internally, but not a clean #include dep on glm)
        v
Layer 1 (foundation):   g-truc/glm          (OpenGL Mathematics, header-only)
```

### Repos

| Layer | Repo URL | Stars | Size | Description |
|-------|----------|-------|------|-------------|
| Foundation | https://github.com/g-truc/glm | ~11.1k | ~10 MB | Header-only C++ math library for OpenGL |
| Middleware | https://github.com/assimp/assimp | ~11k+ | ~90 MB | Open Asset Import Library |
| Application | https://github.com/JoeyDeVries/LearnOpenGL | ~14k+ | ~200 MB | Tutorial code using glm + assimp + glfw |

> Note: This candidate is less ideal due to size and the fact that assimp
> doesn't directly depend on glm (they're peers used by the application).

---

## Candidate 5: zlib + libpng + Image Application

**Why it's interesting:**
- Classic C/C++ dependency chain
- libpng explicitly requires zlib (`#include "zlib.h"`)
- Very stable, well-understood libraries

**Downsides:**
- Primarily C, not C++
- Need to find a suitable small image application for layer 3
- Less relevant for modern C++ testing

### Layer Relationship

```
Layer 3 (application):  (e.g., a PNG viewer or image tool)
        |
        | #include "png.h"
        v
Layer 2 (middleware):   pnggroup/libpng
        |
        | #include "zlib.h"
        v
Layer 1 (foundation):   madler/zlib
```

### Repos

| Layer | Repo URL | Stars | Size | Description |
|-------|----------|-------|------|-------------|
| Foundation | https://github.com/madler/zlib | ~6k+ | ~2 MB | General-purpose compression library |
| Middleware | https://github.com/pnggroup/libpng | ~1.5k+ | ~5 MB | Official PNG reference library |
| Application | (varies) | - | - | Any small PNG image viewer |

---

## Summary & Recommendation

| # | Candidate | Clarity | Size | C++ | Separate Repos | Verdict |
|---|-----------|---------|------|-----|----------------|---------|
| 1 | Oat++ ecosystem | Excellent | Small | Yes | Yes | **BEST** |
| 2 | ROS 2 core stack | Excellent | Medium | Yes (rclcpp) | Yes | Great |
| 3 | fmt + spdlog + Hazel | Good | Large | Yes | Partial (submodules) | Good |
| 4 | GLM + Assimp + LearnOpenGL | Fair | Very Large | Yes | Yes | Too large |
| 5 | zlib + libpng | Good | Small | Mostly C | Yes | C-focused |

**Recommended for primary testing: Candidate 1 (Oat++ ecosystem)**

It has the cleanest three-layer separation with:
- Explicit CMake `find_package()` cross-repo dependencies
- Clear `#include` paths that cross repository boundaries
- Small clone size (total < 10 MB)
- Modern C++ throughout
- No vendoring/submodule confusion
- Same org maintains all three (consistent conventions)

**Recommended for secondary testing: Candidate 2 (ROS 2 core stack)**

It provides a more complex, real-world scenario with:
- Officially documented layered architecture
- C and C++ layers mixed
- More files and deeper include trees
- Additional transitive dependencies to test graph resolution

---

## Quick Start (Best Candidate)

```bash
# 1. Clone the three repos
mkdir mindgraph-test-oatpp && cd mindgraph-test-oatpp
git clone --depth 1 https://github.com/oatpp/oatpp.git
git clone --depth 1 https://github.com/oatpp/oatpp-swagger.git
git clone --depth 1 https://github.com/oatpp/oatpp-starter.git

# 2. Create group_config.json (copy from Candidate 1 above)

# 3. Run MindGraph
npx mindgraph index --config ./group_config.json
```
