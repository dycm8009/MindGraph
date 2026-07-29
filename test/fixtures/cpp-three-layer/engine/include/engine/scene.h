#pragma once

#include "foundation/math.h"
#include "foundation/memory.h"
#include <string>
#include <vector>

namespace engine {

/// A node in the scene graph. Reference-counted for shared ownership.
/// Inherits from foundation::RefCounted to enable RefPtr usage.
class SceneNode : public foundation::RefCounted {
public:
    explicit SceneNode(const std::string& name);
    ~SceneNode() override;

    /// Returns the node's name.
    const std::string& name() const;

    /// Sets the local position relative to parent.
    void setPosition(const foundation::Vec3& pos);

    /// Returns the local position.
    foundation::Vec3 position() const;

    /// Sets the local rotation as a quaternion.
    void setRotation(const foundation::Quaternion& rot);

    /// Computes the world transform by concatenating parent transforms.
    foundation::Matrix4x4 worldTransform() const;

    /// Adds a child node (takes a reference).
    void addChild(SceneNode* child);

    /// Removes a child node (releases the reference).
    void removeChild(SceneNode* child);

    /// Returns the list of children.
    const std::vector<SceneNode*>& children() const;

    /// Sets the parent pointer (called internally by addChild/removeChild).
    void setParent(SceneNode* parent);

protected:
    /// Called when the transform changes; subclasses can override.
    virtual void onTransformChanged();

private:
    std::string m_name;
    foundation::Vec3 m_position;
    foundation::Quaternion m_rotation;
    SceneNode* m_parent = nullptr;
    std::vector<SceneNode*> m_children;
};

/// The root container for all scene objects.
/// Manages the scene graph lifecycle and provides spatial queries.
class Scene {
public:
    Scene();
    ~Scene();

    /// Creates a new node and adds it to the scene root.
    SceneNode* createNode(const std::string& name);

    /// Destroys a node and removes it from the graph.
    void destroyNode(SceneNode* node);

    /// Returns the root node of the scene graph.
    SceneNode* root() const;

    /// Finds a node by name (depth-first search).
    SceneNode* findNode(const std::string& name) const;

    /// Returns the total number of active nodes.
    size_t nodeCount() const;

    /// Updates all nodes (called once per frame).
    void update(float deltaTime);

private:
    SceneNode* m_root;
    size_t m_nodeCount = 0;
};

} // namespace engine
