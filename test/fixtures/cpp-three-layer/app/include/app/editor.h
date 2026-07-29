#pragma once

#include "engine/renderer.h"
#include "engine/scene.h"
#include "foundation/math.h"
#include <string>
#include <memory>

namespace app {

/// Editor tool modes.
enum class ToolMode {
    Select,
    Move,
    Rotate,
    Scale
};

/// The main editor application class.
/// Orchestrates the engine subsystems (Renderer, Scene) to provide
/// an interactive editing experience. Depends on both engine and foundation.
class Editor {
public:
    Editor();
    ~Editor();

    /// Initializes all editor subsystems. Returns false on failure.
    bool initialize(int windowWidth, int windowHeight);

    /// Runs the main editor loop until quit is requested.
    void run();

    /// Requests the editor to quit on the next frame.
    void requestQuit();

    /// Renders the current scene through the engine renderer.
    void render();

    /// Sets the active tool mode.
    void setToolMode(ToolMode mode);

    /// Returns the current tool mode.
    ToolMode toolMode() const;

    /// Creates a new object in the scene at the given position.
    engine::SceneNode* createObject(const std::string& name,
                                    const foundation::Vec3& position);

    /// Selects a scene node by name.
    bool selectObject(const std::string& name);

    /// Moves the currently selected object by a delta.
    void moveSelected(const foundation::Vec3& delta);

    /// Returns the engine scene (for external inspection/testing).
    engine::Scene* scene() const;

    /// Returns the engine renderer (for external inspection/testing).
    engine::Renderer* renderer() const;

private:
    void updateCamera();
    void handleInput();

    std::unique_ptr<engine::Renderer> m_renderer;
    std::unique_ptr<engine::Scene> m_scene;
    engine::SceneNode* m_selectedNode = nullptr;
    ToolMode m_toolMode = ToolMode::Select;
    bool m_running = false;
    int m_frameCount = 0;
    foundation::Vec3 m_cameraOrbit{0.0f, 0.0f, 10.0f};
};

} // namespace app
