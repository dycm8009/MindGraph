#pragma once

#include "foundation/math.h"
#include <vector>
#include <string>

namespace engine {

/// Represents a renderable mesh with vertex data.
struct Mesh {
    std::vector<foundation::Vec3> vertices;
    std::vector<foundation::Vec3> normals;
    std::vector<uint32_t> indices;

    /// Computes bounding box min/max from vertex data.
    void computeBounds(foundation::Vec3& outMin, foundation::Vec3& outMax) const;
};

/// Material properties for rendering.
struct Material {
    foundation::Vec3 albedo{0.8f, 0.8f, 0.8f};
    float metallic = 0.0f;
    float roughness = 0.5f;
    std::string shaderName = "default";
};

/// The main rendering system. Manages the render pipeline and draws scenes.
/// Depends on foundation::Matrix4x4 for transform calculations.
class Renderer {
public:
    Renderer();
    ~Renderer();

    /// Initializes the rendering backend with the given viewport dimensions.
    bool initialize(int width, int height);

    /// Shuts down the renderer and releases GPU resources.
    void shutdown();

    /// Renders all visible objects using the provided view-projection matrix.
    void render(const foundation::Matrix4x4& viewProjection);

    /// Sets the camera transform used for view matrix computation.
    void setCamera(const foundation::Vec3& position, const foundation::Vec3& target,
                   const foundation::Vec3& up);

    /// Submits a mesh for rendering with the given world transform.
    void submitMesh(const Mesh& mesh, const Material& material,
                    const foundation::Matrix4x4& worldTransform);

    /// Computes the view-projection matrix from current camera state.
    foundation::Matrix4x4 computeViewProjection() const;

    /// Returns the number of draw calls in the last frame.
    int drawCallCount() const;

    /// Resizes the rendering viewport.
    void resize(int width, int height);

private:
    struct Impl;
    Impl* m_impl = nullptr;
    foundation::Vec3 m_cameraPos{0, 0, 5};
    foundation::Vec3 m_cameraTarget{0, 0, 0};
    foundation::Vec3 m_cameraUp{0, 1, 0};
    int m_width = 0;
    int m_height = 0;
    int m_drawCalls = 0;
};

} // namespace engine
