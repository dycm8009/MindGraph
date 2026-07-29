#include "engine/renderer.h"
#include "foundation/math.h"
#include "foundation/log.h"
#include <algorithm>
#include <cmath>

namespace engine {

/// Internal renderer state (pimpl).
struct Renderer::Impl {
    std::vector<std::pair<Mesh, Material>> pendingDraws;
    bool gpuReady = false;
};

Renderer::Renderer() : m_impl(new Impl()) {}

Renderer::~Renderer() {
    shutdown();
    delete m_impl;
}

bool Renderer::initialize(int width, int height) {
    m_width = width;
    m_height = height;
    m_impl->gpuReady = true;
    foundation::Logger::instance().info("Renderer",
        "Initialized with viewport " + std::to_string(width) + "x" + std::to_string(height));
    return true;
}

void Renderer::shutdown() {
    if (m_impl && m_impl->gpuReady) {
        m_impl->gpuReady = false;
        m_impl->pendingDraws.clear();
        foundation::Logger::instance().info("Renderer", "Shutdown complete");
    }
}

void Renderer::render(const foundation::Matrix4x4& viewProjection) {
    m_drawCalls = 0;
    for (auto& [mesh, material] : m_impl->pendingDraws) {
        // In a real renderer, we'd bind shaders and issue GPU draw calls here.
        // The viewProjection matrix transforms world-space vertices to clip space.
        (void)viewProjection;
        ++m_drawCalls;
    }
    m_impl->pendingDraws.clear();
}

void Renderer::setCamera(const foundation::Vec3& position,
                         const foundation::Vec3& target,
                         const foundation::Vec3& up) {
    m_cameraPos = position;
    m_cameraTarget = target;
    m_cameraUp = up.normalized();
}

void Renderer::submitMesh(const Mesh& mesh, const Material& material,
                          const foundation::Matrix4x4& worldTransform) {
    // Transform is applied on the GPU in a real implementation;
    // here we just queue the draw.
    (void)worldTransform;
    m_impl->pendingDraws.emplace_back(mesh, material);
}

foundation::Matrix4x4 Renderer::computeViewProjection() const {
    // Build a look-at view matrix from camera vectors.
    foundation::Vec3 forward = (m_cameraTarget - m_cameraPos).normalized();
    foundation::Vec3 right = forward.cross(m_cameraUp).normalized();
    foundation::Vec3 up = right.cross(forward);

    foundation::Matrix4x4 view;
    view.at(0, 0) = right.x;   view.at(0, 1) = right.y;   view.at(0, 2) = right.z;
    view.at(1, 0) = up.x;      view.at(1, 1) = up.y;      view.at(1, 2) = up.z;
    view.at(2, 0) = -forward.x; view.at(2, 1) = -forward.y; view.at(2, 2) = -forward.z;
    view.at(0, 3) = -right.dot(m_cameraPos);
    view.at(1, 3) = -up.dot(m_cameraPos);
    view.at(2, 3) = forward.dot(m_cameraPos);

    float aspect = (m_height > 0) ? static_cast<float>(m_width) / m_height : 1.0f;
    foundation::Matrix4x4 proj = foundation::Matrix4x4::perspective(
        1.0472f, aspect, 0.1f, 1000.0f);  // ~60 degrees FOV

    return proj.multiply(view);
}

int Renderer::drawCallCount() const {
    return m_drawCalls;
}

void Renderer::resize(int width, int height) {
    m_width = width;
    m_height = height;
    foundation::Logger::instance().debug("Renderer",
        "Viewport resized to " + std::to_string(width) + "x" + std::to_string(height));
}

// --- Mesh ---

void Mesh::computeBounds(foundation::Vec3& outMin, foundation::Vec3& outMax) const {
    if (vertices.empty()) {
        outMin = outMax = foundation::Vec3(0, 0, 0);
        return;
    }
    outMin = outMax = vertices[0];
    for (const auto& v : vertices) {
        outMin.x = std::min(outMin.x, v.x);
        outMin.y = std::min(outMin.y, v.y);
        outMin.z = std::min(outMin.z, v.z);
        outMax.x = std::max(outMax.x, v.x);
        outMax.y = std::max(outMax.y, v.y);
        outMax.z = std::max(outMax.z, v.z);
    }
}

} // namespace engine
