#pragma once

#include <cstddef>
#include <cstdint>
#include <atomic>

namespace foundation {

/// Abstract memory allocator interface for custom allocation strategies.
class Allocator {
public:
    virtual ~Allocator() = default;

    /// Allocates a block of memory of the given size and alignment.
    virtual void* allocate(size_t size, size_t alignment = 16) = 0;

    /// Frees a previously allocated block.
    virtual void deallocate(void* ptr) = 0;

    /// Returns the total number of bytes currently allocated.
    virtual size_t bytesAllocated() const = 0;

    /// Resets the allocator, freeing all allocations at once.
    virtual void reset() = 0;
};

/// A simple heap allocator using malloc/free.
class HeapAllocator : public Allocator {
public:
    void* allocate(size_t size, size_t alignment = 16) override;
    void deallocate(void* ptr) override;
    size_t bytesAllocated() const override;
    void reset() override;

private:
    std::atomic<size_t> m_bytesAllocated{0};
};

/// A fixed-size pool allocator for objects of uniform size.
template <typename T, size_t Capacity>
class PoolAllocator : public Allocator {
public:
    PoolAllocator();
    void* allocate(size_t size, size_t alignment = 16) override;
    void deallocate(void* ptr) override;
    size_t bytesAllocated() const override;
    void reset() override;

private:
    alignas(T) uint8_t m_pool[sizeof(T) * Capacity];
    bool m_freeSlots[Capacity];
    size_t m_allocatedCount = 0;
};

/// Base class for reference-counted objects.
/// Inherit from this to enable shared ownership via addRef/release.
class RefCounted {
public:
    RefCounted();
    virtual ~RefCounted();

    /// Increments the reference count.
    void addRef() const;

    /// Decrements the reference count; deletes the object when it reaches zero.
    void release() const;

    /// Returns the current reference count.
    int refCount() const;

private:
    mutable std::atomic<int> m_refCount{0};
};

/// A smart pointer for RefCounted objects.
template <typename T>
class RefPtr {
public:
    RefPtr() : m_ptr(nullptr) {}
    explicit RefPtr(T* ptr);
    RefPtr(const RefPtr& other);
    ~RefPtr();

    RefPtr& operator=(const RefPtr& other);
    T* get() const { return m_ptr; }
    T* operator->() const { return m_ptr; }
    T& operator*() const { return *m_ptr; }
    explicit operator bool() const { return m_ptr != nullptr; }

private:
    T* m_ptr;
};

} // namespace foundation
