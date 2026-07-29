#include "foundation/memory.h"
#include <cstdlib>
#include <cstring>
#include <new>

namespace foundation {

// --- HeapAllocator ---

void* HeapAllocator::allocate(size_t size, size_t alignment) {
    void* ptr = nullptr;
#if defined(_WIN32)
    ptr = _aligned_malloc(size, alignment);
#else
    if (posix_memalign(&ptr, alignment, size) != 0) {
        ptr = nullptr;
    }
#endif
    if (ptr) {
        m_bytesAllocated.fetch_add(size, std::memory_order_relaxed);
    }
    return ptr;
}

void HeapAllocator::deallocate(void* ptr) {
    if (ptr) {
#if defined(_WIN32)
        _aligned_free(ptr);
#else
        free(ptr);
#endif
    }
}

size_t HeapAllocator::bytesAllocated() const {
    return m_bytesAllocated.load(std::memory_order_relaxed);
}

void HeapAllocator::reset() {
    // Heap allocator cannot bulk-free; this is a no-op warning scenario.
    m_bytesAllocated.store(0, std::memory_order_relaxed);
}

// --- PoolAllocator (template, header-only would be typical but we
//     provide an explicit instantiation pattern here) ---

template <typename T, size_t Capacity>
PoolAllocator<T, Capacity>::PoolAllocator() {
    std::memset(m_freeSlots, 0, sizeof(m_freeSlots));
}

template <typename T, size_t Capacity>
void* PoolAllocator<T, Capacity>::allocate(size_t size, size_t /*alignment*/) {
    if (size > sizeof(T)) return nullptr;
    for (size_t i = 0; i < Capacity; ++i) {
        if (!m_freeSlots[i]) {
            m_freeSlots[i] = true;
            ++m_allocatedCount;
            return m_pool + i * sizeof(T);
        }
    }
    return nullptr;
}

template <typename T, size_t Capacity>
void PoolAllocator<T, Capacity>::deallocate(void* ptr) {
    auto* base = reinterpret_cast<uint8_t*>(m_pool);
    auto offset = static_cast<uint8_t*>(ptr) - base;
    size_t index = static_cast<size_t>(offset) / sizeof(T);
    if (index < Capacity && m_freeSlots[index]) {
        m_freeSlots[index] = false;
        --m_allocatedCount;
    }
}

template <typename T, size_t Capacity>
size_t PoolAllocator<T, Capacity>::bytesAllocated() const {
    return m_allocatedCount * sizeof(T);
}

template <typename T, size_t Capacity>
void PoolAllocator<T, Capacity>::reset() {
    std::memset(m_freeSlots, 0, sizeof(m_freeSlots));
    m_allocatedCount = 0;
}

// --- RefCounted ---

RefCounted::RefCounted() : m_refCount(0) {}

RefCounted::~RefCounted() = default;

void RefCounted::addRef() const {
    m_refCount.fetch_add(1, std::memory_order_relaxed);
}

void RefCounted::release() const {
    if (m_refCount.fetch_sub(1, std::memory_order_acq_rel) == 1) {
        delete this;
    }
}

int RefCounted::refCount() const {
    return m_refCount.load(std::memory_order_relaxed);
}

// --- RefPtr ---

template <typename T>
RefPtr<T>::RefPtr(T* ptr) : m_ptr(ptr) {
    if (m_ptr) m_ptr->addRef();
}

template <typename T>
RefPtr<T>::RefPtr(const RefPtr& other) : m_ptr(other.m_ptr) {
    if (m_ptr) m_ptr->addRef();
}

template <typename T>
RefPtr<T>::~RefPtr() {
    if (m_ptr) m_ptr->release();
}

template <typename T>
RefPtr<T>& RefPtr<T>::operator=(const RefPtr& other) {
    if (this != &other) {
        if (m_ptr) m_ptr->release();
        m_ptr = other.m_ptr;
        if (m_ptr) m_ptr->addRef();
    }
    return *this;
}

} // namespace foundation
