#include "app/editor.h"
#include "engine/renderer.h"
#include "engine/scene.h"
#include "foundation/math.h"
#include "foundation/log.h"

namespace app {

Editor::Editor()
    : m_renderer(std::make_unique<engine::Renderer>()),
      m_scene(std::make_unique<engine::Scene>()) {}

Editor::~Editor() {
    if (m_renderer) {
        m_renderer->shutdown();
    }
}

bool Editor::initialize(int windowWidth, int windowHeight) {
    foundation::Logger::instance().info("Editor", "Initializing editor...");

    if (!m_renderer->initialize(windowWidth, windowHeight)) {
        foundation::Logger::instance().error("Editor", "Failed to initialize renderer");
        return false;
    }

    // Set up a default camera looking at the origin.
    m_renderer->setCamera(
        foundation::Vec3(0, 5, 10),
        foundation::Vec3(0, 0, 0),
        foundation::Vec3(0, 1, 0));

    // Create a default ground plane node.
    auto* ground = m_scene->createNode("Ground");
    ground->setPosition(foundation::Vec3(0, -1, 0));

    foundation::Logger::instance().info("Editor", "Editor initialized successfully");
    return true;
}

void Editor::run() {
    m_running = true;
    foundation::Logger::instance().info("Editor", "Entering main loop");

    while (m_running) {
        handleInput();
        updateCamera();
        m_scene->update(1.0f / 60.0f);
        render();
        ++m_frameCount;

        // In a real app, we'd swap buffers and poll events here.
        // For the fixture, we simulate a few frames then stop.
        if (m_frameCount >= 3) {
            m_running = false;
        }
    }

    foundation::Logger::instance().info("Editor",
        "Main loop ended after " + std::to_string(m_frameCount) + " frames");
}

void Editor::requestQuit() {
    m_running = false;
}

void Editor::render() {
    // Compute the view-projection matrix using foundation math.
    foundation::Matrix4x4 viewProj = m_renderer->computeViewProjection();

    // Submit all scene nodes to the renderer.
    auto* root = m_scene->root();
    for (auto* child : root->children()) {
        foundation::Matrix4x4 worldXform = child->worldTransform();
        engine::Mesh mesh;
        engine::Material mat;
        mat.shaderName = "standard";
        m_renderer->submitMesh(mesh, mat, worldXform);
    }

    // Issue the render call with the combined view-projection.
    m_renderer->render(viewProj);
}

void Editor::setToolMode(ToolMode mode) {
    m_toolMode = mode;
    foundation::Logger::instance().debug("Editor", "Tool mode changed");
}

ToolMode Editor::toolMode() const {
    return m_toolMode;
}

engine::SceneNode* Editor::createObject(const std::string& name,
                                        const foundation::Vec3& position) {
    auto* node = m_scene->createNode(name);
    node->setPosition(position);
    foundation::Logger::instance().info("Editor", "Created object: " + name);
    return node;
}

bool Editor::selectObject(const std::string& name) {
    auto* node = m_scene->findNode(name);
    if (node) {
        m_selectedNode = node;
        return true;
    }
    return false;
}

void Editor::moveSelected(const foundation::Vec3& delta) {
    if (m_selectedNode) {
        foundation::Vec3 current = m_selectedNode->position();
        m_selectedNode->setPosition(current + delta);
    }
}

engine::Scene* Editor::scene() const {
    return m_scene.get();
}

engine::Renderer* Editor::renderer() const {
    return m_renderer.get();
}

void Editor::updateCamera() {
    // Orbit camera around the origin based on m_cameraOrbit.
    foundation::Vec3 camPos = m_cameraOrbit;
    m_renderer->setCamera(camPos, foundation::Vec3(0, 0, 0), foundation::Vec3(0, 1, 0));
}

void Editor::handleInput() {
    // Placeholder: in a real editor this polls OS events.
}

} // namespace app
