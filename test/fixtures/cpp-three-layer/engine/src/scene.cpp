#include "engine/scene.h"
#include "foundation/log.h"
#include <algorithm>

namespace engine {

// --- SceneNode ---

SceneNode::SceneNode(const std::string& name) : m_name(name) {}

SceneNode::~SceneNode() {
    for (auto* child : m_children) {
        child->release();
    }
    m_children.clear();
}

const std::string& SceneNode::name() const {
    return m_name;
}

void SceneNode::setPosition(const foundation::Vec3& pos) {
    m_position = pos;
    onTransformChanged();
}

foundation::Vec3 SceneNode::position() const {
    return m_position;
}

void SceneNode::setRotation(const foundation::Quaternion& rot) {
    m_rotation = rot;
    onTransformChanged();
}

foundation::Matrix4x4 SceneNode::worldTransform() const {
    // Build local transform from position and rotation.
    foundation::Matrix4x4 local = foundation::Matrix4x4::translation(m_position);

    // Convert quaternion rotation to a rotation matrix via axis-angle extraction.
    // For simplicity, apply rotation by rotating basis vectors.
    foundation::Vec3 xAxis = m_rotation.rotate(foundation::Vec3(1, 0, 0));
    foundation::Vec3 yAxis = m_rotation.rotate(foundation::Vec3(0, 1, 0));
    foundation::Vec3 zAxis = m_rotation.rotate(foundation::Vec3(0, 0, 1));
    local.at(0, 0) = xAxis.x; local.at(1, 0) = xAxis.y; local.at(2, 0) = xAxis.z;
    local.at(0, 1) = yAxis.x; local.at(1, 1) = yAxis.y; local.at(2, 1) = yAxis.z;
    local.at(0, 2) = zAxis.x; local.at(1, 2) = zAxis.y; local.at(2, 2) = zAxis.z;

    if (m_parent) {
        return m_parent->worldTransform().multiply(local);
    }
    return local;
}

void SceneNode::addChild(SceneNode* child) {
    if (!child) return;
    child->addRef();
    child->setParent(this);
    m_children.push_back(child);
}

void SceneNode::removeChild(SceneNode* child) {
    auto it = std::find(m_children.begin(), m_children.end(), child);
    if (it != m_children.end()) {
        (*it)->setParent(nullptr);
        (*it)->release();
        m_children.erase(it);
    }
}

const std::vector<SceneNode*>& SceneNode::children() const {
    return m_children;
}

void SceneNode::setParent(SceneNode* parent) {
    m_parent = parent;
}

void SceneNode::onTransformChanged() {
    // Default: no-op. Subclasses may invalidate caches.
}

// --- Scene ---

Scene::Scene() {
    m_root = new SceneNode("__root__");
    m_root->addRef();
    m_nodeCount = 1;
}

Scene::~Scene() {
    m_root->release();
}

SceneNode* Scene::createNode(const std::string& name) {
    auto* node = new SceneNode(name);
    node->addRef();
    m_root->addChild(node);
    node->release();  // addChild took a ref; balance the constructor ref
    ++m_nodeCount;
    foundation::Logger::instance().debug("Scene", "Created node: " + name);
    return node;
}

void Scene::destroyNode(SceneNode* node) {
    if (!node || node == m_root) return;
    m_root->removeChild(node);
    --m_nodeCount;
    foundation::Logger::instance().debug("Scene", "Destroyed node: " + node->name());
}

SceneNode* Scene::root() const {
    return m_root;
}

SceneNode* Scene::findNode(const std::string& name) const {
    // Depth-first search through the scene graph.
    struct Finder {
        static SceneNode* search(SceneNode* node, const std::string& target) {
            if (node->name() == target) return node;
            for (auto* child : node->children()) {
                if (auto* found = search(child, target)) return found;
            }
            return nullptr;
        }
    };
    return Finder::search(m_root, name);
}

size_t Scene::nodeCount() const {
    return m_nodeCount;
}

void Scene::update(float deltaTime) {
    (void)deltaTime;
    // In a full engine, this would tick animations, physics, scripts, etc.
}

} // namespace engine
